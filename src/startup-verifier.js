'use strict';

import { classifyPaneOutput, stripAnsi } from './startup-classifier.js';
import { getPaneText as defaultGetPaneText, sendText as defaultSendText } from './wezterm.js';

export { classifyPaneOutput, stripAnsi };

// P3-05 · Confirmación real de arranque: tras `session.spawn` o `message.send`
// se mira el pane de WezTerm para detectar prompts interactivos (confianza de
// carpeta, permisos, Enter pendiente) o errores de CLI, en vez de asumir idle.
export const STARTUP_STATE = 'blocked_startup';
export const DEFAULT_STARTUP_CHECKS = [10000, 25000, 40000];
export const DEFAULT_ALERT_ON_BLOCK = true;
const VERIFY_BACKENDS = new Set(['wezterm', 'wezterm-start']);
const TAIL_LINES = 15;

export function parseChecksMs(value) {
  const raw = Array.isArray(value) ? value : String(value ?? '').split(',');
  const numbers = raw
    .map((item) => Number(String(item).trim()))
    .filter((item) => Number.isFinite(item) && item > 0);
  const unique = [...new Set(numbers)].sort((a, b) => a - b);
  return unique.length ? unique : [...DEFAULT_STARTUP_CHECKS];
}

function cleanTail(text) {
  return stripAnsi(text)
    .split('\n')
    .map((line) => line.replace(/\s+$/, ''))
    .filter((line) => line.trim())
    .slice(-TAIL_LINES);
}

function delayOf(entry) {
  const index = entry.index;
  const previous = index === 0 ? 0 : entry.checks[index - 1];
  return Math.max(1, entry.checks[index] - previous);
}

export function createStartupVerifier(options = {}) {
  const wezterm = {
    getPaneText: options.wezterm?.getPaneText || defaultGetPaneText,
    sendText: options.wezterm?.sendText || defaultSendText,
  };
  const onStateChange = typeof options.onStateChange === 'function' ? options.onStateChange : () => {};
  const onBlockedTimeout = typeof options.onBlockedTimeout === 'function' ? options.onBlockedTimeout : () => {};
  const isSessionWorking = typeof options.isSessionWorking === 'function' ? options.isSessionWorking : null;
  const checksMs = parseChecksMs(options.checksMs ?? process.env.BRIDGE_STARTUP_CHECKS_MS);
  const alertOnBlock = options.alertOnBlock != null
    ? options.alertOnBlock === true
    : String(process.env.BRIDGE_STARTUP_ALERT_ON_BLOCK ?? 'true') !== 'false';
  const timers = options.timers || { setTimeout, clearTimeout };
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const logger = options.logger || console;
  const entries = new Map();
  const tasks = new Set();
  let stopped = false;

  // Una entrada deja de ser vigente si el verificador se detuvo, si fue
  // cancelada o si otra entrada ocupó su sessionId. Todo `await` se revalida.
  function isStale(entry) {
    return stopped || entry.cancelled === true || entries.get(entry.sessionId) !== entry;
  }

  // Nunca borrar la entrada de un reemplazo: solo la propia.
  function release(entry) {
    if (entries.get(entry.sessionId) === entry) entries.delete(entry.sessionId);
  }

  function cancel(sessionId) {
    const entry = entries.get(String(sessionId || ''));
    if (!entry) return false;
    entry.cancelled = true;
    if (entry.timer != null) timers.clearTimeout(entry.timer);
    entry.timer = null;
    release(entry);
    return true;
  }

  function track(promise) {
    tasks.add(promise);
    const drop = () => tasks.delete(promise);
    promise.then(drop, drop);
    return promise;
  }

  async function whenIdle() {
    while (tasks.size) await Promise.allSettled([...tasks]);
  }

  async function readPane(entry) {
    try {
      return await wezterm.getPaneText(entry.paneId, { startLine: entry.startLine });
    } catch (error) {
      return { ok: false, text: '', error: error?.message || String(error) };
    }
  }

  function schedule(entry) {
    if (isStale(entry) || entry.index >= entry.checks.length) return;
    if (entry.timer != null) timers.clearTimeout(entry.timer);
    entry.timer = timers.setTimeout(() => {
      entry.timer = null;
      if (isStale(entry)) return;
      track(runCheck(entry, entry.index));
    }, delayOf(entry));
    if (entry.timer && typeof entry.timer.unref === 'function') entry.timer.unref();
  }

  async function notifyBlocked(entry, classification) {
    const activityText = `Bloqueado en arranque: ${classification.reason} (pane ${entry.paneId})`;
    const signature = `${classification.blockType}|${classification.reason}`;
    entry.blockedNotified = true;
    if (entry.lastBlockSignature === signature) return;
    entry.lastBlockSignature = signature;
    try {
      await onStateChange({
        sessionId: entry.sessionId,
        state: STARTUP_STATE,
        activityText,
        blockType: classification.blockType,
        reason: classification.reason,
        paneId: entry.paneId,
        project: entry.project,
        tool: entry.tool,
      });
    } catch (error) {
      logger.error?.(`Arranque | estado bloqueado: ${error.message}`);
    }
  }

  // Cualquier confirmación real de trabajo limpia el bloqueo, incluso si lo
  // marcó una entrada anterior que ya hizo timeout en sessions.json.
  async function confirmWorking(entry) {
    try {
      await onStateChange({
        sessionId: entry.sessionId,
        state: 'working',
        activityText: `Arranque confirmado (pane ${entry.paneId})`,
        blockType: '',
        reason: '',
        paneId: entry.paneId,
        project: entry.project,
        tool: entry.tool,
      });
    } catch (error) {
      logger.error?.(`Arranque | estado confirmado: ${error.message}`);
    }
  }

  async function alertTimeout(entry, classification, text) {
    if (!alertOnBlock) return;
    const status = classification.status || 'starting';
    const reason = classification.status === 'blocked_startup'
      ? classification.reason
      : `Arranque sin confirmar: ${classification.reason}`;
    try {
      await onBlockedTimeout({
        sessionId: entry.sessionId,
        paneId: entry.paneId,
        project: entry.project,
        tool: entry.tool,
        status,
        blockType: classification.blockType || '',
        reason,
        checks: [...entry.checks],
        tail: cleanTail(text),
        ts: now(),
      });
    } catch (error) {
      logger.error?.(`Arranque | alerta final: ${error.message}`);
    }
  }

  async function runCheck(entry, index) {
    if (isStale(entry)) return;

    if (isSessionWorking) {
      let busy = false;
      try {
        busy = await isSessionWorking(entry.sessionId);
      } catch {
        // la sonda de telemetría es best-effort
      }
      if (isStale(entry)) return;
      if (busy) {
        await confirmWorking(entry);
        if (isStale(entry)) return;
        release(entry);
        return;
      }
    }

    const read = await readPane(entry);
    if (isStale(entry)) return;
    const text = read.ok ? read.text : '';
    let classification = classifyPaneOutput(entry.baselineText, text, {
      tool: entry.tool,
      promptSnippet: entry.promptSnippet,
      paneError: !read.ok,
      errorText: read.error,
    });

    entry.index = index + 1;
    const last = index >= entry.checks.length - 1;

    if (classification.status === 'working') {
      await confirmWorking(entry);
      if (isStale(entry)) return;
      release(entry);
      return;
    }

    if (classification.blockType === 'pending_enter') {
      const unchanged = entry.lastText != null && entry.lastText === text;
      if (index === 0 && !entry.enterRetryUsed && !last) {
        entry.enterRetryUsed = true;
        entry.lastText = text;
        try {
          await wezterm.sendText(entry.paneId, '\r', { dryRun: false, startupRetry: true });
        } catch (error) {
          logger.warn?.(`Arranque | reintento de Enter: ${error.message}`);
        }
        if (isStale(entry)) return;
        schedule(entry);
        return;
      }
      if (index > 0 && !unchanged) {
        classification = { status: 'starting', blockType: null, reason: 'Salida cambiando tras el envío' };
      }
    }
    entry.lastText = text;

    if (classification.status === 'blocked_startup') {
      await notifyBlocked(entry, classification);
      if (isStale(entry)) return;
    }

    if (last) {
      await alertTimeout(entry, classification, text);
      if (isStale(entry)) return;
      release(entry);
      return;
    }
    schedule(entry);
  }

  function start(request = {}) {
    const sessionId = String(request.sessionId || '').trim();
    const paneId = String(request.paneId || '').trim();
    if (!sessionId || !paneId || request.dryRun === true) return false;
    if (request.backend && !VERIFY_BACKENDS.has(String(request.backend))) return false;
    stopped = false;
    cancel(sessionId);
    const entry = {
      sessionId,
      paneId,
      backend: String(request.backend || 'wezterm'),
      tool: String(request.tool || ''),
      project: String(request.project || ''),
      baselineText: String(request.baselineText || ''),
      promptSnippet: String(request.promptSnippet || '').slice(0, 4000),
      startLine: Number(request.startLine) || -80,
      checks: [...checksMs],
      index: 0,
      enterRetryUsed: false,
      lastText: null,
      lastBlockSignature: '',
      blockedNotified: false,
      cancelled: false,
      startedAt: now(),
      timer: null,
    };
    entries.set(sessionId, entry);
    schedule(entry);
    return true;
  }

  async function captureBaseline(paneId) {
    if (!paneId) return '';
    const read = await readPane({ paneId, startLine: -80 });
    return read.ok ? read.text : '';
  }

  return {
    start,
    cancel,
    markWorking: cancel,
    stop() {
      stopped = true;
      for (const entry of entries.values()) {
        entry.cancelled = true;
        if (entry.timer != null) timers.clearTimeout(entry.timer);
        entry.timer = null;
      }
      entries.clear();
    },
    whenIdle,
    captureBaseline,
    activeSessions: () => [...entries.keys()],
    checksMs: [...checksMs],
    alertOnBlock,
  };
}
