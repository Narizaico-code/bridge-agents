'use strict';

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createDispatcher } from '../src/dispatcher.js';
import { buildStatusPayload } from '../src/status-publisher.js';
import { createStartupGate } from '../src/startup-gate.js';
import {
  classifyPaneOutput,
  createStartupVerifier,
  parseChecksMs,
  stripAnsi,
} from '../src/startup-verifier.js';
import { getPaneText } from '../src/wezterm.js';

const TS = 1796787248078;
const BASE_SCREEN = '╭──────────╮\n│ hola TUI │\n╰──────────╯\n\n  ? for shortcuts';
const PENDING_SCREEN = `${BASE_SCREEN}\n> arranca el lote ahora`;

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

test('classifyPaneOutput bloquea prompts de confianza, permisos y login', () => {
  const trust = classifyPaneOutput('', 'Do you trust the files in this folder?\n> 1. Yes, proceed');
  assert.equal(trust.status, 'blocked_startup');
  assert.equal(trust.blockType, 'trust_prompt');
  assert.equal(trust.reason, 'confirmación de carpeta');

  const allow = classifyPaneOutput('', 'Allow once\nAllow always\nReject');
  assert.deepEqual([allow.blockType, allow.reason], ['trust_prompt', 'permiso de herramienta']);

  const login = classifyPaneOutput('', 'Select login method\nUse API key');
  assert.equal(login.blockType, 'trust_prompt');
  assert.equal(login.reason, 'login del CLI');

  const enter = classifyPaneOutput('', 'Press Enter to continue');
  assert.deepEqual([enter.blockType, enter.reason], ['trust_prompt', 'confirmación pendiente']);
});

test('classifyPaneOutput distingue Enter pendiente, working, error de CLI y carga', () => {
  const pending = classifyPaneOutput(BASE_SCREEN, PENDING_SCREEN, { promptSnippet: 'arranca el lote ahora' });
  assert.equal(pending.status, 'blocked_startup');
  assert.equal(pending.blockType, 'pending_enter');

  const longPending = classifyPaneOutput(BASE_SCREEN, `${BASE_SCREEN}\n> ${'x'.repeat(600)}`, { promptSnippet: 'x'.repeat(600) });
  assert.equal(longPending.blockType, 'pending_enter');

  const working = classifyPaneOutput('', '✻ Thinking… (esc to interrupt)\n⏺ Read(src/wezterm.js)');
  assert.equal(working.status, 'working');
  assert.equal(working.blockType, null);

  const error = classifyPaneOutput('', "'opencode' is not recognized as an internal or external command");
  assert.equal(error.status, 'blocked_startup');
  assert.equal(error.blockType, 'cli_error');
  assert.match(error.reason, /Error de CLI/);

  assert.equal(classifyPaneOutput('', '').status, 'starting');
  assert.equal(classifyPaneOutput('', 'Loading...').status, 'starting');
});

test('classifyPaneOutput no marca pending cuando el prompt ya produjo salida', () => {
  const accepted = classifyPaneOutput(BASE_SCREEN, `${PENDING_SCREEN}\nListo, ya está.`, {
    promptSnippet: 'arranca el lote ahora',
  });
  assert.equal(accepted.status, 'working');

  const answered = classifyPaneOutput(BASE_SCREEN, `${BASE_SCREEN}\n⏺ Read(src/a.js)`, {
    promptSnippet: 'arranca el lote ahora',
  });
  assert.equal(answered.status, 'working');
});

test('stripAnsi limpia colores CSI y enlaces OSC', () => {
  assert.equal(stripAnsi('\u001b[31mrojo\u001b[0m'), 'rojo');
  assert.equal(stripAnsi('\u001b]8;;http://x\u0007link\u001b]8;;\u0007'), 'link');
});

test('parseChecksMs ordena, deduplica y cae al default', () => {
  assert.deepEqual(parseChecksMs('25000,10000,10000'), [10000, 25000]);
  assert.deepEqual(parseChecksMs('0,-5,abc'), [10000, 25000, 40000]);
  assert.deepEqual(parseChecksMs(), [10000, 25000, 40000]);
});

test('el verificador confirma working y cancela sus timers', async () => {
  const timers = manualTimers();
  const states = [];
  const alerts = [];
  const verifier = createStartupVerifier({
    timers,
    now: () => TS,
    checksMs: [10000, 25000, 40000],
    wezterm: {
      getPaneText: async () => ({ ok: true, text: '✻ Thinking…\n⏺ Read(src/a.js)', error: '' }),
      sendText: async () => ({ code: 0 }),
    },
    onStateChange: (info) => states.push(info),
    onBlockedTimeout: (info) => alerts.push(info),
  });

  assert.equal(verifier.start({ sessionId: 'S-1', paneId: '6', backend: 'wezterm' }), true);
  assert.deepEqual(verifier.activeSessions(), ['S-1']);
  await timers.advance(10000);
  await verifier.whenIdle();
  assert.deepEqual(verifier.activeSessions(), []);
  assert.deepEqual(states.map((s) => s.state), ['working']);
  assert.deepEqual(alerts, []);
  assert.equal(timers.pending, 0);
});

test('pending_enter reintenta un solo Enter y alerta en el timeout', async () => {
  const timers = manualTimers();
  const sends = [];
  const states = [];
  const alerts = [];
  const verifier = createStartupVerifier({
    timers,
    now: () => TS,
    checksMs: [10000, 25000],
    wezterm: {
      getPaneText: async () => ({ ok: true, text: PENDING_SCREEN, error: '' }),
      sendText: async (paneId, text, options) => {
        sends.push({ paneId, text, options });
        return { code: 0 };
      },
    },
    onStateChange: (info) => states.push(info),
    onBlockedTimeout: (info) => alerts.push(info),
  });

  verifier.start({
    sessionId: 'S-1',
    paneId: '6',
    backend: 'wezterm',
    project: 'alfa',
    baselineText: BASE_SCREEN,
    promptSnippet: 'arranca el lote ahora',
  });
  await timers.advance(10000);
  await verifier.whenIdle();
  assert.equal(sends.length, 1);
  assert.equal(sends[0].text, '\r');
  assert.equal(sends[0].options.startupRetry, true);
  assert.deepEqual(verifier.activeSessions(), ['S-1']);

  await timers.advance(15000);
  await verifier.whenIdle();
  assert.equal(sends.length, 1);
  assert.equal(states.length, 1);
  assert.equal(states[0].state, 'blocked_startup');
  assert.match(states[0].activityText, /Enter pendiente.*pane 6/);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].status, 'blocked_startup');
  assert.equal(alerts[0].blockType, 'pending_enter');
  assert.ok(alerts[0].tail.length > 0);
  assert.deepEqual(verifier.activeSessions(), []);
});

test('si el segundo chequeo ya trabaja, no hay alerta', async () => {
  const timers = manualTimers();
  let reads = 0;
  const alerts = [];
  const verifier = createStartupVerifier({
    timers,
    now: () => TS,
    checksMs: [10000, 25000],
    wezterm: {
      getPaneText: async () => {
        reads += 1;
        return { ok: true, text: reads === 1 ? PENDING_SCREEN : `${PENDING_SCREEN}\n⏺ Read(src/a.js)`, error: '' };
      },
      sendText: async () => ({ code: 0 }),
    },
    onBlockedTimeout: (info) => alerts.push(info),
  });

  verifier.start({
    sessionId: 'S-1',
    paneId: '6',
    backend: 'wezterm',
    baselineText: BASE_SCREEN,
    promptSnippet: 'arranca el lote ahora',
  });
  await timers.advance(10000);
  await verifier.whenIdle();
  await timers.advance(15000);
  await verifier.whenIdle();
  assert.equal(reads, 2);
  assert.deepEqual(alerts, []);
  assert.deepEqual(verifier.activeSessions(), []);
});

test('el gate escribe RET-startup-*.json y dispara el ping sin lote', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-p3-05-'));
  const drive = path.join(root, 'drive');
  const timers = manualTimers();
  const pings = [];
  const store = memorySessions([{ id: 'S-1', state: 'waiting', activity: 'Lanzada por aduana' }]);
  try {
    const gate = createStartupGate({
      timers,
      now: () => TS,
      checksMs: [1000],
      sessions: store,
      driveDir: drive,
      sendPing: async (ping) => {
        pings.push(ping);
        return { delivered: true, reason: 'Ping SMTP enviado a NEON' };
      },
      wezterm: {
        getPaneText: async () => ({
          ok: true,
          text: 'Do you trust the files in this folder?\n> 1. Yes, proceed',
          error: '',
        }),
        sendText: async () => ({ code: 0 }),
      },
    });

    gate.start({ sessionId: 'S-1', paneId: '9', backend: 'wezterm', project: 'alfa' });
    await timers.advance(1000);
    await gate.whenIdle();

    const file = path.join(drive, 'alfa', 'inbox', `RET-startup-S-1-${TS}.json`);
    assert.equal(existsSync(file), true);
    const pack = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(pack.kind, 'startup.blocked');
    assert.equal(pack.status, 'blocked_startup');
    assert.equal(pack.blockType, 'trust_prompt');
    assert.match(pack.reason, /carpeta/);
    assert.equal(pack.project, 'alfa');
    assert.equal(pack.paneId, '9');
    assert.equal(pack.urgent, true);
    assert.equal(pack.batchId, null);
    assert.ok(Array.isArray(pack.tail));

    assert.equal(pings.length, 1);
    assert.equal(pings[0].subject, `alfa/RET-startup-S-1-${TS}`);

    const session = store.data.sessions[0];
    assert.equal(session.state, 'blocked_startup');
    assert.equal(session.startupAlert.file, file);
    assert.equal(session.startupAlert.ping.delivered, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('el gate no manda ping si alertOnBlock está apagado', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-p3-05-off-'));
  const timers = manualTimers();
  let pings = 0;
  try {
    const gate = createStartupGate({
      timers,
      now: () => TS,
      checksMs: [500],
      alertOnBlock: false,
      sessions: memorySessions([{ id: 'S-2', state: 'waiting' }]),
      driveDir: path.join(root, 'drive'),
      sendPing: async () => {
        pings += 1;
        return { delivered: true };
      },
      wezterm: {
        getPaneText: async () => ({ ok: true, text: '', error: '' }),
        sendText: async () => ({ code: 0 }),
      },
    });
    gate.start({ sessionId: 'S-2', paneId: '10', backend: 'wezterm' });
    await timers.advance(500);
    await gate.whenIdle();
    assert.equal(pings, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('message.send toma baseline antes de enviar y agenda la verificación', async () => {
  const started = [];
  const baselines = [];
  const dispatcher = createDispatcher({
    config: { bridge: { dryRun: false, spawnDelayMs: 0 }, smtp: {} },
    sessions: {
      read: async () => ({ sessions: [{ id: 'S-1', paneId: '77', tool: 'OpenCode', project: 'alfa' }] }),
    },
    exec: async (args) => ({ code: 0, stdout: '', argv: ['wezterm', ...args] }),
    sleep: async () => {},
    startupGate: {
      captureBaseline: async (paneId) => { baselines.push(paneId); return 'BASE'; },
      start: (request) => {
        started.push(request);
        return true;
      },
      stop() {},
    },
  });

  const plan = await dispatcher.dispatch({ id: 'MSG-1', to: 'S-1', body: 'hola vivo' });
  assert.equal(plan.delivered, true);
  assert.equal(plan.startupVerification, true);
  assert.deepEqual(baselines, ['77']);
  assert.equal(started.length, 1);
  assert.equal(started[0].sessionId, 'S-1');
  assert.equal(started[0].paneId, '77');
  assert.equal(started[0].baselineText, 'BASE');
  assert.equal(started[0].backend, 'wezterm');
  assert.equal(started[0].project, 'alfa');
  assert.match(started[0].promptSnippet, /hola vivo/);
});

test('session.spawn arranca la verificación con baseline vacío', async () => {
  const started = [];
  const data = { sessions: [] };
  const dispatcher = createDispatcher({
    config: { bridge: { dryRun: false, spawnDelayMs: 0, includeBridgeContext: false }, smtp: {} },
    sessions: {
      read: async () => ({ sessions: data.sessions }),
      update: async (mutator) => {
        const next = await mutator(data);
        data.sessions = next.sessions || data.sessions;
        return next;
      },
    },
    exec: async (args) => ({
      code: 0,
      stdout: args[1] === 'spawn' ? '4242\n' : '',
      argv: ['wezterm', ...args],
    }),
    execRaw: async () => ({ code: 0 }),
    sleep: async () => {},
    startupGate: {
      captureBaseline: async () => 'NO-DEBE-USARSE',
      start: (request) => {
        started.push(request);
        return true;
      },
      stop() {},
    },
  });

  const plan = await dispatcher.dispatch({
    id: 'CMD-1',
    kind: 'session.spawn',
    to: 'ADUANA',
    project: 'alfa',
    spawn: {
      id: 'CMD-1',
      tool: 'OpenCode Go',
      model: 'opencode-go/deepseek-v4.1-flash',
      role: 'EJECUTOR',
      phase: 'P2',
      repo: 'C:\\repo',
      animal: 'frog',
      initialPrompt: 'arranca',
    },
  });

  assert.equal(plan.paneId, '4242');
  assert.equal(plan.startupVerification, true);
  assert.equal(started.length, 1);
  assert.equal(started[0].sessionId, 'CMD-1');
  assert.equal(started[0].paneId, '4242');
  assert.equal(started[0].baselineText, '');
  assert.equal(started[0].backend, 'wezterm');
  assert.equal(started[0].project, 'alfa');
});

test('status.json prioriza blocked_startup sobre la telemetría', () => {
  const payload = buildStatusPayload({
    sessions: [{ id: 'S-1', state: 'blocked_startup', activity: 'Bloqueado en arranque: confirmación de carpeta (pane 6)' }],
    telemetry: [{ sessionId: 'S-1', state: 'idle', activityText: 'Sin actividad' }],
  });
  assert.equal(payload.sessions[0].state, 'blocked_startup');
  assert.match(payload.sessions[0].activityText, /confirmación de carpeta/);
});

test('getPaneText devuelve ok/error sin lanzar excepciones', async () => {
  const calls = [];
  const ok = await getPaneText('6', {
    startLine: -40,
    runWez: async (args, options) => {
      calls.push({ args, options });
      return { code: 0, stdout: 'texto del pane' };
    },
  });
  assert.deepEqual(ok, { ok: true, text: 'texto del pane', error: '' });
  assert.deepEqual(calls[0].args, ['cli', 'get-text', '--pane-id', '6', '--start-line', '-40']);

  const failed = await getPaneText('9', {
    runWez: async () => {
      throw new Error('no such pane 9');
    },
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.text, '');
  assert.match(failed.error, /no such pane 9/);

  const empty = await getPaneText('');
  assert.equal(empty.ok, false);
});
