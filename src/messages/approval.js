'use strict';

import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { discoverSessions } from '../../helpers/discover-sessions.js';
import {
  ensureProjectDirs,
  parseProject,
  projectBase,
  projectFromRepo,
} from '../../helpers/project.js';
import { httpError, isDirectory, isPathInside, writeIncludedAttachments } from '../../helpers/safe-path.js';
import { createDispatcher } from '../dispatcher.js';
import { isCmdRunAutoSafe } from '../cmd-run.js';
import { RELAY_KIND, validateRelayOnDisk } from '../neon-relay.js';
import { safeFileName } from './message.model.js';

const DEFAULT_PROJECTS_ROOT = process.env.BRIDGE_PROJECTS_ROOT || path.join(os.homedir(), 'Proyectos');

export async function findSession(deps, id) {
  const stored = await deps.sessions.read();
  const hit = (stored.sessions || []).find((session) => session.id === id);
  if (hit) return hit;
  const discovered = await discoverSessions(deps.config.bridge);
  return discovered.find((session) => session.id === id) || null;
}

export async function resolveProject(deps, message) {
  const explicit = parseProject(message.project);
  if (explicit === null) throw httpError(400, 'project inválido');
  if (explicit) return explicit;
  if (message.from !== 'NEON-ORQ' && message.from !== 'ADUANA') {
    const session = await findSession(deps, message.from);
    const derived = projectFromRepo(session?.repo);
    if (derived) return derived;
  }
  return projectFromRepo(message.spawn?.repo);
}

async function writeInbox(deps, message, project) {
  if (project) await ensureProjectDirs(deps.config.bridge.driveDir, project);
  const inbox = path.join(projectBase(deps.config.bridge.driveDir, project), 'inbox');
  await mkdir(inbox, { recursive: true });
  const file = path.join(inbox, `${safeFileName(message.id)}.json`);
  const pack = {
    id: message.id,
    kind: message.kind || 'message.send',
    project: project || '',
    phase: message.phase,
    dir: message.dir,
    from: message.from,
    to: message.to,
    title: message.title,
    body: message.body,
    note: message.note,
    writeToRepoFirst: message.writeToRepoFirst,
    attachments: message.attachments
      .filter((item) => item.included !== false)
      .map(({ path: filePath, content }) => ({ path: filePath, content })),
    approvedAt: new Date().toISOString(),
  };
  if (message.spawn) pack.spawn = message.spawn;
  if (message.archive) pack.archive = message.archive;
  if (message.cmd) pack.cmd = message.cmd;
  if (message.batchId) pack.batchId = message.batchId;
  if (message.urgent === true) pack.urgent = true;
  await writeFile(file, JSON.stringify(pack, null, 2));
  return file;
}

export function dispatcherFor(deps) {
  return deps.dispatcher || createDispatcher({
    config: deps.config,
    sessions: deps.sessions,
    hub: deps.hub,
    batches: deps.batches,
    isTriggerActive: () => deps.trigger?.active !== false,
  });
}

function deliveryOf(plan, { project, written, inboxFile, autoApproved }) {
  return {
    channel: plan.channel,
    backend: plan.backend || plan.channel || '',
    delivered: plan.delivered,
    reason: plan.reason,
    error: plan.error || '',
    target: plan.target,
    dryRun: plan.dryRun === true,
    paneId: plan.paneId || '',
    command: plan.command || '',
    project: project || '',
    sessionId: plan.sessionId || plan.session?.id || '',
    filesWritten: written.length,
    inboxFile,
    resultFile: plan.resultFile || '',
    resultFileError: plan.resultFileError || '',
    retained: plan.retained === true,
    batchId: plan.batchId || '',
    cmd: plan.cmd || null,
    ...(Array.isArray(plan.archivedIds)
      ? {
          archivedIds: plan.archivedIds,
          skippedIds: plan.skippedIds || [],
          notFoundIds: plan.notFoundIds || [],
          ping: plan.ping || null,
        }
      : {}),
    autoApproved: autoApproved === true,
  };
}

// P3-06 · Estado compacto del último despacho. La aduana lo usa para ofrecer
// REINTENTAR solo cuando el envío falló y para bloquear un segundo reenvío.
export function dispatchOf(plan) {
  return {
    ok: plan.delivered === true || plan.dryRun === true,
    channel: plan.channel || '',
    backend: plan.backend || plan.channel || '',
    delivered: plan.delivered === true,
    paneId: plan.paneId || '',
    revived: plan.revived === true,
    error: plan.error || '',
    reason: plan.reason || '',
    at: new Date().toISOString(),
  };
}

// Núcleo compartido por la aprobación humana y el auto-modo del backend.
export async function approvePendingMessage(deps, current, options = {}) {
  const written = [];
  let inboxFile = null;
  const project = await resolveProject(deps, current);
  if (project) current.project = project;

  if (current.kind === RELAY_KIND) {
    // El inbox destino pudo desaparecer entre el encolado y la aprobación.
    const check = await validateRelayOnDisk({
      driveDir: deps.config.bridge.driveDir,
      project: current.project,
      targetProject: current.targetProject,
    });
    if (!check.ok) throw httpError(400, check.error);
  } else if (current.to === 'NEON-ORQ') {
    inboxFile = await writeInbox(deps, current, project);
    if (current.writeToRepoFirst) {
      const session = await findSession(deps, current.to);
      if (session?.repo && (await isDirectory(session.repo))) {
        written.push(...(await writeIncludedAttachments(session.repo, current.attachments)));
      }
    }
  } else if (current.writeToRepoFirst) {
    const session = await findSession(deps, current.to);
    if (!session?.repo || !(await isDirectory(session.repo))) {
      throw httpError(409, 'No se puede escribir en el repo destino');
    }
    written.push(...(await writeIncludedAttachments(session.repo, current.attachments)));
  }

  const plan = await dispatcherFor(deps).dispatch(current);
  if (current.kind === RELAY_KIND) inboxFile = plan.inboxFile || null;
  let item;
  await deps.queue.update((data) => {
    item = data.messages.find((message) => message.id === current.id);
    if (!item) throw httpError(404, 'Mensaje no encontrado');
    if (item.status !== 'pending') throw httpError(409, `El mensaje está ${item.status}`);
    item.status = 'approved';
    if (project) item.project = project;
    if (options.autoApproved === true) item.autoApproved = true;
    item.updatedAt = new Date().toISOString();
    item.delivery = deliveryOf(plan, {
      project,
      written,
      inboxFile,
      autoApproved: options.autoApproved === true,
    });
    item.dispatch = dispatchOf(plan);
    return data;
  });
  deps.hub?.publish({ type: 'message.updated', data: item });

  if (current.kind !== 'session.spawn' && current.kind !== 'session.archive') {
    await deps.sessions.update((data) => {
      const session = (data.sessions || []).find((entry) => entry.id === current.to);
      if (session) {
        session.state = 'working';
        if (current.batchId) session.batchId = current.batchId;
        session.updatedAt = new Date().toISOString();
      }
      return data;
    });
  }
  await deps.statusPublisher?.recordDispatch?.(item, plan);
  return item;
}

// P3-06 · Re-despacha un mensaje aprobado cuyo último envío falló. Reutiliza
// exactamente el mismo camino que la aprobación (incluido el auto-revivir del
// dispatcher) y solo actualiza `dispatch`, `delivery` y `updatedAt`.
export async function retryApprovedMessage(deps, current) {
  const written = [];
  let inboxFile = null;
  const project = await resolveProject(deps, current);
  if (project) current.project = project;

  if (current.to === 'NEON-ORQ') {
    inboxFile = await writeInbox(deps, current, project);
    // Hacia NEON-ORQ el repo es opcional: el inbox del Drive ya recibió el
    // mensaje y un reintento no debe fallar con 409 por no tener repo local.
    if (current.writeToRepoFirst) {
      const session = await findSession(deps, current.to);
      if (session?.repo && (await isDirectory(session.repo))) {
        written.push(...(await writeIncludedAttachments(session.repo, current.attachments)));
      }
    }
  } else if (current.writeToRepoFirst) {
    const session = await findSession(deps, current.to);
    if (!session?.repo || !(await isDirectory(session.repo))) {
      throw httpError(409, 'No se puede escribir en el repo destino');
    }
    written.push(...(await writeIncludedAttachments(session.repo, current.attachments)));
  }

  const plan = await dispatcherFor(deps).dispatch(current);
  const dispatch = dispatchOf(plan);
  let item;
  await deps.queue.update((data) => {
    item = data.messages.find((message) => message.id === current.id);
    if (!item) throw httpError(404, 'Mensaje no encontrado');
    item.dispatch = dispatch;
    item.delivery = deliveryOf(plan, {
      project,
      written,
      inboxFile,
      autoApproved: item.autoApproved === true,
    });
    item.updatedAt = new Date().toISOString();
    return data;
  });
  deps.hub?.publish({ type: 'message.updated', data: item });

  if (current.kind !== 'session.spawn' && current.kind !== 'session.archive' && dispatch.ok) {
    await deps.sessions.update((data) => {
      const session = (data.sessions || []).find((entry) => entry.id === current.to);
      if (session) {
        session.state = 'working';
        if (current.batchId) session.batchId = current.batchId;
        session.updatedAt = new Date().toISOString();
      }
      return data;
    });
  }
  await deps.statusPublisher?.recordDispatch?.(item, plan);
  return { message: item, dispatch, plan };
}

export function isAutoModeActive(deps) {
  if (deps?.autoMode) return deps.autoMode.active === true;
  return deps?.config?.bridge?.autoMode === true;
}

// P3-09 · neon.relay sigue el modo AUTO por defecto; bridge.autoRelay permite
// desacoplarlo (true o false) sin tocar el auto-modo del resto de paquetes.
export function isRelayAutoModeActive(deps) {
  const flag = deps?.config?.bridge?.autoRelay;
  if (typeof flag === 'boolean') return flag;
  return isAutoModeActive(deps);
}

// El watcher llama aquí: sin navegador abierto, el backend aprueba solo.
export async function autoApproveMessage(deps, message) {
  if (!message || message.status !== 'pending') {
    return { approved: false, skipped: true, reason: 'no-pending' };
  }
  const relay = message.kind === RELAY_KIND;
  const autoActive = relay ? isRelayAutoModeActive(deps) : isAutoModeActive(deps);
  if (!autoActive) {
    return { approved: false, skipped: true, reason: 'auto-mode-off' };
  }
  if (message.kind === 'cmd.run') {
    const root = deps?.config?.bridge?.projectsRoot || DEFAULT_PROJECTS_ROOT;
    const safety = isCmdRunAutoSafe(message.cmd, root);
    if (!safety.ok) return { approved: false, skipped: true, reason: safety.reason };
  }
  if (message.kind === 'session.spawn') {
    const root = deps?.config?.bridge?.projectsRoot || DEFAULT_PROJECTS_ROOT;
    const repo = message.spawn?.repo;
    if (typeof repo !== 'string' || !repo.trim() || !isPathInside(root, repo)) {
      return { approved: false, skipped: true, reason: 'session.spawn.repo fuera de BRIDGE_PROJECTS_ROOT' };
    }
  }
  try {
    const item = await approvePendingMessage(deps, message, { autoApproved: true });
    return { approved: true, message: item };
  } catch (error) {
    return { approved: false, error: error.message };
  }
}
