'use strict';

import { mkdir, readFile, readdir, rename, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { watch } from 'node:fs';
import { reportFailedFile } from './failed-alerts.js';
import { isReservedDir, parseProject, projectBase, projectBuckets } from './project.js';
import { inheritBatchId, registerMessageBatch, sweepBatches } from '../src/batches.js';
import { messageFromOutbox } from '../src/messages/message.model.js';
import { autoApproveMessage } from '../src/messages/approval.js';
import { RELAY_KIND, validateRelayOnDisk } from '../src/neon-relay.js';
import { autoArchiveEphemeralOnReport } from '../src/sessions/session-archive.js';

const gates = new Map();
// Google Drive para escritorio publica los archivos en dos pasos. En lugar de
// bloquear el scan con sleeps, cada archivo guarda aquí su primer fallo y su
// estabilidad (size/mtimeMs): los ciclos siguientes lo reintentan hasta que
// vence la ventana de gracia.
const failures = new Map();
// Mensajes que ya están en la cola pero cuyo rename a ingested/ aún no se
// confirmó. El próximo poll que recupere el rename debe emitir message.queued.
const pendingEvents = new Set();
const ARCHIVE_BUCKETS = ['ingested', 'failed'];
// Drive publica en dos pasos: 30 s + dos lecturas estables evitan falsos failed/.
const DEFAULT_GRACE_MS = 30000;

function withDriveLock(dir, task) {
  const prev = gates.get(dir) || Promise.resolve();
  const run = prev.then(task, task);
  gates.set(dir, run.then(() => {}, () => {}));
  return run;
}

function graceMsOf(deps) {
  const configured = Number(
    deps?.config?.bridge?.watcherGraceMs ??
      process.env.BRIDGE_WATCHER_GRACE_MS ??
      DEFAULT_GRACE_MS,
  );
  return Number.isFinite(configured) && configured >= 0 ? configured : DEFAULT_GRACE_MS;
}

async function moveFile(baseDir, bucket, name, full) {
  const destDir = path.join(baseDir, bucket);
  await mkdir(destDir, { recursive: true });
  let dest = path.join(destDir, name);
  try {
    await stat(dest);
    dest = path.join(destDir, `${Date.now()}-${name}`);
  } catch {
    // el nombre está libre
  }
  try {
    await rename(full, dest);
    return dest;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

async function archiveFiles(bucketDir) {
  let entries;
  try {
    entries = await readdir(bucketDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const full = path.join(bucketDir, entry.name);
    try {
      const info = await stat(full);
      files.push({ full, name: entry.name, mtime: info.mtimeMs });
    } catch {
      // el archivo cambió mientras se listaba; la próxima rotación lo verá
    }
  }
  files.sort((a, b) => a.mtime - b.mtime || a.name.localeCompare(b.name));
  return files;
}

// Conserva los N archivos más recientes de ingested/ y failed/. Nunca toca
// data/queue.json: la cola vive fuera de la carpeta sincronizada de Drive.
export async function rotateArchive(driveDir, maxFiles = 200) {
  const limit = Number(maxFiles);
  if (!Number.isFinite(limit) || limit <= 0) return [];
  const removed = [];
  for (const bucket of ARCHIVE_BUCKETS) {
    const files = await archiveFiles(path.join(driveDir, bucket));
    const excess = files.slice(0, Math.max(0, files.length - limit));
    for (const file of excess) {
      try {
        await unlink(file.full);
        removed.push(file.full);
      } catch {
        // si Drive lo tiene bloqueado se reintenta en la próxima pasada
      }
    }
  }
  return removed;
}

function noteFailure(full, reason, info) {
  const now = Date.now();
  const previous = failures.get(full);
  const size = Number.isFinite(info?.size) ? info.size : null;
  const mtimeMs = Number.isFinite(info?.mtimeMs) ? info.mtimeMs : null;
  const state = previous || { firstFailedAt: now, attempts: 0 };
  state.stable = Boolean(previous) && previous.size === size && previous.mtimeMs === mtimeMs;
  state.size = size;
  state.mtimeMs = mtimeMs;
  state.reason = reason || 'inválido';
  state.attempts = (previous?.attempts || 0) + 1;
  failures.set(full, state);
  return state;
}

async function retryOrFail(deps, full, name, reason, info, project = '') {
  const state = noteFailure(full, reason, info);
  // Dos lecturas con el mismo size/mtime: nunca se mueve un archivo a medio
  // escribir a failed/. Recién después se respeta la ventana de gracia.
  if (!state.stable) return false;
  if (Date.now() - state.firstFailedAt < graceMsOf(deps)) return false;
  try {
    const dest = await moveFile(projectBase(deps.config.bridge.driveDir, project), 'failed', name, full);
    failures.delete(full);
    if (dest) {
      await reportFailedFile({
        deps,
        driveDir: deps.config.bridge.driveDir,
        project,
        name,
        dest,
        reason: state.reason,
        size: state.size,
        attempts: state.attempts,
        failedAt: new Date().toISOString(),
      });
    }
  } catch (error) {
    // El archivo sigue en outbox: otro poll reintentará el movimiento.
    console.error(`Drive | no se pudo mover ${name} a failed: ${error.message}`);
  }
  return true;
}

async function processOutboxFile(deps, outbox, name, project = '') {
  const full = path.join(outbox, name);
  let info;
  try {
    info = await stat(full);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      failures.delete(full);
      return null;
    }
    await retryOrFail(deps, full, name, error?.code || error?.message, null, project);
    return null;
  }
  if (!info.isFile()) return null;

  let raw;
  try {
    raw = JSON.parse(await readFile(full, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') {
      failures.delete(full);
      return null;
    }
    const reason = error instanceof SyntaxError ? 'JSON incompleto' : error?.code || error?.message;
    await retryOrFail(deps, full, name, reason, info, project);
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    await retryOrFail(deps, full, name, 'forma inválida', info, project);
    return null;
  }

  let incoming;
  try {
    incoming = messageFromOutbox(raw, name, project);
  } catch (error) {
    await retryOrFail(deps, full, name, error?.message || 'mensaje inválido', info, project);
    return null;
  }
  if (incoming.kind === RELAY_KIND) {
    const check = await validateRelayOnDisk({
      driveDir: deps.config.bridge.driveDir,
      project: incoming.project,
      targetProject: incoming.targetProject,
    });
    if (!check.ok) {
      await retryOrFail(deps, full, name, check.error, info, project);
      return null;
    }
  }
  await inheritBatchId(deps, incoming);

  let created = null;
  let queued = null;
  await deps.queue.update((data) => {
    if (!Array.isArray(data.messages)) data.messages = [];
    const existing = data.messages.find((item) => item.id === incoming.id);
    if (existing) {
      queued = existing;
      return data;
    }
    data.messages.push(incoming);
    created = incoming;
    queued = incoming;
    pendingEvents.add(incoming.id);
    return data;
  });

  try {
    await moveFile(projectBase(deps.config.bridge.driveDir, project), 'ingested', name, full);
  } catch (error) {
    // El mensaje ya está en la cola; no se aborta el scan y el rename se
    // reintenta en el próximo poll conservando el aviso pendiente.
    console.error(`Drive | no se pudo mover ${name} a ingested: ${error.message}`);
    return null;
  }

  failures.delete(full);
  if (created?.batch) {
    try {
      await registerMessageBatch(deps, created);
    } catch (error) {
      console.error(`Drive | lote ${created.id}: ${error.message}`);
    }
  }
  if (!pendingEvents.has(incoming.id)) return null;
  pendingEvents.delete(incoming.id);
  // Si el rename falló antes y ahora se recupera (o el archivo ya no está),
  // igual se emite el evento porque el mensaje sí quedó encolado.
  return created || queued || incoming;
}

function pruneFailures(outbox, names) {
  const prefix = outbox.endsWith(path.sep) ? outbox : `${outbox}${path.sep}`;
  const present = new Set(names.map((name) => path.join(outbox, name)));
  for (const full of failures.keys()) {
    if (full.startsWith(prefix) && !present.has(full)) failures.delete(full);
  }
}

async function projectNames(driveDir) {
  let entries;
  try {
    entries = await readdir(driveDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const names = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || isReservedDir(entry.name)) continue;
    const slug = parseProject(entry.name);
    if (slug) names.push(slug);
  }
  return names.sort();
}

async function scanOutbox(deps, outbox, project, shouldStop) {
  const names = (await readdir(outbox)).sort();
  pruneFailures(outbox, names);
  const ingested = [];
  for (const name of names) {
    if (shouldStop?.()) break;
    if (!name.endsWith('.json') || name.startsWith('.')) continue;
    try {
      const message = await processOutboxFile(deps, outbox, name, project);
      if (message) {
        ingested.push(message);
        deps.hub?.publish({ type: 'message.queued', data: message });
        try {
          await autoArchiveEphemeralOnReport(deps, message);
        } catch (error) {
          console.error(`Drive | auto-archivo ${name}: ${error.message}`);
        }
        // Auto-modo del backend: aprueba y despacha incluso sin navegador.
        try {
          await autoApproveMessage(deps, message);
        } catch (error) {
          console.error(`Drive | auto-modo ${name}: ${error.message}`);
        }
      }
    } catch (error) {
      // Un archivo jamás debe abortar el lote ni la rotación posterior.
      console.error(`Drive | ${name}: ${error.message}`);
    }
  }
  return ingested;
}

async function scanOnce(deps, shouldStop) {
  if (shouldStop?.()) return [];
  const bridge = deps.config.bridge;
  const driveDir = bridge.driveDir;
  await mkdir(driveDir, { recursive: true });
  const rootOutbox = path.join(driveDir, 'outbox');
  await mkdir(rootOutbox, { recursive: true });

  const projects = await projectNames(driveDir);
  const bases = [driveDir, ...projects.map((project) => projectBase(driveDir, project))];
  const ingested = [];

  for (const project of ['', ...projects]) {
    if (shouldStop?.()) break;
    const buckets = projectBuckets(driveDir, project);
    await mkdir(buckets.outbox, { recursive: true });
    const batch = await scanOutbox(deps, buckets.outbox, project, shouldStop);
    ingested.push(...batch);
  }

  if (!shouldStop?.()) {
    for (const base of bases) {
      try {
        await rotateArchive(base, bridge.archiveMaxFiles ?? 200);
      } catch (error) {
        console.error(`Drive | rotación: ${error.message}`);
      }
    }
    // Barrera por lote: un lote sin respuestas completas no debe dormir a Gemini.
    try {
      await sweepBatches(deps);
    } catch (error) {
      console.error(`Drive | barrido de lotes: ${error.message}`);
    }
  }
  return ingested;
}

export function ingestOutbox(deps, options = {}) {
  return withDriveLock(deps.config.bridge.driveDir, () =>
    scanOnce(deps, options.shouldStop),
  );
}

export function startDriveWatcher(deps) {
  let watcher;
  let stopped = false;
  let inFlight = false;
  let pendingScan = false;

  async function runScan() {
    if (stopped) return;
    inFlight = true;
    try {
      await ingestOutbox(deps, { shouldStop: () => stopped });
    } catch (err) {
      console.error(`Drive | ${err.message}`);
    } finally {
      inFlight = false;
      if (pendingScan) {
        pendingScan = false;
        tick();
      }
    }
  }

  function tick() {
    if (stopped) return;
    if (inFlight) {
      // Coalesce: muchos eventos/polls durante un scan piden uno solo extra.
      pendingScan = true;
      return;
    }
    runScan();
  }

  const timer = setInterval(tick, deps.config.bridge.watchPollMs);
  const driveDir = deps.config.bridge.driveDir;
  mkdir(path.join(driveDir, 'outbox'), { recursive: true })
    .then(() => {
      if (stopped) return;
      try {
        // El poll es la garantía; el watch recursivo solo adelanta el scan
        // cuando el sistema de archivos lo soporta (Windows/macOS).
        watcher = watch(driveDir, { recursive: true, persistent: false }, tick);
        watcher.on('error', () => {
          watcher?.close();
          try {
            watcher = watch(path.join(driveDir, 'outbox'), { persistent: false }, tick);
          } catch {
            watcher = null;
          }
        });
      } catch {
        watcher = watch(path.join(driveDir, 'outbox'), { persistent: false }, tick);
      }
    })
    .catch((err) => console.error(`Drive | ${err.message}`));

  return () => {
    stopped = true;
    pendingScan = false;
    clearInterval(timer);
    watcher?.close();
  };
}
