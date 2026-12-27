'use strict';

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { buildStatusPayload } from '../src/status-publisher.js';
import { createStartupGate } from '../src/startup-gate.js';
import { classifyPaneOutput, createStartupVerifier } from '../src/startup-verifier.js';
import { sendText } from '../src/wezterm.js';

const TS = 1796792383443;
const BASE_SCREEN = '╭──────────╮\n│ hola TUI │\n╰──────────╯\n\n  ? for shortcuts';
const TRUST_SCREEN = 'Do you trust the files in this folder?\n> 1. Yes, proceed';
const WORKING_SCREEN = '✻ Thinking… (esc to interrupt)\n⏺ Read(src/a.js)';

function manualTimers() {
  let time = 0;
  let seq = 0;
  const queue = new Map();
  return {
    setTimeout(fn, ms) {
      const id = ++seq;
      queue.set(id, { fn, at: time + Math.max(0, Number(ms) || 0) });
      return { id, unref() {} };
    },
    clearTimeout(timer) {
      if (!timer) return;
      queue.delete(typeof timer === 'object' ? timer.id : timer);
    },
    async advance(ms) {
      const target = time + ms;
      for (;;) {
        const due = [...queue.entries()]
          .filter(([, item]) => item.at <= target)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        queue.delete(due[0]);
        time = due[1].at;
        due[1].fn();
        await Promise.resolve();
      }
      time = target;
    },
    get pending() {
      return queue.size;
    },
  };
}

function memorySessions(initial = []) {
  const data = { sessions: initial };
  return {
    data,
    read: async () => ({ sessions: data.sessions }),
    update: async (mutator) => {
      const next = await mutator(data);
      data.sessions = next.sessions || data.sessions;
      return next;
    },
  };
}

test('B1: un start() concurrente durante getPaneText no borra la entrada nueva', async () => {
  const timers = manualTimers();
  let resolveOld;
  const oldRead = new Promise((resolve) => {
    resolveOld = resolve;
  });
  const reads = [];
  const states = [];
  const alerts = [];
  const verifier = createStartupVerifier({
    timers,
    now: () => TS,
    checksMs: [1000],
    wezterm: {
      getPaneText: (paneId) => {
        reads.push(paneId);
        return paneId === '1' ? oldRead : Promise.resolve({ ok: true, text: WORKING_SCREEN, error: '' });
      },
      sendText: async () => ({ code: 0 }),
    },
    onStateChange: (info) => states.push(info),
    onBlockedTimeout: (info) => alerts.push(info),
  });

  verifier.start({ sessionId: 'S-1', paneId: '1', project: 'alfa' });
  await timers.advance(1000);
  assert.deepEqual(reads, ['1']);

  // El chequeo viejo sigue esperando: llega un reemplazo para la misma sesión.
  verifier.start({ sessionId: 'S-1', paneId: '2', project: 'alfa' });
  resolveOld({ ok: true, text: TRUST_SCREEN, error: '' });
  await verifier.whenIdle();

  assert.deepEqual(verifier.activeSessions(), ['S-1']);
  assert.equal(timers.pending, 1);
  assert.deepEqual(states, []);
  assert.deepEqual(alerts, []);
});

test('B1: no borra el reemplazo si la carrera ocurre dentro de onStateChange', async () => {
  const timers = manualTimers();
  let releaseState;
  const stateGate = new Promise((resolve) => {
    releaseState = resolve;
  });
  const verifier = createStartupVerifier({
    timers,
    now: () => TS,
    checksMs: [1000],
    wezterm: {
      getPaneText: async () => ({ ok: true, text: WORKING_SCREEN, error: '' }),
      sendText: async () => ({ code: 0 }),
    },
    onStateChange: () => stateGate,
  });

  verifier.start({ sessionId: 'S-2', paneId: '10' });
  await timers.advance(1000);
  verifier.start({ sessionId: 'S-2', paneId: '11' });
  releaseState();
  await verifier.whenIdle();

  assert.deepEqual(verifier.activeSessions(), ['S-2']);
  assert.equal(timers.pending, 1);
});

test('B1: stop() en vuelo no emite RET-startup ni borra la entrada nueva', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-p3-05-fix-'));
  const drive = path.join(root, 'drive');
  const timers = manualTimers();
  let resolveOld;
  const oldRead = new Promise((resolve) => {
    resolveOld = resolve;
  });
  let pings = 0;
  try {
    const gate = createStartupGate({
      timers,
      now: () => TS,
      checksMs: [1000],
      sessions: memorySessions([{ id: 'S-3', state: 'waiting' }]),
      driveDir: drive,
      sendPing: async () => {
        pings += 1;
        return { delivered: true };
      },
      wezterm: {
        getPaneText: (paneId) => (paneId === '1'
          ? oldRead
          : Promise.resolve({ ok: true, text: WORKING_SCREEN, error: '' })),
        sendText: async () => ({ code: 0 }),
      },
    });

    gate.start({ sessionId: 'S-3', paneId: '1', project: 'fix' });
    await timers.advance(1000);
    gate.stop();
    gate.start({ sessionId: 'S-3', paneId: '2', project: 'fix' });
    resolveOld({ ok: true, text: TRUST_SCREEN, error: '' });
    await gate.whenIdle();

    assert.deepEqual(gate.activeSessions(), ['S-3']);
    assert.equal(pings, 0);
    assert.equal(existsSync(path.join(drive, 'fix', 'inbox')), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('B2: un nuevo arranque working limpia blocked_startup y startupBlock', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-p3-05-b2-'));
  const drive = path.join(root, 'drive');
  const timers = manualTimers();
  const store = memorySessions([{ id: 'S-4', state: 'waiting' }]);
  try {
    const gate = createStartupGate({
      timers,
      now: () => TS,
      checksMs: [1000],
      sessions: store,
      driveDir: drive,
      sendPing: async () => ({ delivered: true }),
      wezterm: {
        getPaneText: async (paneId) => ({
          ok: true,
          text: paneId === '1' ? TRUST_SCREEN : WORKING_SCREEN,
          error: '',
        }),
        sendText: async () => ({ code: 0 }),
      },
    });

    gate.start({ sessionId: 'S-4', paneId: '1', project: 'fix' });
    await timers.advance(1000);
    await gate.whenIdle();
    assert.equal(store.data.sessions[0].state, 'blocked_startup');
    assert.ok(store.data.sessions[0].startupBlock);

    gate.start({ sessionId: 'S-4', paneId: '2', project: 'fix' });
    await timers.advance(1000);
    await gate.whenIdle();

    const session = store.data.sessions[0];
    assert.equal(session.state, 'working');
    assert.equal(Object.hasOwn(session, 'startupBlock'), false);
    assert.match(session.activity, /Arranque confirmado/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('B2: status.json cede ante trabajo real y mantiene el bloqueo frente a idle', () => {
  const blockedSession = { id: 'S-1', state: 'blocked_startup', activity: 'Bloqueado en arranque' };

  const reading = buildStatusPayload({
    sessions: [blockedSession],
    telemetry: [{ sessionId: 'S-1', state: 'reading', currentTool: 'Read', activityText: 'Leyendo src/a.js' }],
  });
  assert.equal(reading.sessions[0].state, 'reading');
  assert.equal(reading.sessions[0].activityText, 'Leyendo src/a.js');

  const withTool = buildStatusPayload({
    sessions: [blockedSession],
    telemetry: [{ sessionId: 'S-1', state: 'idle', currentTool: 'Bash', activityText: 'Corriendo tests' }],
  });
  assert.equal(withTool.sessions[0].state, 'idle');
  assert.equal(withTool.sessions[0].activityText, 'Corriendo tests');

  const idle = buildStatusPayload({
    sessions: [blockedSession],
    telemetry: [{ sessionId: 'S-1', state: 'idle', currentTool: '', activityText: 'Sin actividad' }],
  });
  assert.equal(idle.sessions[0].state, 'blocked_startup');
  assert.equal(idle.sessions[0].activityText, 'Bloqueado en arranque');

  const waiting = buildStatusPayload({ sessions: [blockedSession], telemetry: [] });
  assert.equal(waiting.sessions[0].state, 'blocked_startup');
});

test('O1: el eco del prompt no dispara trust_prompt y la salida working manda', () => {
  const prompt = 'revisa Do you trust the files in this folder? y responde Yes, proceed';

  const echo = classifyPaneOutput(BASE_SCREEN, `${BASE_SCREEN}\n> ${prompt}`, { promptSnippet: prompt });
  assert.notEqual(echo.blockType, 'trust_prompt');
  assert.equal(echo.blockType, 'pending_enter');

  const working = classifyPaneOutput(
    BASE_SCREEN,
    `${BASE_SCREEN}\n> ${prompt}\n${WORKING_SCREEN}`,
    { promptSnippet: prompt },
  );
  assert.equal(working.status, 'working');
  assert.equal(working.blockType, null);

  // Un aviso de confianza viejo en el scrollback no tapa la salida nueva.
  const stale = classifyPaneOutput(TRUST_SCREEN, `${TRUST_SCREEN}\n⏺ Edit(src/b.js)`);
  assert.equal(stale.status, 'working');
  assert.equal(stale.blockType, null);
});

test('O2: el reintento de Enter manda un único send-text con \\r', async () => {
  const calls = [];
  const runWez = async (args, options) => {
    calls.push({ args: [...args], input: options.input });
    return { code: 0 };
  };

  const result = await sendText('6', '\r', {
    startupRetry: true,
    runWez,
    sleep: async () => {
      throw new Error('el reintento no debe dormir entre dos envíos');
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input, '\r');
  assert.deepEqual(calls[0].args, ['cli', 'send-text', '--pane-id', '6', '--no-paste']);
  assert.equal(result.calls.length, 1);
  assert.equal(result.enterInput, '\r');

  calls.length = 0;
  await sendText('7', 'hola', { enterDelayMs: 0, runWez, sleep: async () => {} });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].input, 'hola');
  assert.equal(calls[1].input, '\r');
});
