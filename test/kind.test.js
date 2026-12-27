'use strict';

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { ingestOutbox } from '../helpers/drive-watcher.js';
import { api, listen, makeDeps } from '../test-helpers/harness.js';

let root;
let deps;
let server;
let outbox;

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'bridge-kind-'));
  deps = makeDeps(root);
  outbox = path.join(deps.config.bridge.driveDir, 'outbox');
  await mkdir(outbox, { recursive: true });
  server = await listen(deps);
});

after(async () => {
  await server?.close();
  if (root) await rm(root, { recursive: true, force: true });
});

test('el outbox separa message.send de session.spawn', async () => {
  await writeFile(path.join(outbox, 'msg-1.json'), JSON.stringify({
    id: 'MSG-K1',
    from: 'NEON-ORQ',
    to: 'LOCAL-1',
    body: 'hola',
  }));
  await writeFile(path.join(outbox, 'cmd-session-1.json'), JSON.stringify({
    id: 'CMD-K1',
    from: 'NEON-ORQ',
    to: 'LOCAL-1',
    tool: 'OpenCode Go',
    model: 'opencode-go/minimax-m4',
    role: 'EJECUTOR',
    phase: 'P0',
    repo: 'C:\\repo',
    animal: 'frog',
    initialPrompt: 'abre el lote',
  }));

  const ingested = await ingestOutbox(deps);
  assert.equal(ingested.length, 2);

  const list = await api(server.base, '/api/messages');
  const message = list.json.data.messages.find((item) => item.id === 'MSG-K1');
  const order = list.json.data.messages.find((item) => item.id === 'CMD-K1');
  assert.equal(message.kind, 'message.send');
  assert.equal(message.spawn, null);
  assert.equal(order.kind, 'session.spawn');
  assert.equal(order.spawn.model, 'opencode-go/minimax-m4');
  assert.equal(order.spawn.initialPrompt, 'abre el lote');
});

test('la API crea y edita una orden session.spawn', async () => {
  const created = await api(server.base, '/api/messages', {
    method: 'POST',
    body: {
      id: 'CMD-K2',
      from: 'NEON-ORQ',
      to: 'LOCAL-1',
      kind: 'session.spawn',
      spawn: { tool: 'Grok Build', model: 'grok-4.7-xhigh', role: 'EJECUTOR', phase: 'P0', repo: 'C:\\repo', animal: 'dog' },
    },
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.data.message.kind, 'session.spawn');

  const patched = await api(server.base, '/api/messages/CMD-K2', {
    method: 'PATCH',
    body: {
      spawn: { tool: 'Grok Build', model: 'grok-4.7-xhigh', role: 'EJECUTOR', phase: 'P0', repo: 'C:\\repo', animal: 'dog' },
    },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.json.data.message.spawn.model, 'grok-4.7-xhigh');

  const bad = await api(server.base, '/api/messages/CMD-K2', {
    method: 'PATCH',
    body: { spawn: { tool: 'No Existe' } },
  });
  assert.equal(bad.status, 400);
  assert.ok(bad.json.errors.some((error) => error.field === 'spawn.tool'));
});

test('expone la configuración del puente', async () => {
  const res = await api(server.base, '/api/config');
  assert.equal(res.status, 200);
  assert.equal(res.json.data.driveDir, deps.config.bridge.driveDir);
  assert.equal(res.json.data.outbox, path.join(deps.config.bridge.driveDir, 'outbox'));
});
