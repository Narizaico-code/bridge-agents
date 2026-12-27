'use strict';

import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  parseProject,
  projectBase,
  projectFromRepo,
  projectOfSession,
} from '../helpers/project.js';

export const MAX_RECENT_DISPATCHES = 20;
export const STATUS_FILE = 'status.json';

// Estados de telemetría que prueban trabajo real: ceden el bloqueo de arranque.
const TELEMETRY_WORK_STATES = new Set(['reading', 'running_cmd', 'orchestrating', 'working', 'typing']);

function telemetryWorking(live) {
  if (!live) return false;
  if (String(live.currentTool || '').trim()) return true;
  return TELEMETRY_WORK_STATES.has(String(live.state || '').toLowerCase());
}

function iso(value) {
  if (value instanceof Date) return value.toISOString();
  if (value) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return new Date().toISOString();
}

// Construye el snapshot público. Solo campos whitelisted: nunca secretos.
export function buildStatusPayload(input = {}) {
  const project = parseProject(input.project) || '';
  const telemetry = new Map();
  for (const entry of Array.isArray(input.telemetry) ? input.telemetry : []) {
    if (entry && typeof entry.sessionId === 'string' && !entry.sessionId.includes(':sub:')) {
      telemetry.set(entry.sessionId, entry);
    }
  }

  const sessions = (Array.isArray(input.sessions) ? input.sessions : [])
    .filter((session) => session && typeof session.id === 'string' && !session.id.includes(':sub:'))
    // P3-08 · status.json (global y por proyecto) omite las sesiones archivadas.
    .filter((session) => session.archived !== true)
    .map((session) => {
      const live = telemetry.get(session.id);
      // Un bloqueo de arranque manda sobre la telemetría idle/waiting, pero
      // cede si la telemetría prueba trabajo real (currentTool o estado activo).
      const blocked = session.state === 'blocked_startup' && !telemetryWorking(live);
      return {
        id: session.id,
        project: projectOfSession(session),
        tool: session.tool || '',
        model: session.model || '',
        effort: session.effort || '',
        role: session.role || '',
        phase: session.phase || '',
        repo: session.repo || '',
        terminal: session.terminal || '',
        state: blocked ? 'blocked_startup' : live?.state || session.state || 'idle',
        activityText: blocked
          ? session.activity || 'Bloqueado en arranque'
          : live?.activityText || session.activity || '',
        enabled: session.enabled === true,
        ephemeral: session.ephemeral === true,
      };
    })
    .filter((session) => !project || session.project === project);

  const recentDispatches = (Array.isArray(input.recentDispatches) ? input.recentDispatches : [])
    .filter((item) => !project || item.project === project)
    .slice(0, MAX_RECENT_DISPATCHES)
    .map(({ project: _project, ...item }) => ({
      id: item.id || '',
      kind: item.kind || 'message.send',
      to: item.to || '',
      ok: item.ok === true,
      dryRun: item.dryRun === true,
      backend: item.backend || 'none',
      paneId: item.paneId || '',
      error: item.error || null,
      at: item.at || iso(),
    }));

  return {
    updatedAt: iso(input.updatedAt),
    dryRun: input.dryRun === true,
    triggerActive: input.triggerActive !== false,
    autoMode: input.autoMode === true,
    terminalBackend: input.terminalBackend || 'wezterm',
    sessions,
    recentDispatches,
  };
}

export function createStatusPublisher(options = {}) {
  const config = options.config || {};
  const bridge = config.bridge || {};
  const driveDir = bridge.driveDir || '';
  const sessions = options.sessions;
  const telemetry = options.telemetry;
  const hub = options.hub;
  const logger = options.logger || console;
  const isTriggerActive = typeof options.isTriggerActive === 'function'
    ? options.isTriggerActive
    : () => options.triggerActive !== false;
  const isAutoModeActive = typeof options.isAutoModeActive === 'function'
    ? options.isAutoModeActive
    : () => options.autoMode === true;
  const intervalMs = Number(options.intervalMs ?? bridge.statusPollMs ?? 2000);

  let recentDispatches = [];
  let terminalBackend = options.terminalBackend || bridge.terminalBackend || 'wezterm';
  let chain = Promise.resolve();
  let timer = null;
  let scheduled = null;
  let unsubscribe = null;
  let stopped = true;
  const lastWritten = new Map();

  async function readSessions() {
    if (!sessions?.read) return [];
    try {
      const data = await sessions.read();
      return Array.isArray(data?.sessions) ? data.sessions : [];
    } catch (error) {
      logger.error?.(`Estado | sesiones: ${error.message}`);
      return [];
    }
  }

  function activeSessions() {
    try {
      return typeof telemetry?.snapshot === 'function' ? telemetry.snapshot() : [];
    } catch {
      return [];
    }
  }

  async function persist(project, sessionList, updatedAt) {
    if (!driveDir) return;
    const payload = buildStatusPayload({
      sessions: sessionList,
      telemetry: activeSessions(),
      dryRun: bridge.dryRun !== false,
      triggerActive: isTriggerActive(),
      autoMode: isAutoModeActive(),
      terminalBackend,
      recentDispatches,
      project,
      updatedAt,
    });
    const file = path.join(projectBase(driveDir, project), STATUS_FILE);
    const { updatedAt: _updatedAt, ...rest } = payload;
    const signature = JSON.stringify(rest);
    if (lastWritten.get(file) === signature) return;
    const text = JSON.stringify(payload);
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, text);
    await rename(tmp, file);
    lastWritten.set(file, signature);
  }

  async function run() {
    if (!driveDir) return;
    const sessionList = await readSessions();
    const updatedAt = new Date();
    await persist('', sessionList, updatedAt);

    const projects = new Set();
    for (const session of sessionList) {
      const project = projectOfSession(session);
      if (project) projects.add(project);
    }
    for (const item of recentDispatches) {
      if (item.project) projects.add(item.project);
    }
    for (const project of projects) {
      await persist(project, sessionList, updatedAt);
    }
  }

  function publish() {
    const task = chain.then(run).catch((error) => {
      logger.error?.(`Estado | ${error.message}`);
    });
    chain = task;
    return task;
  }

  function schedule() {
    if (stopped || scheduled) return;
    scheduled = setTimeout(() => {
      scheduled = null;
      publish();
    }, 60);
    if (typeof scheduled.unref === 'function') scheduled.unref();
  }

  function recordDispatch(message, plan = {}) {
    const backend = plan.backend || plan.channel || 'none';
    if (backend && !['gmail', 'smtp', 'neon-relay', 'archive'].includes(backend)) {
      terminalBackend = backend;
    }
    const ok = plan.delivered === true || plan.dryRun === true;
    const project = parseProject(message?.project)
      || projectFromRepo(message?.spawn?.repo)
      || '';
    recentDispatches = [
      {
        id: message?.id || '',
        kind: message?.kind || 'message.send',
        to: message?.to || '',
        ok,
        dryRun: plan.dryRun === true,
        backend,
        paneId: plan.paneId || '',
        error: plan.error || (ok ? null : plan.reason || null),
        at: new Date().toISOString(),
        project,
      },
      ...recentDispatches,
    ].slice(0, MAX_RECENT_DISPATCHES);
    return publish();
  }

  return {
    recordDispatch,
    publish,
    start() {
      if (!stopped) return publish();
      stopped = false;
      unsubscribe = hub?.subscribe?.(() => schedule()) || null;
      if (intervalMs > 0) {
        timer = setInterval(publish, intervalMs);
        if (typeof timer.unref === 'function') timer.unref();
      }
      return publish();
    },
    stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      if (scheduled) clearTimeout(scheduled);
      timer = null;
      scheduled = null;
      unsubscribe?.();
      unsubscribe = null;
    },
    snapshot() {
      return buildStatusPayload({
        sessions: [],
        telemetry: [],
        dryRun: bridge.dryRun !== false,
        triggerActive: isTriggerActive(),
        autoMode: isAutoModeActive(),
        terminalBackend,
        recentDispatches,
      });
    },
  };
}
