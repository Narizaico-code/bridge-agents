'use strict';

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { api, listen, makeDeps } from '../test-helpers/harness.js';

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-p302-'));
  return {
    root,
    deps: makeDeps(root),
    async drop() {
      await rm(root, { recursive: true, force: true });
    },
  };
}

function spawnBody(id) {
  return {
    id,
    from: 'NEON-ORQ',
    to: 'ADUANA',
    kind: 'session.spawn',
    project: 'alfa',
    spawn: {
      tool: 'OpenCode Go',
      model: 'opencode-go/deepseek-v4.1-flash',
      role: 'EJECUTOR',
      phase: 'P2',
      repo: 'C:\\Users\\dev\\Proyectos\\demo',
      animal: 'frog',
    },
  };
}

// Dispatcher simulado: cada despacho de session.spawn tarda 80ms (como WezTerm)
// y cuenta cuántas terminales se abrirían de verdad.
function slowSpawnDispatcher(deps, delayMs = 80) {
  const counter = { spawns: 0 };
  deps.dispatcher = {
    async dispatch(message) {
      if (message.kind === 'session.spawn') {
        counter.spawns += 1;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        return {
          channel: 'wezterm',
          backend: 'wezterm',
          delivered: true,
          reason: 'Sesión lanzada (simulada)',
          target: message.spawn?.repo || '',
          paneId: '77',
          kind: 'session.spawn',
        };
      }
      return { channel: 'simulado', delivered: false, reason: 'sin canal' };
    },
    async sendPing() {
      return { delivered: true };
    },
  };
  return counter;
}

test('dos POST /approve concurrentes: uno 200, otro 409 y spawn una sola vez', async () => {
  const fx = await fixture();
  const server = await listen(fx.deps);
  try {
    const counter = slowSpawnDispatcher(fx.deps);
    const created = await api(server.base, '/api/messages', { method: 'POST', body: spawnBody('SPAWN-RACE') });
    assert.equal(created.status, 201);

    const [first, second] = await Promise.all([
      api(server.base, '/api/messages/SPAWN-RACE/approve', { method: 'POST', body: {} }),
      api(server.base, '/api/messages/SPAWN-RACE/approve', { method: 'POST', body: {} }),
    ]);

    const statuses = [first.status, second.status].sort();
    assert.deepEqual(statuses, [200, 409]);
    const conflict = first.status === 409 ? first : second;
    assert.match(conflict.json.message, /en curso/i);
    assert.equal(counter.spawns, 1);

    const data = await fx.deps.queue.read();
    const message = data.messages.find((item) => item.id === 'SPAWN-RACE');
    assert.equal(message.status, 'approved');
    assert.equal(message.delivery.channel, 'wezterm');
  } finally {
    await server.close();
    await fx.drop();
  }
});

test('aprobar un mensaje ya approved devuelve 409 sin volver a despachar', async () => {
  const fx = await fixture();
  const server = await listen(fx.deps);
  try {
    const counter = slowSpawnDispatcher(fx.deps, 0);
    await api(server.base, '/api/messages', { method: 'POST', body: spawnBody('SPAWN-DONE') });

    const approved = await api(server.base, '/api/messages/SPAWN-DONE/approve', { method: 'POST', body: {} });
    assert.equal(approved.status, 200);
    assert.equal(counter.spawns, 1);

    const again = await api(server.base, '/api/messages/SPAWN-DONE/approve', { method: 'POST', body: {} });
    assert.equal(again.status, 409);
    assert.equal(again.json.success, false);
    assert.match(again.json.message, /approved/);
    assert.equal(counter.spawns, 1);
  } finally {
    await server.close();
    await fx.drop();
  }
});

test('return y reject comparten el candado y no repiten la acción', async () => {
  const fx = await fixture();
  const server = await listen(fx.deps);
  try {
    await api(server.base, '/api/messages', {
      method: 'POST',
      body: { id: 'MSG-RET', from: 'LOCAL-1', to: 'NEON-ORQ', project: 'alfa', body: 'hola' },
    });
    const returned = await api(server.base, '/api/messages/MSG-RET/return', { method: 'POST', body: { note: 'falta' } });
    assert.equal(returned.status, 200);

    const repeated = await api(server.base, '/api/messages/MSG-RET/return', { method: 'POST', body: { note: 'otra' } });
    assert.equal(repeated.status, 409);

    await api(server.base, '/api/messages', {
      method: 'POST',
      body: { id: 'MSG-REJ', from: 'LOCAL-1', to: 'NEON-ORQ', project: 'alfa', body: 'hola' },
    });
    const rejected = await api(server.base, '/api/messages/MSG-REJ/reject', { method: 'POST', body: {} });
    assert.equal(rejected.status, 200);
    const rejectedAgain = await api(server.base, '/api/messages/MSG-REJ/reject', { method: 'POST', body: {} });
    assert.equal(rejectedAgain.status, 409);
  } finally {
    await server.close();
    await fx.drop();
  }
});

test('la cola ordena por updatedAt (fallback createdAt) al insertar y al filtrar', async () => {
  // state.js toca el DOM al importarse; sin navegador basta un stub vacío.
  globalThis.document = { getElementById: () => null };
  const { state, upsertMessage, getFilteredMessages } = await import('../public/ui/state.js');
  state.messages = [];
  state.statusTab = 'approved';
  state.searchQuery = '';
  state.phaseFilter = 'ALL';
  state.dirFilter = 'ALL';
  state.kindFilter = 'ALL';
  state.selectedSessionId = null;

  const base = { status: 'approved', phase: 'P0', dir: 'in', from: 'LOCAL-1', to: 'NEON-ORQ' };
  const ids = () => getFilteredMessages().map((message) => message.id);

  upsertMessage({ ...base, id: 'A', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });
  upsertMessage({ ...base, id: 'B', createdAt: '2026-01-02T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z' });
  assert.deepEqual(ids(), ['B', 'A']);

  // Aprobar el más viejo lo sube al tope sin recargar ni reinsertarlo.
  upsertMessage({ ...base, id: 'A', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-03T00:00:00.000Z' });
  assert.deepEqual(ids(), ['A', 'B']);

  // Sin updatedAt manda createdAt; los empates conservan el orden previo.
  upsertMessage({ ...base, id: 'C', createdAt: '2026-01-04T00:00:00.000Z' });
  assert.deepEqual(ids(), ['C', 'A', 'B']);
});
