'use strict';

import path from 'node:path';
import { readdir, stat } from 'node:fs/promises';
import {
  DEFAULTS,
  clip,
  describeActivity,
  isAgentTool,
  isClaudeSession,
  isNeon,
  makeFileState,
  pendingCounts,
  readDelta,
  recentApprovals,
  sticky,
  subagentText,
} from './telemetry-core.js';

export { TELEMETRY_STATES, classifyTool, describeActivity, isAgentTool } from './telemetry-core.js';

function toMs(value, fallback) {
  if (value == null || value === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export function createTelemetry(options = {}) {
  const config = options.config || {};
  const bridge = config.bridge || {};
  const idleMs = toMs(options.idleMs ?? bridge.telemetryIdleMs, DEFAULTS.idleMs);
  const settings = {
    pollMs: toMs(options.pollMs ?? bridge.telemetryPollMs, DEFAULTS.pollMs),
    idleMs,
    recentMs: Number(options.recentMs ?? bridge.telemetryRecentMs ?? DEFAULTS.recentMs),
    indexMs: Number(options.indexMs ?? bridge.telemetryIndexMs ?? DEFAULTS.indexMs),
    approvalMs: Number(options.approvalMs ?? bridge.telemetryApprovalMs ?? DEFAULTS.approvalMs),
    tailBytes: Number(options.tailBytes ?? bridge.telemetryTailBytes ?? DEFAULTS.tailBytes),
    maxReadBytes: Number(options.maxReadBytes ?? DEFAULTS.maxReadBytes),
    subagentIdleMs: toMs(
      options.subagentIdleMs
        ?? process.env.BRIDGE_TELEMETRY_SUBAGENT_IDLE_MS
        ?? bridge.telemetrySubagentIdleMs,
      idleMs,
    ),
  };
  const claudeRoot = bridge.claudeProjectsDir || '';
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const hub = options.hub;
  const sessions = options.sessions;
  const queue = options.queue;
  const logger = options.logger || console;

  const fileStates = new Map();
  const cache = new Map();
  let index = new Map();
  let indexAt = 0;
  let indexSig = null;
  let lastSignature = null;
  let snapshot = [];
  let timer = null;
  let running = false;
  let stopped = true;
  let inFlight = false;
  let activeRefresh = null;
  let generation = 0;

  async function readStore(store, fallback) {
    if (!store?.read) return { ok: true, data: fallback };
    try {
      const data = await store.read();
      return { ok: true, data: data && typeof data === 'object' ? data : fallback };
    } catch {
      return { ok: false, data: null };
    }
  }

  function indexKey(enabledSessions) {
    return enabledSessions.filter(isClaudeSession).map((session) => session.id).sort().join('|');
  }

  async function buildIndex(enabledSessions, nowMs, cancelled) {
    const wanted = new Set(enabledSessions.filter(isClaudeSession).map((session) => session.id));
    const next = new Map();
    if (!claudeRoot || !wanted.size) {
      index = next;
      indexAt = nowMs;
      return index;
    }

    let projects;
    try {
      projects = await readdir(claudeRoot, { withFileTypes: true });
    } catch {
      index = next;
      indexAt = nowMs;
      return index;
    }

    const cutoff = nowMs - settings.recentMs;
    for (const project of projects) {
      if (cancelled()) return index;
      if (!project.isDirectory()) continue;
      const dir = path.join(claudeRoot, project.name);
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (cancelled()) return index;
        if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
        const id = `claude:${entry.name.slice(0, -'.jsonl'.length)}`;
        // Nunca se abre ni se hace stat de una sesión inhabilitada.
        if (!wanted.has(id)) continue;
        const file = path.join(dir, entry.name);
        let info;
        try {
          info = await stat(file);
        } catch {
          continue;
        }
        if (!info.isFile() || info.mtimeMs < cutoff) continue;
        const prev = next.get(id);
        if (!prev || info.mtimeMs > prev.mtimeMs) next.set(id, { file, mtimeMs: info.mtimeMs });
      }
    }

    index = next;
    indexAt = nowMs;
    return index;
  }

  function fallbackState(session, nowMs) {
    const stored = String(session.state || 'idle');
    const activity = clip(session.activity || 'Trabajando');
    if (stored === 'orchestrating') {
      return { state: 'orchestrating', currentTool: '', activityText: activity || 'Orquestando sesiones' };
    }
    const seen = sticky(session);
    const recent = seen && nowMs - seen <= settings.idleMs;
    if (stored === 'working' && recent) {
      return { state: 'typing', currentTool: '', activityText: activity };
    }
    // OpenCode/Grok/Gemini no exponen tool_use en el .jsonl de Claude:
    // su seenAt reciente (transcript/DB) es la señal de vida disponible.
    if (recent && ['opencode', 'grok', 'gemini'].includes(String(session.source || ''))) {
      return { state: 'typing', currentTool: '', activityText: activity };
    }
    return null;
  }

  function buildSessionEntry(session, pending, approvals, nowMs) {
    const id = session.id;
    if (isNeon(session)) {
      return {
        sessionId: id,
        state: 'orchestrating',
        currentTool: '',
        activityText: clip(session.activity || 'Orquestando la aduana'),
        parentSessionId: null,
      };
    }

    const waiting = pending.get(id) || 0;
    if (waiting > 0) {
      return {
        sessionId: id,
        state: 'waiting_aduana',
        currentTool: '',
        activityText: `${waiting} mensaje${waiting === 1 ? '' : 's'} en aduana`,
        parentSessionId: null,
      };
    }

    const state = fileStates.get(id);
    if (state?.lastTool) {
      const subs = [...state.subagents.values()];
      let activeAt = state.lastActivityAt;
      for (const sub of subs) activeAt = Math.max(activeAt, sub.startedAt);
      // Un Agent/Task sin tool_result ya caducó: el padre no queda en typing.
      if (subs.length > 0 || (!isAgentTool(state.lastTool) && nowMs - activeAt <= settings.idleMs)) {
        return {
          sessionId: id,
          state: state.lastState || 'typing',
          currentTool: state.lastTool,
          activityText: describeActivity(state.lastState, state.lastTool, state.lastInput),
          parentSessionId: null,
        };
      }
    }

    const approval = approvals.get(id);
    if (approval && nowMs - approval.at <= settings.approvalMs) {
      return {
        sessionId: id,
        state: 'typing',
        currentTool: '',
        activityText: `Recibió aprobación: ${approval.title}`,
        parentSessionId: null,
      };
    }

    const fallback = fallbackState(session, nowMs);
    if (fallback) return { sessionId: id, parentSessionId: null, ...fallback };

    return {
      sessionId: id,
      state: 'idle',
      currentTool: '',
      activityText: 'Sin actividad',
      parentSessionId: null,
    };
  }

  function buildSubagentEntry(parentId, sub) {
    return {
      sessionId: `${parentId}:sub:${sub.key}`,
      state: 'typing',
      currentTool: sub.tool || 'Agent',
      activityText: subagentText(sub),
      parentSessionId: parentId,
    };
  }

  function pruneSubagents(nowMs) {
    for (const state of fileStates.values()) {
      for (const [key, sub] of state.subagents) {
        if (nowMs - sub.startedAt > settings.subagentIdleMs) state.subagents.delete(key);
      }
    }
  }

  async function compute(nowMs, cancelled = () => false) {
    const sessionsRead = await readStore(sessions, { sessions: [] });
    if (cancelled()) return snapshot;
    if (!sessionsRead.ok) return snapshot;
    const queueRead = await readStore(queue, { messages: [] });
    if (cancelled()) return snapshot;
    // Si el store falla un instante, se conserva la última instantánea válida.
    if (!queueRead.ok) return snapshot;

    const allSessions = Array.isArray(sessionsRead.data.sessions) ? sessionsRead.data.sessions : [];
    const messages = Array.isArray(queueRead.data.messages) ? queueRead.data.messages : [];
    const enabled = allSessions.filter((session) => session && session.enabled === true && typeof session.id === 'string');

    const nextIndexKey = indexKey(enabled);
    if (!indexAt || nowMs - indexAt >= settings.indexMs || nextIndexKey !== indexSig) {
      await buildIndex(enabled, nowMs, cancelled);
      if (cancelled()) return snapshot;
      indexSig = nextIndexKey;
    }

    const enabledIds = new Set(enabled.map((session) => session.id));
    for (const id of fileStates.keys()) {
      if (!enabledIds.has(id)) fileStates.delete(id);
    }

    const reads = [];
    for (const session of enabled) {
      if (!isClaudeSession(session)) continue;
      const found = index.get(session.id);
      if (!found) {
        fileStates.delete(session.id);
        continue;
      }
      let state = fileStates.get(session.id);
      if (!state || state.path !== found.file) {
        state = makeFileState(found.file);
        fileStates.set(session.id, state);
      }
      reads.push(readDelta(state, settings).catch(() => {}));
    }
    await Promise.all(reads);
    if (cancelled()) return snapshot;

    pruneSubagents(nowMs);

    const pending = pendingCounts(messages);
    const approvals = recentApprovals(messages);
    const nextCache = new Map();
    const entries = [];

    for (const session of enabled) {
      const raw = buildSessionEntry(session, pending, approvals, nowMs);
      const signature = `${raw.state}|${raw.currentTool}|${raw.activityText}|${raw.parentSessionId ?? ''}`;
      const prev = cache.get(raw.sessionId);
      const updatedAt = prev && prev.signature === signature
        ? prev.updatedAt
        : new Date(nowMs).toISOString();
      nextCache.set(raw.sessionId, { signature, updatedAt });
      entries.push({ ...raw, updatedAt });

      const state = fileStates.get(session.id);
      if (state?.subagents.size) {
        for (const sub of state.subagents.values()) {
          const child = buildSubagentEntry(session.id, sub);
          const childSignature = `${child.state}|${child.currentTool}|${child.activityText}|${child.parentSessionId ?? ''}`;
          const childPrev = cache.get(child.sessionId);
          const childUpdatedAt = childPrev && childPrev.signature === childSignature
            ? childPrev.updatedAt
            : new Date(nowMs).toISOString();
          nextCache.set(child.sessionId, { signature: childSignature, updatedAt: childUpdatedAt });
          entries.push({ ...child, updatedAt: childUpdatedAt });
        }
      }
    }

    if (cancelled()) return snapshot;

    cache.clear();
    for (const [id, value] of nextCache) cache.set(id, value);
    snapshot = entries;

    const signature = JSON.stringify(entries.map((entry) => [
      entry.sessionId,
      entry.state,
      entry.currentTool,
      entry.activityText,
      entry.parentSessionId,
    ]));
    if (signature !== lastSignature) {
      lastSignature = signature;
      hub?.publish({ type: 'telemetry:update', data: { sessions: entries } });
    }
    return entries;
  }

  function runCompute(cancelled) {
    if (activeRefresh) return activeRefresh;
    const run = compute(Number(now()), cancelled);
    const tracked = run.finally(() => {
      if (activeRefresh === tracked) activeRefresh = null;
    });
    activeRefresh = tracked;
    return tracked;
  }

  function refresh() {
    return runCompute(() => false);
  }

  function clearTimer() {
    if (timer) clearTimeout(timer);
    timer = null;
  }

  function schedule(delay) {
    if (!running || stopped) return;
    clearTimer();
    timer = setTimeout(runCycle, Math.max(1, delay));
    if (typeof timer.unref === 'function') timer.unref();
  }

  async function runCycle() {
    timer = null;
    if (!running || stopped || inFlight) return;
    inFlight = true;
    const token = generation;
    try {
      await runCompute(() => token !== generation || stopped);
    } catch (err) {
      logger.error?.(`Telemetría | ${err.message}`);
    } finally {
      inFlight = false;
      if (running && !stopped) schedule(settings.pollMs);
    }
  }

  return {
    start() {
      if (running) return;
      running = true;
      stopped = false;
      clearTimer();
      schedule(0);
    },
    stop() {
      running = false;
      stopped = true;
      generation += 1;
      clearTimer();
    },
    refresh,
    snapshot() {
      return snapshot;
    },
    get settings() {
      return { ...settings };
    },
  };
}
