'use strict';

import net from 'node:net';
import os from 'node:os';
import tls from 'node:tls';

// Cliente SMTP mínimo (EHLO + STARTTLS + AUTH LOGIN + DATA) para el ping de Gmail.
// Se puede sustituir por un mock desde createDispatcher para pruebas sin red.

const DEFAULT_TIMEOUT_MS = 25000;
const DEFAULT_ATTEMPTS = 3;
const DEFAULT_RETRY_DELAY_MS = 250;
const MAX_SUBJECT = 250;
const TRANSIENT_CODES = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'EHOSTUNREACH',
  'ENETUNREACH', 'EAI_AGAIN', 'ENOTFOUND',
]);

// Las cabeceras no admiten CR/LF: evita inyección de Bcc/Subject.
export function sanitizeSmtpHeader(value) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
}

// El asunto viaja en una cabecera: sin CR/LF y con tope para no romper DATA.
export function sanitizeSubject(value, max = MAX_SUBJECT) {
  return sanitizeSmtpHeader(value).slice(0, max);
}

// El cuerpo conserva sus líneas en CRLF y aplica dot-stuffing (RFC 5321).
export function sanitizeSmtpBody(value) {
  return String(value ?? '')
    .replace(/\r\n|\r/g, '\n')
    .replace(/^\./gm, '..')
    .replace(/\n/g, '\r\n');
}

// Solo se reintenta lo que puede curarse solo: red caída o timeout. Un 535
// de credenciales o un 5xx del servidor se devuelven al primer intento.
export function isTransientSmtpError(error) {
  const code = String(error?.code || '').toUpperCase();
  if (TRANSIENT_CODES.has(code)) return true;
  const message = String(error?.message || '');
  return /timeout|timed out|conexión cerrada|connection (reset|closed)|socket hang up|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|EPIPE/i
    .test(message);
}

function createReader(socket) {
  let buffer = '';
  let waiter = null;
  let closedError = null;

  const flush = () => {
    while (waiter) {
      const lines = [];
      let position = 0;
      let complete = false;
      while (true) {
        const newline = buffer.indexOf('\n', position);
        if (newline < 0) break;
        const line = buffer.slice(position, newline).replace(/\r$/, '');
        lines.push(line);
        position = newline + 1;
        if (line.length < 4 || line[3] !== '-') {
          complete = true;
          break;
        }
      }
      if (!complete) return;
      buffer = buffer.slice(position);
      const pending = waiter;
      waiter = null;
      pending.resolve({ code: Number((lines[0] || '').slice(0, 3)), lines });
    }
  };

  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    flush();
  });
  const fail = (err) => {
    closedError = err;
    if (waiter) {
      const pending = waiter;
      waiter = null;
      pending.reject(err);
    }
  };
  socket.on('error', fail);
  socket.on('close', () => fail(closedError || new Error('SMTP: conexión cerrada')));

  return {
    read() {
      if (closedError) return Promise.reject(closedError);
      return new Promise((resolve, reject) => {
        waiter = { resolve, reject };
        flush();
      });
    },
  };
}

function armTimeout(socket, timeoutMs) {
  socket.setTimeout(timeoutMs, () => {
    socket.destroy(new Error('SMTP: timeout de conexión'));
  });
}

function serverName(host, tlsOptions) {
  if (tlsOptions?.servername) return tlsOptions.servername;
  return net.isIP(host) ? undefined : host;
}

function connect({ host, port, secure, tlsOptions, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const socket = secure
      ? tls.connect({ ...tlsOptions, host, port, servername: serverName(host, tlsOptions) })
      : net.connect({ host, port });
    armTimeout(socket, timeoutMs);
    socket.once('error', reject);
    socket.once(secure ? 'secureConnect' : 'connect', () => {
      socket.removeListener('error', reject);
      resolve(socket);
    });
  });
}

function upgradeToTls(socket, host, { tlsOptions, timeoutMs }) {
  return new Promise((resolve, reject) => {
    socket.setTimeout(0);
    const secureSocket = tls.connect({
      ...tlsOptions,
      socket,
      servername: serverName(host, tlsOptions),
    });
    armTimeout(secureSocket, timeoutMs);
    secureSocket.once('error', reject);
    secureSocket.once('secureConnect', () => {
      secureSocket.removeListener('error', reject);
      resolve(secureSocket);
    });
  });
}

async function command(socket, reader, line, expected) {
  if (line != null) socket.write(`${line}\r\n`);
  const reply = await reader.read();
  if (!expected.includes(reply.code)) {
    throw new Error(`SMTP ${reply.code}: ${reply.lines.join(' ')}`);
  }
  return reply;
}

function redact(value, secrets) {
  let text = String(value ?? '');
  for (const secret of secrets) {
    if (secret) text = text.split(secret).join('[REDACTADO]');
  }
  return text;
}

function sanitizeError(error, secrets) {
  const err = new Error(redact(error?.message || error, secrets));
  if (error?.code) err.code = error.code;
  if (error?.status) err.status = error.status;
  return err;
}

async function attemptSend(options = {}) {
  const host = options.host || '';
  const port = Number(options.port) || 587;
  const user = options.user || '';
  const pass = options.pass || '';
  const from = sanitizeSmtpHeader(options.from || user);
  const to = sanitizeSmtpHeader(options.to || '');
  const timeoutMs = Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS;
  const tlsOptions = options.tlsOptions || {};
  if (!host || !from || !to) throw new Error('SMTP no configurado (SMTP_HOST/USER/TO)');

  const secrets = [pass];
  if (pass) secrets.push(Buffer.from(pass).toString('base64'));

  let socket;
  try {
    socket = await connect({
      host,
      port,
      secure: options.secure === true || port === 465,
      tlsOptions,
      timeoutMs,
    });
    let reader = createReader(socket);
    const clientName = options.clientName || os.hostname() || 'localhost';

    await command(socket, reader, null, [220]);
    await command(socket, reader, `EHLO ${clientName}`, [250]);

    if (options.secure !== true && port !== 465) {
      await command(socket, reader, 'STARTTLS', [220]);
      socket = await upgradeToTls(socket, host, { tlsOptions, timeoutMs });
      reader = createReader(socket);
      await command(socket, reader, `EHLO ${clientName}`, [250]);
    }

    if (user) {
      await command(socket, reader, 'AUTH LOGIN', [334]);
      await command(socket, reader, Buffer.from(user).toString('base64'), [334]);
      await command(socket, reader, Buffer.from(pass).toString('base64'), [235]);
    }

    await command(socket, reader, `MAIL FROM:<${from}>`, [250]);
    await command(socket, reader, `RCPT TO:<${to}>`, [250, 251]);
    await command(socket, reader, 'DATA', [354]);

    const text = sanitizeSmtpBody(options.text);
    const payload = [
      `From: ${from}`,
      `To: ${to}`,
      `Subject: ${sanitizeSubject(options.subject)}`,
      `Date: ${new Date().toUTCString()}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      '',
      text,
    ].join('\r\n');
    socket.write(`${payload}\r\n.\r\n`);
    const sent = await reader.read();
    if (sent.code !== 250) throw new Error(`SMTP ${sent.code}: ${sent.lines.join(' ')}`);

    await command(socket, reader, 'QUIT', [221]).catch(() => {});
  } catch (error) {
    throw sanitizeError(error, secrets);
  } finally {
    socket?.destroy();
  }

  return { delivered: true, to };
}

export async function sendSmtpMail(options = {}) {
  const requested = Number(options.attempts);
  const attempts = Number.isFinite(requested) ? Math.min(3, Math.max(1, Math.floor(requested))) : DEFAULT_ATTEMPTS;
  const requestedDelay = Number(options.retryDelayMs);
  const retryDelayMs = Number.isFinite(requestedDelay)
    ? Math.max(0, requestedDelay)
    : DEFAULT_RETRY_DELAY_MS;
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await attemptSend(options);
    } catch (error) {
      lastError = error;
      if (attempt >= attempts || !isTransientSmtpError(error)) throw error;
      if (retryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs * attempt));
      }
    }
  }
  throw lastError;
}
