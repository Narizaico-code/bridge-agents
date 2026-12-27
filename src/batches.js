'use strict';

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { JsonStore } from '../helpers/json-store.js';
import { projectBase } from '../helpers/project.js';

// Barrera por lote: cuando se envían 2+ tareas en paralelo, las respuestas se
// acumulan en data/batches.json y solo se manda UN ping a Gemini Neon cuando
// llegan todas (o cuando vence el timeout). Los paquetes sin `batch` no cambian.
export const BATCH_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
export const DEFAULT_BATCH_TIMEOUT_MIN = 45;

// Un JsonStore por archivo y proceso: todos los módulos comparten el candado.
const stores = new Map();

export function parseBatchId(value) {
  if (typeof value !== 'string') return null;
  const id = value.trim();
  return BATCH_ID_RE.test(id) ? id : null;
}

function batchError(field, message) {
  const error = new Error(message);
  error.status = 400;
  error.field = field;
  return error;
}

// Acepta { batch: { id, expected, timeoutMin } }, { batchId } y { urgent }.
// Devuelve { batchId, batch: spec|null, urgent }; lanza error 400 si algo no cuadra.
export function parseBatchSpec(input) {
  const raw = input && typeof input === 'object' ? input : {};
  let batchId = '';
  let batch = null;
  if (raw.batch != null) {
    if (typeof raw.batch !== 'object' || Array.isArray(raw.batch)) {
      throw batchError('batch', 'batch debe ser un objeto { id, expected, timeoutMin }');
    }
    const id = parseBatchId(raw.batch.id);
    if (!id) {
      throw batchError('batch.id', 'batch.id inválido: usa letras, números, guiones o guion bajo');
    }
    const expected = Number(raw.batch.expected);
    if (!Number.isInteger(expected) || expected < 1) {
      throw batchError('batch.expected', 'batch.expected debe ser un entero >= 1');
    }
    const timeoutMin = raw.batch.timeoutMin == null
      ? DEFAULT_BATCH_TIMEOUT_MIN
      : Number(raw.batch.timeoutMin);
    if (!Number.isFinite(timeoutMin) || timeoutMin <= 0) {
      throw batchError('batch.timeoutMin', 'batch.timeoutMin debe ser un número positivo');
    }
    batchId = id;
    batch = { id, expected, timeoutMin };
  }
  if (raw.batchId != null && raw.batchId !== '') {
    const id = parseBatchId(raw.batchId);
    if (!id) {
      throw batchError('batchId', 'batchId inválido: usa letras, números, guiones o guion bajo');
    }
    if (batchId && batchId !== id) {
      throw batchError('batchId', 'batchId no coincide con batch.id');
    }
    batchId = batchId || id;
  }
  return { batchId, batch, urgent: raw.urgent === true };
}

export function batchStoreFor(deps) {
  if (deps?.batches?.read && deps?.batches?.update) return deps.batches;
  const dataDir = deps?.config?.bridge?.dataDir;
  if (!dataDir) return null;
  const file = path.join(dataDir, 'batches.json');
  let store = stores.get(file);
  if (!store) {
    store = new JsonStore(file, { batches: [] });
    stores.set(file, store);
  }
  return store;
}

// Crea o actualiza la entrada del lote. openedAt solo se fija la primera vez.
export async function registerBatch(store, { batch, project = '', ids = [] }) {
  if (!store?.update || !batch?.id) return null;
  let saved = null;
  await store.update((data) => {
    if (!Array.isArray(data.batches)) data.batches = [];
    let record = data.batches.find((entry) => entry.id === batch.id);
    if (!record) {
      record = {
        id: batch.id,
        project: project || '',
        expected: batch.expected,
        timeoutMin: batch.timeoutMin,
        openedAt: new Date().toISOString(),
        expectedIds: [],
        receivedIds: [],
        items: [],
        status: 'open',
        flushedAt: null,
        reason: '',
      };
      data.batches.push(record);
    } else if (record.status === 'open') {
      if (!record.project && project) record.project = project;
      if (batch.expected > Number(record.expected || 0)) record.expected = batch.expected;
      if (batch.timeoutMin) record.timeoutMin = batch.timeoutMin;
    }
    if (!Array.isArray(record.expectedIds)) record.expectedIds = [];
    for (const id of ids) {
      if (typeof id === 'string' && id && !record.expectedIds.includes(id)) {
        record.expectedIds.push(id);
      }
    }
    saved = structuredClone(record);
    return data;
  });
  return saved;
}

export async function registerMessageBatch(deps, message) {
  const store = batchStoreFor(deps);
  if (!store || !message?.batch) return null;
  return registerBatch(store, {
    batch: message.batch,
    project: message.project || '',
    ids: [message.id],
  });
}

// Si la sesión origen tiene batchId guardado, el mensaje lo hereda.
export async function inheritBatchId(deps, record) {
  if (!record || record.batchId || !record.from || !deps?.sessions?.read) return record;
  try {
    const data = await deps.sessions.read();
    const session = (data?.sessions || []).find((entry) => entry.id === record.from);
    if (session?.batchId) {
      record.batchId = session.batchId;
      record.batchInherited = true;
    }
  } catch {
    // Sesiones ilegibles: el mensaje sigue sin lote.
  }
  return record;
}

function manifestOf(record, reason, flushedAt) {
  const receivedIds = Array.isArray(record.receivedIds) ? record.receivedIds : [];
  return {
    id: `BATCH-${record.id}`,
    kind: 'batch.summary',
    batchId: record.id,
    project: record.project || '',
    reason,
    expected: record.expected,
    receivedIds: [...receivedIds],
    missingCount: Math.max(0, Number(record.expected) - receivedIds.length),
    items: Array.isArray(record.items) ? record.items : [],
    openedAt: record.openedAt,
    flushedAt,
  };
}

async function writeManifest(driveDir, manifest) {
  if (!driveDir) return '';
  const inbox = path.join(projectBase(driveDir, manifest.project), 'inbox');
  await mkdir(inbox, { recursive: true });
  const file = path.join(inbox, `${manifest.id}.json`);
  await writeFile(file, JSON.stringify(manifest, null, 2), 'utf8');
  return file;
}

function batchMail(record) {
  const prefix = record.project ? `${record.project}/` : '';
  const ids = record.receivedIds.join(', ') || 'ninguno';
  return {
    subject: `${prefix}BATCH-${record.id}`,
    text: `BATCH ${record.id} · ${record.reason} · `
      + `${record.receivedIds.length}/${record.expected} · ids: ${ids}`,
  };
}

// P3-11: el ping persiste en batches.json; si falla, el lote queda
// flush-pending para que el barrido (o /reping) lo reintente.
function pingSnapshot(ping, subject, at) {
  return {
    delivered: ping?.delivered === true,
    error: ping?.error || '',
    subject,
    at,
  };
}

// sendPing recibe { subject, text } y devuelve el resultado del correo.
export function createBatchService({
  store,
  driveDir = '',
  sendPing,
  now = Date.now,
  retryMinMs = 60000,
  flushingTtlMs = 120000,
  forceFlushing = false,
}) {
  const ttlMs = Number.isFinite(Number(flushingTtlMs)) && Number(flushingTtlMs) >= 0
    ? Number(flushingTtlMs)
    : 120000;
  const flushingExpired = (record) => {
    if (forceFlushing) return true;
    const stamp = Date.parse(record.flushingAt || record.updatedAt || 0);
    return !Number.isFinite(stamp) || now() - stamp >= ttlMs;
  };

  async function deliver(record) {
    const manifest = manifestOf(record, record.reason, record.flushedAt);
    let manifestFile = '';
    let fileError = '';
    try {
      manifestFile = await writeManifest(driveDir, manifest);
    } catch (error) {
      fileError = error.message;
    }
    const mail = batchMail(record);
    let ping = null;
    if (typeof sendPing === 'function') {
      try {
        ping = await sendPing(mail);
      } catch (error) {
        ping = { delivered: false, error: error.message };
      }
    } else {
      ping = { delivered: false, error: 'sendPing no configurado' };
    }
    const entry = pingSnapshot(ping, mail.subject, new Date(now()).toISOString());
    const ok = entry.delivered && !fileError;
    let saved = null;
    await store.update((data) => {
      const found = (Array.isArray(data.batches) ? data.batches : [])
        .find((item) => item.id === record.id);
      if (!found) return data;
      found.ping = entry;
      found.status = ok ? 'flushed' : 'flush-pending';
      delete found.flushingAt;
      if (fileError) found.fileError = fileError;
      else delete found.fileError;
      if (ok && !found.flushedAt) found.flushedAt = entry.at;
      saved = structuredClone(found);
      return data;
    });
    return {
      ...(saved || { ...record, ping: entry, status: ok ? 'flushed' : 'flush-pending' }),
      manifest,
      manifestFile,
      fileError,
      ping: entry,
    };
  }

  async function flush(batchId, reason) {
    if (!store?.update) return null;
    let claimed = null;
    await store.update((data) => {
      const record = (Array.isArray(data.batches) ? data.batches : [])
        .find((entry) => entry.id === batchId);
      if (!record || record.status !== 'open') return data;
      record.status = 'flushing';
      record.reason = reason;
      record.flushedAt = new Date(now()).toISOString();
      record.flushingAt = record.flushedAt;
      claimed = structuredClone(record);
      return data;
    });
    if (!claimed) return null;
    return deliver(claimed);
  }

  async function reping(batchId) {
    if (!store?.update) return null;
    let claim = null;
    await store.update((data) => {
      const found = (Array.isArray(data.batches) ? data.batches : [])
        .find((entry) => entry.id === batchId);
      if (!found) return data;
      if (found.status === 'open') {
        claim = { ...structuredClone(found), open: true };
        return data;
      }
      if (found.status === 'flushing' && !flushingExpired(found)) {
        claim = { ...structuredClone(found), busy: true };
        return data;
      }
      found.status = 'flushing';
      found.flushingAt = new Date(now()).toISOString();
      claim = structuredClone(found);
      return data;
    });
    if (!claim) return null;
    if (claim.open) return { ...claim, error: 'El lote sigue abierto' };
    if (claim.busy) return { ...claim, error: 'El lote ya se está volcando' };
    return deliver(claim);
  }

  async function record({ batchId, item, project = '' }) {
    if (!store?.update || !batchId || !item?.id) {
      return { tracked: false, reason: 'sin-lote' };
    }
    let snapshot = null;
    await store.update((data) => {
      const found = (Array.isArray(data.batches) ? data.batches : [])
        .find((entry) => entry.id === batchId);
      if (!found) {
        snapshot = { found: false };
        return data;
      }
      if (!found.project && project) found.project = project;
      if (!Array.isArray(found.receivedIds)) found.receivedIds = [];
      if (!Array.isArray(found.items)) found.items = [];
      if (!found.receivedIds.includes(item.id)) {
        found.receivedIds.push(item.id);
        found.items.push({ ...item });
      }
      snapshot = {
        found: true,
        status: found.status,
        received: found.receivedIds.length,
        expected: Number(found.expected),
      };
      return data;
    });
    if (!snapshot?.found) return { tracked: false, reason: 'lote-desconocido' };
    if (snapshot.status !== 'open') return { tracked: false, reason: 'lote-ya-volcado' };
    if (snapshot.received >= snapshot.expected) {
      const flushed = await flush(batchId, 'completed');
      return { tracked: true, flushed: Boolean(flushed), batch: flushed };
    }
    return {
      tracked: true,
      retained: true,
      received: snapshot.received,
      expected: snapshot.expected,
    };
  }

  async function sweep() {
    if (!store?.read) return [];
    const data = await store.read();
    const list = Array.isArray(data?.batches) ? data.batches : [];
    const flushed = [];
    const retryMs = Number.isFinite(Number(retryMinMs)) && Number(retryMinMs) >= 0
      ? Number(retryMinMs)
      : 60000;
    for (const record of list) {
      if (record.status === 'flushing') {
        if (!flushingExpired(record)) continue;
        const result = await reping(record.id);
        if (result && !result.open && !result.busy) flushed.push(result);
        continue;
      }
      if (record.status === 'flush-pending') {
        const pingAt = Date.parse(record.ping?.at || '');
        if (Number.isFinite(pingAt) && now() - pingAt < retryMs) continue;
        const result = await reping(record.id);
        if (result && !result.open && !result.busy) flushed.push(result);
        continue;
      }
      if (record.status !== 'open') continue;
      const timeoutMin = Number(record.timeoutMin) > 0
        ? Number(record.timeoutMin)
        : DEFAULT_BATCH_TIMEOUT_MIN;
      const openedAt = Date.parse(record.openedAt);
      if (!Number.isFinite(openedAt)) continue;
      if (now() - openedAt < timeoutMin * 60_000) continue;
      const result = await flush(record.id, 'timeout');
      if (result) flushed.push(result);
    }
    return flushed;
  }

  return { flush, record, sweep, reping };
}

// Barrido periódico que llama el watcher: un agente colgado no deja dormido a Gemini.
export async function sweepBatches(deps, options = {}) {
  const store = batchStoreFor(deps);
  const dispatcher = deps?.dispatcher;
  if (!store || typeof dispatcher?.sendPing !== 'function') return [];
  const service = createBatchService({
    store,
    driveDir: deps?.config?.bridge?.driveDir || '',
    sendPing: (args) => dispatcher.sendPing(args),
    now: options.now,
    retryMinMs: deps?.config?.bridge?.batchRetryMs,
    flushingTtlMs: deps?.config?.bridge?.batchFlushingTtlMs,
    forceFlushing: options.forceFlushing === true,
  });
  return service.sweep();
}

// POST /api/batches/:id/reping: reintento manual del ping de un lote ya volcado.
export async function repingBatch(deps, batchId) {
  const store = batchStoreFor(deps);
  if (!store) return null;
  const dispatcher = deps?.dispatcher;
  const sendPing = typeof dispatcher?.sendPing === 'function'
    ? (args) => dispatcher.sendPing(args)
    : undefined;
  const service = createBatchService({
    store,
    driveDir: deps?.config?.bridge?.driveDir || '',
    sendPing,
    now: deps?.now,
    retryMinMs: 0,
    flushingTtlMs: deps?.config?.bridge?.batchFlushingTtlMs,
  });
  return service.reping(batchId);
}

// Timer independiente del watcher: un lote flush-pending no espera a que Drive
// reciba un archivo nuevo. Devuelve stop() para apagarlo con el servidor.
export function startBatchSweeper(deps, options = {}) {
  const configured = Number(
    options.intervalMs ?? deps?.config?.bridge?.batchSweepMs ?? 60000,
  );
  const intervalMs = Number.isFinite(configured) && configured > 0 ? configured : 60000;
  let stopped = false;
  const run = (extra = {}) => {
    if (stopped) return;
    sweepBatches(deps, extra).catch((error) => {
      console.error(`Batch | barrido: ${error.message}`);
    });
  };
  // Al arrancar no hay flush en vuelo: todo `flushing` previo es huérfano.
  run({ forceFlushing: true });
  const timer = setInterval(run, intervalMs);
  timer.unref?.();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
