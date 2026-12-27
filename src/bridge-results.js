'use strict';

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { projectBase } from '../helpers/project.js';
import { safeFileName } from './messages/message.model.js';

// Cabecera compacta de 2 líneas para que el agente local sepa a quién y cómo
// responder sin depender de contexto externo.
export function bridgeContext(message) {
  const project = String(message?.project || '');
  const session = String(message?.spawn?.id || message?.to || '');
  const replyTo = String(message?.from || '');
  const batchId = String(message?.batchId || message?.batch?.id || '');
  const batchSuffix = batchId ? ` | batchId=${batchId}` : '';
  const replyBatch = batchId ? `, batchId="${batchId}"` : '';
  const mcp = `bridge_send_message con from="${session}", to="${replyTo}", project="${project}"${replyBatch}`;
  return [
    `[BRIDGE-AGENTES | project=${project} | session=${session} | replyTo=${replyTo}${batchSuffix}]`,
    `Al terminar o si tienes dudas, responde usando la herramienta MCP ${mcp} (adjuntando tu archivo .done si aplica).`,
  ].join('\n');
}

export function withBridgeContext(text, message, enabled = true) {
  const body = String(text ?? '').trim();
  if (!enabled || !body || body.includes('[BRIDGE-AGENTES |')) return body;
  return `${body}\n\n${bridgeContext(message)}`;
}

async function writeInboxFile(driveDir, project, name, pack) {
  if (!driveDir) return '';
  const inbox = path.join(projectBase(driveDir, project), 'inbox');
  await mkdir(inbox, { recursive: true });
  const file = path.join(inbox, name);
  await writeFile(file, JSON.stringify(pack, null, 2), 'utf8');
  return file;
}

// RES-<id>.json deja la salida del comando en el inbox del proyecto para que
// Gemini Neon la lea desde Drive.
export function writeCmdResultFile({ driveDir, message, result }) {
  const failed = result.status === 'failed' || result.exitCode !== 0 || result.timedOut === true;
  return writeInboxFile(driveDir, message.project, `RES-${safeFileName(message.id)}.json`, {
    id: `RES-${message.id}`,
    originalId: message.id,
    kind: 'cmd.run',
    status: failed ? 'failed' : 'completed',
    project: String(message.project || ''),
    from: message.from || '',
    cwd: result.cwd,
    command: result.command,
    exitCode: result.exitCode,
    timedOut: result.timedOut === true,
    timeoutMs: result.timeoutMs || 0,
    durationMs: result.durationMs,
    stdout: result.stdout,
    stderr: result.stderr,
    stdoutTruncated: result.stdoutTruncated === true,
    stderrTruncated: result.stderrTruncated === true,
    ...(message.batchId ? { batchId: message.batchId } : {}),
    finishedAt: new Date().toISOString(),
  });
}

// P4-03 · RES-<id>.json confirma a NEON el resultado de session.archive.
export function writeArchiveResultFile({
  driveDir, message, archivedIds = [], skippedIds = [], notFoundIds = [],
}) {
  return writeInboxFile(driveDir, message.project, `RES-${safeFileName(message.id)}.json`, {
    id: `RES-${message.id}`,
    originalId: message.id,
    kind: 'session.archive',
    status: 'completed',
    archivedIds,
    skippedIds,
    notFoundIds,
    ...(message.batchId ? { batchId: message.batchId } : {}),
    finishedAt: new Date().toISOString(),
  });
}

// RET-<id>.json devuelve a Gemini Neon la nota humana cuando el mensaje era
// una orden suya y el humano lo devolvió en la aduana.
export function writeReturnFile({ driveDir, message, project, note }) {
  return writeInboxFile(driveDir, project || message.project, `RET-${safeFileName(message.id)}.json`, {
    originalId: message.id,
    status: 'returned',
    title: message.title || '',
    note: note || '',
    returnedAt: new Date().toISOString(),
  });
}

// P3-05 · RET-startup-<sessionId>-<ts>.json avisa a NEON-ORQ de un arranque
// que no se confirmó (prompt interactivo, error de CLI o pantalla muda).
export function writeStartupAlertFile({
  driveDir, project, sessionId, paneId, tool, status, blockType, reason, checks, tail, ts,
}) {
  const stamp = ts || Date.now();
  const name = `RET-startup-${safeFileName(sessionId)}-${stamp}.json`;
  return writeInboxFile(driveDir, project, name, {
    id: `RET-startup-${sessionId}`,
    kind: 'startup.blocked',
    status: status || 'blocked_startup',
    blockType: blockType || '',
    reason: reason || '',
    project: String(project || ''),
    sessionId: String(sessionId || ''),
    paneId: String(paneId || ''),
    tool: String(tool || ''),
    checks: Array.isArray(checks) ? checks : [],
    tail: Array.isArray(tail) ? tail : [],
    // Bypass explícito: nunca se retiene por la barrera de lote.
    batchId: null,
    urgent: true,
    createdAt: new Date().toISOString(),
  });
}

export async function sendNeonPing({
  sendMail,
  smtp = {},
  triggerActive = true,
  dryRun = false,
  to,
  subject,
  text,
}) {
  const target = to || smtp.to || 'NEON-ORQ';
  const base = { channel: 'gmail', backend: 'gmail', delivered: false, target, subject, error: '' };
  if (!triggerActive) {
    return { ...base, reason: 'Trigger Gmail pausado desde la barra de estado' };
  }
  if (dryRun) {
    return { ...base, dryRun: true, reason: 'BRIDGE_DRY_RUN activo; no se envió correo' };
  }
  try {
    await sendMail({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      user: smtp.user,
      pass: smtp.pass,
      from: smtp.user,
      to: target,
      subject,
      text,
      timeoutMs: smtp.timeoutMs,
      attempts: smtp.attempts,
      retryDelayMs: smtp.retryDelayMs,
    });
    return { ...base, delivered: true, reason: 'Ping SMTP enviado a NEON' };
  } catch (error) {
    return { ...base, error: error.message, reason: `SMTP falló: ${error.message}` };
  }
}
