'use strict';

import { randomBytes } from 'node:crypto';
import { inheritBatchId, registerMessageBatch } from '../batches.js';
import { writeReturnFile } from '../bridge-results.js';
import { httpError } from '../../helpers/safe-path.js';
import {
  approvePendingMessage,
  dispatcherFor,
  isAutoModeActive,
  isRelayAutoModeActive,
  resolveProject,
  retryApprovedMessage,
} from './approval.js';
import { KINDS, createMessageRecord } from './message.model.js';
import { RELAY_KIND, relayPackageError, validateRelayOnDisk } from '../neon-relay.js';
import { filterMessages } from './message.search.js';
import { autoArchiveEphemeralOnReport } from '../sessions/session-archive.js';

function newId() {
  return `MSG-${randomBytes(3).toString('hex')}`;
}

// Candado en memoria contra el doble clic: mientras una acción (approve, return
// o reject) está en curso sobre un mensaje, cualquier segunda petición sobre el
// mismo id responde 409 sin volver a despachar ni abrir otra terminal.
const inFlightActions = new Set();
export const ACTION_BUSY = 'Acción ya en curso para este mensaje';

export async function runExclusiveAction(id, handler) {
  if (inFlightActions.has(id)) throw httpError(409, ACTION_BUSY);
  inFlightActions.add(id);
  try {
    return await handler();
  } finally {
    inFlightActions.delete(id);
  }
}

async function mutatePending(deps, id, apply) {
  let item;
  await deps.queue.update((data) => {
    item = data.messages.find((message) => message.id === id);
    if (!item) throw httpError(404, 'Mensaje no encontrado');
    if (item.status !== 'pending') throw httpError(409, `El mensaje está ${item.status}`);
    apply(item);
    item.updatedAt = new Date().toISOString();
    return data;
  });
  deps.hub.publish({ type: 'message.updated', data: item });
  return item;
}

export async function listMessages(deps, req, res) {
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  const kind = typeof req.query.kind === 'string' ? req.query.kind.trim() : '';
  if (kind && !KINDS.includes(kind)) {
    throw httpError(400, `kind inválido: usa ${KINDS.join(' o ')}`);
  }
  const data = await deps.queue.read();
  res.json({
    success: true,
    message: 'Mensajes',
    data: { messages: filterMessages(data.messages, { q, kind }) },
  });
}

// En AUTO, los reportes salientes de agentes locales hacia NEON-ORQ (vía MCP)
// no esperan aprobación humana. cmd.run nunca se auto-aprueba por esta vía.
// P3-09: neon.relay se auto-aprueba con su propio flag (autoRelay), que por
// defecto sigue al modo AUTO general.
function isAutoNeonReport(deps, item) {
  if (item?.kind === 'session.archive') return isAutoModeActive(deps);
  if (item?.kind === RELAY_KIND) return isRelayAutoModeActive(deps);
  return item?.kind === 'message.send'
    && item?.to === 'NEON-ORQ'
    && isAutoModeActive(deps);
}

export async function createMessage(deps, req, res) {
  const input = await inheritBatchId(deps, { ...req.record });
  if (input.kind === RELAY_KIND) {
    const check = await validateRelayOnDisk({
      driveDir: deps.config.bridge.driveDir,
      project: input.project,
      targetProject: input.targetProject,
    });
    if (!check.ok) throw httpError(400, check.error);
  }
  let item;
  await deps.queue.update((data) => {
    if (!Array.isArray(data.messages)) data.messages = [];
    if (input.id && data.messages.some((message) => message.id === input.id)) {
      throw httpError(409, 'El mensaje ya existe');
    }
    let id = input.id || newId();
    while (data.messages.some((message) => message.id === id)) id = newId();
    item = createMessageRecord({ ...input, id });
    data.messages.push(item);
    return data;
  });
  if (item.batch) {
    try {
      await registerMessageBatch(deps, item);
    } catch (error) {
      console.error(`Aduana | lote ${item.batch.id}: ${error.message}`);
    }
  }
  deps.hub.publish({ type: 'message.queued', data: item });
  if (isAutoNeonReport(deps, item)) {
    try {
      item = await runExclusiveAction(item.id, () =>
        approvePendingMessage(deps, item, { autoApproved: true }),
      );
    } catch (error) {
      // Si el despacho falla, el mensaje queda tal cual (pending) para la aduana.
      console.error(`Aduana | auto-aprobación ${item.id}: ${error.message}`);
      const stored = await deps.queue.read();
      item = (stored.messages || []).find((message) => message.id === item.id) || item;
    }
  }
  try {
    await autoArchiveEphemeralOnReport(deps, item);
  } catch (error) {
    console.error(`Aduana | auto-archivo ${item?.id}: ${error.message}`);
  }
  res.status(201).json({ success: true, message: 'Mensaje en cola', data: { message: item } });
}

export async function patchMessage(deps, req, res) {
  // Al editar origen/destino de un relay se revalida el inbox destino para no
  // guardar un paquete que luego no podría entregarse al aprobarse.
  if (req.changes.targetProject != null || req.changes.project != null) {
    const stored = (await deps.queue.read()).messages.find((message) => message.id === req.params.id);
    if (stored?.kind === RELAY_KIND) {
      const check = await validateRelayOnDisk({
        driveDir: deps.config.bridge.driveDir,
        project: req.changes.project != null ? req.changes.project : stored.project,
        targetProject: req.changes.targetProject != null
          ? req.changes.targetProject
          : stored.targetProject,
      });
      if (!check.ok) throw httpError(400, check.error);
    }
  }
  const item = await mutatePending(deps, req.params.id, (message) => {
    Object.assign(message, req.changes);
    if (message.kind === RELAY_KIND) {
      const problem = relayPackageError(message.project, message.targetProject);
      if (problem) throw httpError(400, problem);
    }
  });
  res.json({ success: true, message: 'Mensaje actualizado', data: { message: item } });
}

export async function approveMessage(deps, req, res) {
  const item = await runExclusiveAction(req.params.id, async () => {
    const current = (await deps.queue.read()).messages.find((message) => message.id === req.params.id);
    if (!current) throw httpError(404, 'Mensaje no encontrado');
    if (current.status !== 'pending') throw httpError(409, `El mensaje está ${current.status}`);
    return approvePendingMessage(deps, current);
  });
  res.json({ success: true, message: 'Mensaje aprobado', data: { message: item } });
}

// P3-06 · POST /api/messages/:id/retry: solo un mensaje approved cuyo último
// despacho falló puede reenviarse. El candado compartido evita el doble clic
// (y responde 409 ante dos peticiones concurrentes).
export async function retryMessage(deps, req, res) {
  const result = await runExclusiveAction(req.params.id, async () => {
    const current = (await deps.queue.read()).messages.find((message) => message.id === req.params.id);
    if (!current) throw httpError(404, 'Mensaje no encontrado');
    if (current.status !== 'approved') {
      throw httpError(409, `El mensaje está ${current.status}; solo se reintenta un despacho aprobado`);
    }
    if (current.dispatch?.ok === true) {
      throw httpError(409, 'El mensaje ya fue entregado; no hay nada que reintentar');
    }
    return retryApprovedMessage(deps, current);
  });
  res.json({
    success: true,
    message: 'Mensaje re-despachado',
    data: {
      ok: result.dispatch.ok,
      message: result.message,
      dispatch: result.dispatch,
    },
  });
}

// Devolver una orden de NEON-ORQ escribe RET-<id>.json en su inbox y, si el
// trigger está activo, manda el ping SMTP para que Gemini lea la nota humana.
async function notifyNeonReturn(deps, item) {
  const project = await resolveProject(deps, item);
  let retFile = '';
  let retError = '';
  try {
    retFile = await writeReturnFile({
      driveDir: deps.config.bridge.driveDir,
      message: item,
      project,
      note: item.note,
    });
  } catch (error) {
    retError = error.message;
  }
  const prefix = project ? `${project}/` : '';
  let ping = null;
  try {
    const dispatcher = dispatcherFor(deps);
    if (typeof dispatcher.sendPing === 'function') {
      ping = await dispatcher.sendPing({
        subject: `${prefix}RET-${item.id}`,
        text: `RET ${item.id} · ${item.title || ''} · nota: ${item.note || ''}`,
      });
    }
  } catch (error) {
    ping = { delivered: false, error: error.message };
  }
  let saved = item;
  await deps.queue.update((data) => {
    const found = data.messages.find((message) => message.id === item.id);
    if (found) {
      found.returnFile = retFile;
      found.returnError = retError;
      found.returnPing = ping;
      found.updatedAt = new Date().toISOString();
      saved = found;
    }
    return data;
  });
  deps.hub.publish({ type: 'message.updated', data: saved });
  return saved;
}

export async function returnMessage(deps, req, res) {
  const note = typeof req.body?.note === 'string' ? req.body.note : undefined;
  const item = await runExclusiveAction(req.params.id, async () => {
    let returned = await mutatePending(deps, req.params.id, (message) => {
      message.status = 'returned';
      if (note != null) message.note = note;
    });
    if (returned.from === 'NEON-ORQ' || returned.kind === RELAY_KIND) {
      returned = await notifyNeonReturn(deps, returned);
    }
    return returned;
  });
  res.json({ success: true, message: 'Mensaje devuelto', data: { message: item } });
}

export async function rejectMessage(deps, req, res) {
  const note = typeof req.body?.note === 'string' ? req.body.note : undefined;
  const item = await runExclusiveAction(req.params.id, () =>
    mutatePending(deps, req.params.id, (message) => {
      message.status = 'rejected';
      message.note = note || message.note || 'Rechazado en aduana.';
    }),
  );
  res.json({ success: true, message: 'Mensaje rechazado', data: { message: item } });
}
