'use strict';

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { api, listen, makeDeps } from '../test-helpers/harness.js';

let root;
let server;

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'bridge-search-'));
  server = await listen(makeDeps(root));
  const messages = [
    {
      id: 'MSG-Q1',
      from: 'NEON-ORQ',
      to: 'LOCAL-1',
      title: 'Informe Semanal',
      body: 'Contiene PALABRA secreta en el cuerpo',
      note: 'revisar antes del lunes',
      attachments: [{ path: 'docs/Plan-Alfa.md', content: 'x', included: true }],
    },
    {
      id: 'MSG-Q2',
      from: 'LOCAL-1',
      to: 'NEON-ORQ',
      title: 'Reporte de avance',
      body: 'otra cosa distinta',
      attachments: [{ path: 'docs/beta.txt', content: 'y', included: true }],
    },
    {
      id: 'CMD-Q1',
      kind: 'session.spawn',
      from: 'NEON-ORQ',
      to: 'LOCAL-1',
      phase: 'P2',
      title: 'Abrir lote de búsqueda',
      spawn: {
        tool: 'OpenCode Go',
        model: 'opencode-go/minimax-m4',
        role: 'EJECUTOR',
        phase: 'P2',
        repo: 'C:\\repo',
        animal: 'frog',
      },
    },
  ];
  for (const body of messages) {
    const created = await api(server.base, '/api/messages', { method: 'POST', body });
    assert.equal(created.status, 201);
  }
});

after(async () => {
  await server?.close();
  if (root) await rm(root, { recursive: true, force: true });
});

async function search(query) {
  const res = await api(server.base, `/api/messages?${query}`);
  assert.equal(res.status, 200);
  return res.json.data.messages.map((item) => item.id).sort();
}

test('?q= busca sin distinguir mayúsculas en id, título, cuerpo, from, to, nota y adjuntos', async () => {
  assert.deepEqual(await search('q=palabra'), ['MSG-Q1']);
  assert.deepEqual(await search('q=INFORME'), ['MSG-Q1']);
  assert.deepEqual(await search('q=msg-q1'), ['MSG-Q1']);
  assert.deepEqual(await search('q=neon-orq'), ['CMD-Q1', 'MSG-Q1', 'MSG-Q2']);
  assert.deepEqual(await search('q=local-1'), ['CMD-Q1', 'MSG-Q1', 'MSG-Q2']);
  assert.deepEqual(await search('q=revisar'), ['MSG-Q1']);
  assert.deepEqual(await search('q=plan-alfa'), ['MSG-Q1']);
  assert.deepEqual(await search('q=NO-EXISTE'), []);
});

test('?kind= filtra message.send y session.spawn y rechaza valores inválidos', async () => {
  assert.deepEqual(await search('kind=message.send'), ['MSG-Q1', 'MSG-Q2']);
  assert.deepEqual(await search('kind=session.spawn'), ['CMD-Q1']);
  assert.deepEqual(await search('q=local&kind=session.spawn'), ['CMD-Q1']);
  assert.deepEqual(await search('kind=message.send&q=reporte'), ['MSG-Q2']);

  const invalid = await api(server.base, '/api/messages?kind=otra.cosa');
  assert.equal(invalid.status, 400);
  assert.match(invalid.json.message, /kind inválido/);
});
