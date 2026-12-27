'use strict';

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createDispatcher } from '../src/dispatcher.js';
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

function startupStub(started) {
  return {
    captureBaseline: async () => 'BASE',
    start: (request) => {
      started.push(request);
      return true;
    },
    stop() {},
  };
}

function grokSession(repo, extra = {}) {
  return {
    id: 'S-GROK',
    tool: 'Grok Build',
    model: 'grok-4',
    role: 'EJECUTOR',
    phase: 'P2',
    repo,
    terminal: 'wezterm:pane:77',
    paneId: '77',
    state: 'working',
    enabled: true,
    ...extra,
  };
}

function openCodeSession(repo) {
  return {
    id: 'S-OPEN',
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
  };
}

test('revive de Grok Build espera spawnDelayMs antes de inyectar por send-text', async () => {
  const repo = await mkdtemp(path.join(os.tmpdir(), 'bridge-p306fix-grok-'));
  const events = [];
  const started = [];
  const store = memorySessions([grokSession(repo)]);
  try {
    const dispatcher = createDispatcher({
      config: { bridge: { dryRun: false, spawnDelayMs: 800, enterDelayMs: 0 }, smtp: {} },
      sessions: store,
      exec: async (args) => {
        if (args[1] === 'list') throw new Error('failed to connect to Socket("gui-sock-1")');
        if (args[1] === 'spawn') return { code: 0, stdout: '9100\n', argv: [] };
        events.push(args[1]);
        return { code: 0, stdout: '', argv: [] };
      },
      execRaw: async () => ({ code: 0 }),
      sleep: async (ms) => {
        events.push(`sleep:${ms}`);
      },
      startupGate: startupStub(started),
    });

    const plan = await dispatcher.dispatch({ id: 'MSG-GROK', to: 'S-GROK', body: 'hola grok' });
    assert.equal(plan.ok, true);
    assert.equal(plan.revived, true);
    assert.equal(plan.delivered, true);
    assert.equal(plan.promptSent, true);
    assert.equal(plan.paneId, '9100');
    assert.deepEqual(events, ['sleep:800', 'send-text', 'send-text']);
    assert.equal(started.length, 1);
    assert.match(started[0].promptSnippet, /hola grok/);
    assert.equal(store.data.sessions[0].paneId, '9100');
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test('si send-text falla tras revivir, devuelve ok:false para habilitar REINTENTAR', async () => {
  const repo = await mkdtemp(path.join(os.tmpdir(), 'bridge-p306fix-fail-'));
  const started = [];
  const store = memorySessions([grokSession(repo)]);
  try {
    const dispatcher = createDispatcher({
      config: { bridge: { dryRun: false, spawnDelayMs: 0 }, smtp: {} },
      sessions: store,
      exec: async (args) => {
        if (args[1] === 'list') throw new Error('failed to connect to Socket("gui-sock-1")');
        if (args[1] === 'spawn') return { code: 0, stdout: '9101\n', argv: [] };
        if (args[1] === 'send-text') throw new Error('no such pane 9101');
        return { code: 0, stdout: '', argv: [] };
      },
      execRaw: async () => ({ code: 0 }),
      sleep: async () => {},
      startupGate: startupStub(started),
    });

    const plan = await dispatcher.dispatch({ id: 'MSG-GROK-FAIL', to: 'S-GROK', body: 'hola' });
    assert.equal(plan.ok, false);
    assert.equal(plan.delivered, false);
    assert.match(plan.error, /No se pudo inyectar el prompt en el pane 9101/);
    assert.equal(started.length, 0);
    assert.equal(store.data.sessions[0].paneId, '9101');
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test('si la terminal cae a un fallback sin paneId, Grok devuelve ok:false', async () => {
  const repo = await mkdtemp(path.join(os.tmpdir(), 'bridge-p306fix-pane-'));
  const calls = [];
  const started = [];
  let listed = 0;
  const store = memorySessions([grokSession(repo)]);
  try {
    const dispatcher = createDispatcher({
      config: { bridge: { dryRun: false, spawnDelayMs: 0 }, smtp: {} },
      sessions: store,
      exec: async (args) => {
        calls.push(args);
        if (args[1] === 'list') {
          listed += 1;
          if (listed === 1) throw new Error('failed to connect to Socket("gui-sock-1")');
          return { code: 0, stdout: '[]', argv: [] };
        }
        if (args[1] === 'spawn') throw new Error('wezterm cli spawn falló');
        if (args[1] === 'send-text') throw new Error('no debe inyectar sin pane');
        return { code: 0, stdout: '', argv: [] };
      },
      execRaw: async () => ({ code: 0 }),
      sleep: async () => {},
      startupGate: startupStub(started),
    });

    const plan = await dispatcher.dispatch({ id: 'MSG-GROK-PANE', to: 'S-GROK', body: 'hola' });
    assert.equal(plan.ok, false);
    assert.equal(plan.delivered, false);
    assert.match(plan.error, /sin paneId: no se pudo inyectar el prompt/);
    assert.equal(calls.some((args) => args[1] === 'send-text'), false);
    assert.equal(started.length, 0);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test('revive con prompt por brief pasa promptSnippet vacío a startup.start', async () => {
  const repo = await mkdtemp(path.join(os.tmpdir(), 'bridge-p306fix-brief-'));
  const started = [];
  const store = memorySessions([openCodeSession(repo)]);
  try {
    const dispatcher = createDispatcher({
      config: { bridge: { dryRun: false, spawnDelayMs: 0 }, smtp: {} },
      sessions: store,
      exec: async (args) => {
        if (args[1] === 'list') throw new Error('failed to connect to Socket("gui-sock-1")');
        if (args[1] === 'spawn') return { code: 0, stdout: '9102\n', argv: [] };
        throw new Error('no debe usar send-text: el prompt viaja en el brief');
      },
      execRaw: async () => ({ code: 0 }),
      sleep: async () => {},
      startupGate: startupStub(started),
    });

    const plan = await dispatcher.dispatch({
      id: 'MSG-BRIEF', to: 'S-OPEN', body: 'primera linea\nsegunda linea',
    });
    assert.equal(plan.delivered, true);
    assert.equal(started.length, 1);
    assert.equal(started[0].promptSnippet, '');
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

function retryNeonDispatcher(state) {
  return {
    async dispatch() {
      state.calls += 1;
      if (state.calls === 1) {
        return {
          channel: 'gmail',
          backend: 'gmail',
          delivered: false,
          error: 'smtp caído',
          reason: 'smtp caído',
        };
      }
      return {
        channel: 'gmail',
        backend: 'gmail',
        delivered: true,
        reason: 'ping enviado',
      };
    },
    async sendPing() {
      return { delivered: true };
    },
  };
}

test('retry hacia NEON-ORQ con writeToRepoFirst y sin repo no responde 409', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-p306fix-neon-'));
  const deps = makeDeps(root);
  const state = { calls: 0 };
  const server = await listen(deps);
  try {
    deps.dispatcher = retryNeonDispatcher(state);
    const created = await api(server.base, '/api/messages', {
      method: 'POST',
      body: {
        id: 'MSG-NEON-FIX',
        from: 'LOCAL-1',
        to: 'NEON-ORQ',
        project: 'alfa',
        body: 'reporte',
        writeToRepoFirst: true,
      },
    });
    assert.equal(created.status, 201);

    const approved = await api(server.base, '/api/messages/MSG-NEON-FIX/approve', {
      method: 'POST',
      body: {},
    });
    assert.equal(approved.status, 200);
    assert.equal(approved.json.data.message.dispatch.ok, false);

    const retried = await api(server.base, '/api/messages/MSG-NEON-FIX/retry', {
      method: 'POST',
      body: {},
    });
    assert.equal(retried.status, 200);
    assert.equal(retried.json.data.dispatch.ok, true);
    assert.equal(state.calls, 2);

    const stored = await deps.queue.read();
    const saved = stored.messages.find((item) => item.id === 'MSG-NEON-FIX');
    assert.ok(saved.delivery.inboxFile);
    assert.equal(existsSync(saved.delivery.inboxFile), true);
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
