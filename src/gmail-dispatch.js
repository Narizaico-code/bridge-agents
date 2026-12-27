'use strict';

import { sendNeonPing } from './bridge-results.js';
import { singleLine } from './launch-plan.js';
import { logPingAttempt } from './ping-log.js';

// P3-11: el correo lleva una primera línea corta de resumen y hasta 2000
// caracteres limpios (sin CR/LF), para que NEON vea más que el asunto.
export function buildPingText(value, limit = 2000) {
  const max = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Number(limit) : 2000;
  const clean = singleLine(value);
  if (!clean) return '';
  if (clean.length <= 200) return clean.slice(0, max);
  const summary = clean.slice(0, 140).replace(/\s+\S*$/, '') || clean.slice(0, 140);
  const body = clean.slice(0, Math.max(0, max - summary.length - 2));
  return body ? `${summary}\n\n${body}` : summary.slice(0, max);
}

// Entrega hacia NEON-ORQ por Gmail: ping directo, retención por lote y el
// plan de `dispatchToGmail`. Vive aparte para no engordar el dispatcher.
export function createGmailDispatch({
  smtp = {},
  dryRun = false,
  sendMail,
  triggerActive = () => true,
  batches,
  dataDir = '',
  pingLogMaxBytes,
}) {
  const target = () => smtp.to || 'NEON-ORQ';

  async function sendPing({ subject, text, to }) {
    const tag = smtp.tag || process.env.BRIDGE_TRIGGER_TAG || 'BRIDGE';
    const fullSubject = subject.startsWith('[') ? subject : `[${tag}] ${subject}`;
    const cleanText = buildPingText(text);
    const at = new Date().toISOString();
    let ping;
    try {
      ping = await sendNeonPing({
        sendMail,
        smtp,
        triggerActive: triggerActive(),
        dryRun,
        to,
        subject: fullSubject,
        text: cleanText,
      });
    } catch (error) {
      ping = {
        channel: 'gmail',
        backend: 'gmail',
        delivered: false,
        target: to || target(),
        subject: fullSubject,
        error: error.message,
        reason: `SMTP falló: ${error.message}`,
      };
    }
    await logPingAttempt({
      dataDir,
      maxBytes: pingLogMaxBytes,
      entry: {
        at,
        subject: fullSubject,
        to: to || target(),
        target: ping?.target || target(),
        delivered: ping?.delivered === true,
        error: ping?.error || '',
        reason: ping?.reason || '',
        textLength: cleanText.length,
        dryRun: ping?.dryRun === true,
      },
    });
    return ping;
  }

  // Entrega diferida por lote: retiene el ping individual mientras el lote siga
  // abierto; la excepción es `urgent` (RET nunca pasa por aquí). Devuelve el ping
  // efectivamente emitido (o el marcador retained) y el estado del lote.
  async function deliverToNeon({ message, project, id, status, exitCode, subject, text }) {
    const batchId = String(message?.batchId || '').trim();
    const urgent = message?.urgent === true;
    if (batchId) {
      const outcome = await batches.record({
        batchId,
        project: project || '',
        item: {
          id,
          from: message?.from || '',
          status,
          exitCode: exitCode == null ? null : exitCode,
          title: message?.title || '',
        },
      });
      if (outcome.flushed) {
        const stored = outcome.batch?.ping || null;
        return {
          ping: stored
            ? {
                channel: 'gmail',
                backend: 'gmail',
                target: target(),
                reason: stored.delivered ? 'Ping de lote enviado' : 'Ping de lote falló; queda flush-pending',
                ...stored,
              }
            : null,
          batch: { id: batchId, flushed: outcome.batch?.status === 'flushed', status: outcome.batch?.status || 'flush-pending' },
        };
      }
      if (outcome.tracked && !urgent) {
        return {
          ping: {
            channel: 'gmail',
            backend: 'gmail',
            delivered: false,
            target: target(),
            retained: true,
            batchId,
            received: outcome.received,
            expected: outcome.expected,
            reason: 'Retenido por la barrera de lote',
          },
          batch: { id: batchId, retained: true, received: outcome.received, expected: outcome.expected },
        };
      }
    }
    const ping = await sendPing({ subject, text });
    return {
      ping,
      batch: batchId ? { id: batchId, immediate: urgent ? 'urgent' : 'sin-lote-abierto' } : null,
    };
  }

  async function dispatchToGmail(message) {
    const tag = smtp.tag || process.env.BRIDGE_TRIGGER_TAG || 'BRIDGE';
    const project = String(message.project || '').trim();
    const prefix = project ? `${project}/` : '';
    const subject = `[${tag}] ${prefix}${message.id}`;
    const base = { channel: 'gmail', backend: 'gmail', delivered: false, target: target(), subject, error: '' };
    const line = singleLine(
      `${project ? `[${project}] ` : ''}${message.from || 'LOCAL'} → NEON · ${message.title || message.body || message.id}`,
    ).slice(0, 2000);
    const delivery = await deliverToNeon({
      message,
      project,
      id: message.id,
      status: 'approved',
      exitCode: null,
      subject,
      text: line,
    });
    const plan = { ...base, ...(delivery.ping || {}) };
    if (delivery.batch) plan.batch = delivery.batch;
    return plan;
  }

  return { sendPing, deliverToNeon, dispatchToGmail };
}
