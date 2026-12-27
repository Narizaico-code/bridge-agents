'use strict';

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createDispatcher } from '../src/dispatcher.js';
import {
  PANE_ALIVE,
  PANE_DEAD,
  PANE_UNKNOWN,
  checkPaneAlive,
  panePresenceFromList,
  reviveMetadata,
} from '../src/session-reviver.js';
import { api, listen, makeDeps } from '../test-helpers/harness.js';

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

function startupStub(started, baselines = []) {
  return {
    captureBaseline: async (paneId) => {
      baselines.push(paneId);
      return 'BASE';
    },
    start: (request) => {
      started.push(request);
      return true;
    },
    stop() {},
  };
}

function openCodeSession(repo, extra = {}) {
  return {
    id: 'S-1',
    tool: 'OpenCode Go',
    model: 'opencode-go/deepseek-v4.1-flash',
    role: 'EJECUTOR',
    phase: 'P2',
    repo,
    terminal: 'wezterm:pane:77',
    paneId: '77',
    effort: 'max',
    state: 'working',
    enabled: true,
    ...extra,
  };
}

test('panePresenceFromList solo decide con un array JSON válido', () => {
  assert.equal(panePresenceFromList(JSON.stringify([{ pane_id: 7 }]), '7'), PANE_ALIVE);
  assert.equal(panePresenceFromList(JSON.stringify([{ pane_id: 8 }]), '7'), PANE_DEAD);
  assert.equal(panePresenceFromList(JSON.stringify([]), '7'), PANE_DEAD);
  assert.equal(panePresenceFromList('', '7'), PANE_UNKNOWN);
  assert.equal(panePresenceFromList('texto suelto', '7'), PANE_UNKNOWN);
  assert.equal(panePresenceFromList('{}', '7'), PANE_UNKNOWN);
});

test('checkPaneAlive no lanza: socket cerrado es dead y un fallo raro es unknown', async () => {
  const closed = await checkPaneAlive('9', {
    runWez: async () => {
      throw new Error('failed to connect to Socket("gui-sock-1")');
    },
  });
  assert.equal(closed.status, PANE_DEAD);

  const odd = await checkPaneAlive('9', {
    runWez: async () => {
      throw new Error('timeout interno');
    },
  });
  assert.equal(odd.status, PANE_UNKNOWN);

  const empty = await checkPaneAlive('');
  assert.equal(empty.status, PANE_DEAD);
});

test('message.send a un pane vivo NO revive y usa send-text normal', async () => {
  const repo = await mkdtemp(path.join(os.tmpdir(), 'bridge-p306-alive-'));
  const calls = [];
  const started = [];
  const store = memorySessions([openCodeSession(repo)]);
  try {
    const dispatcher = createDispatcher({
      config: { bridge: { dryRun: false, spawnDelayMs: 0 }, smtp: {} },
      sessions: store,
      exec: async (args) => {
        calls.push(args);
        if (args[1] === 'list') {
          return { code: 0, stdout: JSON.stringify([{ pane_id: 77, cwd: repo }]), argv: [] };
        }
        if (args[1] === 'spawn') throw new Error('no debe relanzar una sesión viva');
        return { code: 0, stdout: '', argv: ['wezterm', ...args] };
      },
      sleep: async () => {},
      startupGate: startupStub(started),
    });

    const plan = await dispatcher.dispatch({ id: 'MSG-VIVO', to: 'S-1', project: 'demo', body: 'sigue vivo' });
    assert.equal(plan.delivered, true);
    assert.equal(plan.revived, undefined);
    assert.equal(plan.paneId, '77');
    assert.equal(calls.some((args) => args[1] === 'spawn'), false);
    assert.equal(calls.filter((args) => args[1] === 'send-text').length, 2);
    assert.equal(started.length, 1);
    assert.match(started[0].promptSnippet, /sigue vivo/);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test('message.send a WezTerm cerrado revive con tool/model/effort/repo y pane nuevo', async () => {
  const repo = await mkdtemp(path.join(os.tmpdir(), 'bridge-p306-revive-'));
  const calls = [];
  const started = [];
  const store = memorySessions([openCodeSession(repo)]);
  try {
    const dispatcher = createDispatcher({
      config: { bridge: { dryRun: false, spawnDelayMs: 0, includeBridgeContext: true }, smtp: {} },
      sessions: store,
      exec: async (args) => {
        calls.push(args);
        if (args[1] === 'list') throw new Error('failed to connect to Socket("gui-sock-1")');
        if (args[1] === 'spawn') return { code: 0, stdout: '9001\n', argv: ['wezterm', ...args] };
        throw new Error('no debe usar send-text: el prompt viaja en el arranque');
      },
      execRaw: async () => ({ code: 0 }),
      sleep: async () => {},
      startupGate: startupStub(started),
    });

    const plan = await dispatcher.dispatch({
      id: 'MSG-MUERTO', to: 'S-1', project: 'demo', body: 'retoma el lote',
    });
    assert.equal(plan.ok, true);
    assert.equal(plan.revived, true);
    assert.equal(plan.delivered, true);
    assert.equal(plan.paneId, '9001');
    assert.equal(plan.backend, 'wezterm');
    assert.equal(plan.terminal, 'wezterm:pane:9001');

    const spawn = calls.find((args) => args[1] === 'spawn');
    assert.ok(spawn);
    assert.match(spawn.join(' '), /opencode mini --model opencode-go\/deepseek-v4\.1-flash#max/);
    assert.match(spawn.at(-1), /^Lee el brief completo en docs\/briefs\//);
    const briefPath = spawn.at(-1).match(/docs\/briefs\/[^\s]+\.md/)[0];
    assert.equal(existsSync(path.join(repo, briefPath)), true);
    const brief = await readFile(path.join(repo, briefPath), 'utf8');
    assert.match(brief, /retoma el lote/);
    assert.match(brief, /\[BRIDGE-AGENTES \| project=demo \| session=S-1 \| replyTo=\]/);

    const session = store.data.sessions[0];
    assert.equal(session.paneId, '9001');
    assert.equal(session.terminal, 'wezterm:pane:9001');
    assert.equal(session.state, 'waiting');
    assert.match(session.activity, /Revivida por message.send \(MSG-MUERTO\)/);
    assert.match(session.activityText, /Revivida por message.send/);

    assert.equal(started.length, 1);
    assert.equal(started[0].sessionId, 'S-1');
    assert.equal(started[0].paneId, '9001');
    assert.equal(started[0].baselineText, '');
    assert.equal(started[0].backend, 'wezterm');
    assert.equal(started[0].promptSnippet, '');
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test('si send-text descubre el pane cerrado, también revive', async () => {
  const repo = await mkdtemp(path.join(os.tmpdir(), 'bridge-p306-cerrado-'));
  const calls = [];
  const started = [];
  const store = memorySessions([openCodeSession(repo)]);
  try {
    const dispatcher = createDispatcher({
      config: { bridge: { dryRun: false, spawnDelayMs: 0 }, smtp: {} },
      sessions: store,
      exec: async (args) => {
        calls.push(args);
        if (args[1] === 'list') {
          return { code: 0, stdout: JSON.stringify([{ pane_id: 77 }]), argv: [] };
        }
        if (args[1] === 'spawn') return { code: 0, stdout: '9002\n', argv: ['wezterm', ...args] };
        if (args[1] === 'send-text') throw new Error('no such pane 77');
        return { code: 0, stdout: '', argv: [] };
      },
      execRaw: async () => ({ code: 0 }),
      sleep: async () => {},
      startupGate: startupStub(started),
    });

    const plan = await dispatcher.dispatch({ id: 'MSG-CERRADO', to: 'S-1', body: 'vuelve' });
    assert.equal(plan.revived, true);
    assert.equal(plan.paneId, '9002');
    assert.equal(store.data.sessions[0].paneId, '9002');
    assert.equal(started[0].paneId, '9002');
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test('sesión sin tool/model/repo devuelve error claro y no rompe el flujo', async () => {
  const calls = [];
  const store = memorySessions([{ id: 'S-SIN', paneId: '55', terminal: 'wezterm:pane:55', enabled: true }]);
  const dispatcher = createDispatcher({
    config: { bridge: { dryRun: false, spawnDelayMs: 0 }, smtp: {} },
    sessions: store,
    exec: async (args) => {
      calls.push(args);
      if (args[1] === 'send-text') throw new Error('no such pane 55');
      return { code: 0, stdout: '', argv: [] };
    },
    sleep: async () => {},
    startupGate: startupStub([]),
  });

  const plan = await dispatcher.dispatch({ id: 'MSG-SIN', to: 'S-SIN', body: 'hola' });
  assert.equal(plan.delivered, false);
  assert.equal(plan.revived, false);
  assert.match(plan.error, /pane 55 ya fue cerrada/);
  assert.match(plan.error, /datos suficientes para revivirse/);
  assert.match(plan.error, /tool y model y repo/);
  assert.equal(calls.some((args) => args[1] === 'spawn'), false);
  assert.deepEqual(plan.missing, ['tool', 'model', 'repo']);
  assert.equal(reviveMetadata({}).ok, false);
});

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-p306-'));
  return {
    root,
    deps: makeDeps(root),
    async drop() {
      await rm(root, { recursive: true, force: true });
    },
  };
}

function retryDispatcher(state) {
  state.calls = 0;
  return {
    async dispatch() {
      state.calls += 1;
      if (state.calls === 1) {
        return {
          channel: 'wezterm',
          backend: 'wezterm',
          delivered: false,
          paneId: '77',
          error: 'no such pane 77',
          reason: 'pane cerrado',
        };
      }
      if (state.slow) await new Promise((resolve) => setTimeout(resolve, 80));
      return {
        channel: 'wezterm',
        backend: 'wezterm',
        delivered: true,
        paneId: '88',
        revived: true,
        reason: 'Sesión revivida automáticamente',
      };
    },
    async sendPing() {
      return { delivered: true };
    },
  };
}

test('POST /retry re-despacha un fallo, persiste dispatch y rechaza el ya entregado', async () => {
  const fx = await fixture();
  const server = await listen(fx.deps);
  const state = { slow: false };
  try {
    fx.deps.dispatcher = retryDispatcher(state);
    await api(server.base, '/api/messages', {
      method: 'POST',
      body: {
        id: 'MSG-RETRY', from: 'NEON-ORQ', to: 'LOCAL-1', project: 'alfa', body: 'reintenta',
      },
    });

    const approved = await api(server.base, '/api/messages/MSG-RETRY/approve', { method: 'POST', body: {} });
    assert.equal(approved.status, 200);
    assert.equal(approved.json.data.message.dispatch.ok, false);

    const retried = await api(server.base, '/api/messages/MSG-RETRY/retry', { method: 'POST', body: {} });
    assert.equal(retried.status, 200);
    assert.equal(retried.json.data.ok, true);
    assert.equal(retried.json.data.dispatch.ok, true);
    assert.equal(retried.json.data.dispatch.revived, true);
    assert.equal(retried.json.data.dispatch.paneId, '88');
    assert.equal(retried.json.data.message.status, 'approved');
    assert.equal(retried.json.data.message.dispatch.ok, true);
    assert.ok(retried.json.data.message.updatedAt);

    const stored = await fx.deps.queue.read();
    const saved = stored.messages.find((item) => item.id === 'MSG-RETRY');
    assert.equal(saved.dispatch.ok, true);
    assert.equal(saved.delivery.paneId, '88');

    const again = await api(server.base, '/api/messages/MSG-RETRY/retry', { method: 'POST', body: {} });
    assert.equal(again.status, 409);
    assert.match(again.json.message, /ya fue entregado/);
    assert.equal(state.calls, 2);

    await api(server.base, '/api/messages', {
      method: 'POST',
      body: { id: 'MSG-PEND', from: 'NEON-ORQ', to: 'LOCAL-1', project: 'alfa', body: 'x' },
    });
    const notApproved = await api(server.base, '/api/messages/MSG-PEND/retry', { method: 'POST', body: {} });
    assert.equal(notApproved.status, 409);
    assert.match(notApproved.json.message, /pending/);
  } finally {
    await server.close();
    await fx.drop();
  }
});

test('dos POST /retry concurrentes: uno 200, otro 409 y un solo despacho', async () => {
  const fx = await fixture();
  const server = await listen(fx.deps);
  const state = { slow: true };
  try {
    fx.deps.dispatcher = retryDispatcher(state);
    await api(server.base, '/api/messages', {
      method: 'POST',
      body: { id: 'MSG-RACE', from: 'NEON-ORQ', to: 'LOCAL-1', project: 'alfa', body: 'carrera' },
    });
    await api(server.base, '/api/messages/MSG-RACE/approve', { method: 'POST', body: {} });

    const [first, second] = await Promise.all([
      api(server.base, '/api/messages/MSG-RACE/retry', { method: 'POST', body: {} }),
      api(server.base, '/api/messages/MSG-RACE/retry', { method: 'POST', body: {} }),
    ]);
    assert.deepEqual([first.status, second.status].sort(), [200, 409]);
    assert.equal(state.calls, 2);
    const conflict = first.status === 409 ? first : second;
    assert.match(conflict.json.message, /en curso/i);
  } finally {
    await server.close();
    await fx.drop();
  }
});
