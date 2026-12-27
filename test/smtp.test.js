'use strict';

import assert from 'node:assert/strict';
import net from 'node:net';
import tls from 'node:tls';
import { test } from 'node:test';
import { sendSmtpMail } from '../src/smtp.js';
import { createSelfSignedCert } from '../test-helpers/smtp-cert.js';

const { key: KEY, cert: CERT } = createSelfSignedCert();
const SECURE_CONTEXT = tls.createSecureContext({ key: KEY, cert: CERT });

function startFakeSmtp(options = {}) {
  const state = {
    upgraded: false,
    authUser: '',
    authPass: '',
    mailFrom: '',
    rcptTo: '',
    data: '',
  };

  const server = net.createServer((socket) => {
    let current = socket;
    let buffer = '';
    let stage = 'command';
    let dataLines = [];
    const write = (text) => current.write(text);

    const handleCommand = (line) => {
      if (options.silent) return;
      const upper = line.toUpperCase();
      if (stage === 'user') {
        state.authUser = Buffer.from(line, 'base64').toString('utf8');
        stage = 'pass';
        write('334 UGFzc3dvcmQ6\r\n');
        return;
      }
      if (stage === 'pass') {
        state.authPass = Buffer.from(line, 'base64').toString('utf8');
        stage = 'command';
        if (options.failAuth) {
          const encoded = Buffer.from(state.authPass).toString('base64');
          write(`535 5.7.8 password ${state.authPass} (${encoded}) inválida\r\n`);
        } else {
          write('235 2.7.0 Authentication successful\r\n');
        }
        return;
      }
      if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
        // Respuesta multilínea: el lector debe consumirla completa antes de AUTH.
        write('250-localhost\r\n250-8BITMIME\r\n250-AUTH LOGIN\r\n250 OK\r\n');
      } else if (upper === 'STARTTLS') {
        write('220 2.0.0 listo para TLS\r\n');
        socket.removeAllListeners('data');
        current = new tls.TLSSocket(socket, { isServer: true, secureContext: SECURE_CONTEXT });
        current.on('data', feed);
        current.on('error', () => {});
        state.upgraded = true;
      } else if (upper === 'AUTH LOGIN') {
        stage = 'user';
        write('334 VXNlcm5hbWU6\r\n');
      } else if (upper.startsWith('MAIL FROM:')) {
        state.mailFrom = line.slice(line.indexOf(':') + 1).trim();
        write('250 2.1.0 OK\r\n');
      } else if (upper.startsWith('RCPT TO:')) {
        state.rcptTo = line.slice(line.indexOf(':') + 1).trim();
        write('250 2.1.5 OK\r\n');
      } else if (upper === 'DATA') {
        dataLines = [];
        stage = 'data';
        write('354 End data with <CR><LF>.<CR><LF>\r\n');
      } else if (upper === 'QUIT') {
        write('221 2.0.0 Bye\r\n');
        current.end();
      } else {
        write('250 OK\r\n');
      }
    };

    const feed = (chunk) => {
      buffer += chunk.toString('utf8');
      while (true) {
        const newline = buffer.indexOf('\n');
        if (newline < 0) return;
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        if (stage === 'data') {
          if (line === '.') {
            state.data = dataLines.join('\r\n');
            stage = 'command';
            write('250 2.0.0 queued\r\n');
          } else {
            dataLines.push(line);
          }
        } else {
          handleCommand(line);
        }
      }
    };

    current.on('data', feed);
    current.on('error', () => {});
    write('220 localhost ESMTP listo\r\n');
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        state,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

test('flujo 587: STARTTLS, AUTH LOGIN, respuesta multilínea y DATA', async () => {
  const fake = await startFakeSmtp();
  try {
    const result = await sendSmtpMail({
      host: '127.0.0.1',
      port: fake.port,
      user: 'bridge@test',
      pass: 'super-secret-123',
      from: 'bridge@test',
      to: 'neon@test',
      subject: '[BRIDGE] MSG-SMTP',
      text: 'primera línea\nsegunda línea',
      timeoutMs: 2000,
      tlsOptions: { rejectUnauthorized: false },
    });

    assert.deepEqual(result, { delivered: true, to: 'neon@test' });
    assert.equal(fake.state.upgraded, true);
    assert.equal(fake.state.authUser, 'bridge@test');
    assert.equal(fake.state.authPass, 'super-secret-123');
    assert.equal(fake.state.mailFrom, '<bridge@test>');
    assert.equal(fake.state.rcptTo, '<neon@test>');
    assert.match(fake.state.data, /Subject: \[BRIDGE\] MSG-SMTP/);
    assert.match(fake.state.data, /primera línea\r\nsegunda línea/);
  } finally {
    await fake.close();
  }
});

test('un 535 no filtra SMTP_PASS ni en el error ni en los logs', async () => {
  const fake = await startFakeSmtp({ failAuth: true });
  const logs = [];
  const original = { log: console.log, error: console.error, warn: console.warn };
  console.log = (...args) => logs.push(args.join(' '));
  console.error = (...args) => logs.push(args.join(' '));
  console.warn = (...args) => logs.push(args.join(' '));
  try {
    const error = await sendSmtpMail({
      host: '127.0.0.1',
      port: fake.port,
      user: 'bridge@test',
      pass: 'super-secret-123',
      from: 'bridge@test',
      to: 'neon@test',
      text: 'x',
      timeoutMs: 2000,
      tlsOptions: { rejectUnauthorized: false },
    }).then(() => null, (failure) => failure);
    assert.ok(error, 'el envío debía fallar con 535');
    assert.match(error.message, /535/);
    const encoded = Buffer.from('super-secret-123').toString('base64');
    assert.doesNotMatch(error.message, /super-secret-123/);
    assert.doesNotMatch(error.message, new RegExp(encoded.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.equal(logs.some((line) => line.includes('super-secret-123') || line.includes(encoded)), false);
  } finally {
    console.log = original.log;
    console.error = original.error;
    console.warn = original.warn;
    await fake.close();
  }
});

test('un servidor mudo dispara timeout sin colgarse', async () => {
  const fake = await startFakeSmtp({ silent: true });
  try {
    const start = Date.now();
    await assert.rejects(
      sendSmtpMail({
        host: '127.0.0.1',
        port: fake.port,
        user: 'bridge@test',
        pass: 'super-secret-123',
        from: 'bridge@test',
        to: 'neon@test',
        text: 'x',
        timeoutMs: 200,
      }),
      /timeout/i,
    );
    assert.ok(Date.now() - start < 3000);
  } finally {
    await fake.close();
  }
});
