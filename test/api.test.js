'use strict';

import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import WebSocket from 'ws';
import { ingestOutbox } from '../helpers/drive-watcher.js';
import { api, listen, makeDeps } from '../test-helpers/harness.js';

const GROK_ID = '11111111-1111-4111-8111-111111111111';
const GEMINI_ID = '22222222-2222-4222-8222-222222222222';

let root;
let repo;
let drive;
let deps;
let server;
let claudeFile;
let claudeBytes;

function sessionBody(id, extra = {}) {
  return {
    id,
    tool: 'OpenCode Go',
    model: 'opencode-go/deepseek-v4.1-flash',
    role: 'EJECUTOR',
    phase: 'P0',
    repo,
    terminal: 'WezTerm #1',
    animal: 'frog',
    state: 'waiting',
    activity: 'Esperando brief',
    ...extra,
  };
}

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'bridge-api-'));
  repo = path.join(root, 'repo');
  drive = path.join(root, 'drive');
  const project = path.join(root, 'claude', 'C--src');
  const grokDir = path.join(root, 'grok', 'proj-eco', 'agent-transcripts', GROK_ID);
  await mkdir(path.join(project, 'abc'), { recursive: true });
  await mkdir(grokDir, { recursive: true });
  await mkdir(path.join(root, 'gemini'), { recursive: true });
  await mkdir(repo, { recursive: true });
  await mkdir(path.join(drive, 'outbox'), { recursive: true });

  claudeFile = path.join(project, 'abc.jsonl');
  await writeFile(claudeFile, JSON.stringify({
    cwd: 'C:\\src\\repo',
    modelId: 'claude-sonnet-5-6',
    entrypoint: 'cli',
  }));
  await writeFile(path.join(project, 'abc', 'custom-title.json'), JSON.stringify({ customTitle: 'Puente local' }));
  claudeBytes = await readFile(claudeFile);
  await writeFile(path.join(grokDir, `${GROK_ID}.jsonl`), '{}\n');
  await writeFile(path.join(root, 'gemini', `${GEMINI_ID}.db`), '');

  const db = new DatabaseSync(path.join(root, 'opencode.db'));
  db.exec(`
    CREATE TABLE session (
      id TEXT, parent_id TEXT, directory TEXT, title TEXT, model TEXT, time_updated INTEGER
    )
  `);
  const insert = db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?, ?)');
  insert.run('ses_test', null, repo, 'Titulo puente', JSON.stringify({ id: 'opencode-go/deepseek' }), Date.now());
  insert.run('ses_child', 'ses_test', repo, 'hijo', JSON.stringify({ id: 'child-model' }), Date.now());
  db.close();

  deps = makeDeps(root);
  server = await listen(deps);
  const created = await api(server.base, '/api/sessions', { method: 'POST', body: sessionBody('LOCAL-1') });
  assert.equal(created.status, 201);
  const neon = await api(server.base, '/api/sessions', {
    method: 'POST',
    body: sessionBody('NEON-ORQ', {
      tool: 'Gemini Neon',
      model: 'gemini-4-neon',
      role: 'ORQUESTADOR',
      repo: 'Google Drive // bridge',
      terminal: 'Nube',
      animal: 'owl',
      state: 'orchestrating',
      activity: 'Orquesta',
    }),
  });
  assert.equal(neon.status, 201);
});

after(async () => {
  await server?.close();
  if (root) await rm(root, { recursive: true, force: true });
});

test('descubre sesiones locales y conserva la etiqueta manual', async () => {
  const first = await api(server.base, '/api/sessions?includeDisabled=true');
  assert.equal(first.status, 200);
  const sessions = first.json.data.sessions;
  const claude = sessions.find((item) => item.id === 'claude:abc');
  const opencode = sessions.find((item) => item.id === 'opencode:ses_test');
  const grok = sessions.find((item) => item.id === `grok:${GROK_ID}`);
  const gemini = sessions.find((item) => item.id === `gemini:${GEMINI_ID}`);

  assert.equal(claude.tool, 'Claude Code');
  assert.equal(claude.model, 'claude-sonnet-5-6');
  assert.equal(claude.repo, 'C:\\src\\repo');
  assert.equal(claude.activity, 'Puente local');
  assert.equal(claude.terminal, 'claude:cli');
  assert.equal(opencode.tool, 'OpenCode');
  assert.equal(opencode.model, 'opencode-go/deepseek');
  assert.equal(opencode.repo, repo);
  assert.equal(opencode.activity, 'Titulo puente');
  assert.equal(grok.tool, 'Grok Build');
  assert.equal(grok.terminal, 'proj-eco');
  assert.equal(gemini.tool, 'Gemini');
  assert.equal(gemini.terminal, 'antigravity');
  assert.equal(sessions.some((item) => item.activity === 'hijo'), false);
  assert.equal(existsSync(path.join(deps.config.bridge.dataDir, 'sessions.json')), true);
  assert.deepEqual(await readFile(claudeFile), claudeBytes);

  const patched = await api(server.base, `/api/sessions/${encodeURIComponent('claude:abc')}`, {
    method: 'PATCH',
    body: { role: 'JEFE', state: 'working' },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.json.data.session.role, 'JEFE');

  const second = await api(server.base, '/api/sessions?includeDisabled=true');
  assert.equal(second.json.data.sessions.find((item) => item.id === 'claude:abc').role, 'JEFE');
});

test('un payload de sesión incompleto responde 400 y el duplicado 409', async () => {
  const body = sessionBody('ROTA-1');
  delete body.animal;
  const invalid = await api(server.base, '/api/sessions', { method: 'POST', body });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.json.success, false);
  assert.ok(invalid.json.errors.some((error) => error.field === 'animal'));

  const duplicate = await api(server.base, '/api/sessions', { method: 'POST', body: sessionBody('LOCAL-1') });
  assert.equal(duplicate.status, 409);
});

test('la cola se edita, escribe el repo y no reaprueba', async () => {
  const created = await api(server.base, '/api/messages', {
    method: 'POST',
    body: {
      id: 'MSG-1',
      from: 'NEON-ORQ',
      to: 'LOCAL-1',
      title: 'Brief',
      body: 'texto original',
    },
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.data.message.status, 'pending');
  assert.equal(created.json.data.message.dir, 'in');

  const patched = await api(server.base, '/api/messages/MSG-1', {
    method: 'PATCH',
    body: {
      body: 'texto editado',
      note: 'mira esto',
      writeToRepoFirst: true,
      attachments: [
        { path: 'docs/brief.md', content: '# hola', included: true },
        { path: 'docs/skip.md', content: 'no', included: false },
      ],
    },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.json.data.message.body, 'texto editado');

  const approved = await api(server.base, '/api/messages/MSG-1/approve', { method: 'POST', body: {} });
  assert.equal(approved.status, 200);
  assert.equal(approved.json.data.message.status, 'approved');
  assert.equal(approved.json.data.message.delivery.channel, 'wezterm');
  assert.equal(approved.json.data.message.delivery.delivered, false);
  assert.equal(approved.json.data.message.delivery.filesWritten, 1);
  assert.equal(await readFile(path.join(repo, 'docs', 'brief.md'), 'utf8'), '# hola');
  assert.equal(existsSync(path.join(repo, 'docs', 'skip.md')), false);

  const sessions = await api(server.base, '/api/sessions');
  assert.equal(sessions.json.data.sessions.find((item) => item.id === 'LOCAL-1').state, 'working');

  const again = await api(server.base, '/api/messages/MSG-1/approve', { method: 'POST', body: {} });
  assert.equal(again.status, 409);
});

test('aprobar hacia NEON-ORQ deja el paquete en inbox', async () => {
  const created = await api(server.base, '/api/messages', {
    method: 'POST',
    body: {
      id: 'MSG-2',
      from: 'LOCAL-1',
      to: 'NEON-ORQ',
      title: 'Reporte',
      body: 'listo',
      note: 'va el done',
      writeToRepoFirst: true,
      attachments: [
        { path: '.agents/senales/P0-1.done', content: 'ok', included: true },
        { path: 'secreto.txt', content: 'no', included: false },
      ],
    },
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.data.message.dir, 'out');

  const approved = await api(server.base, '/api/messages/MSG-2/approve', { method: 'POST', body: {} });
  assert.equal(approved.status, 200);
  assert.equal(approved.json.data.message.delivery.channel, 'gmail');
  assert.equal(approved.json.data.message.delivery.project, 'repo');
  const inbox = JSON.parse(await readFile(path.join(drive, 'repo', 'inbox', 'MSG-2.json'), 'utf8'));
  assert.equal(inbox.body, 'listo');
  assert.equal(inbox.project, 'repo');
  assert.equal(inbox.note, 'va el done');
  assert.deepEqual(inbox.attachments, [{ path: '.agents/senales/P0-1.done', content: 'ok' }]);
  assert.equal(existsSync(path.join(repo, '.agents', 'senales', 'P0-1.done')), false);
});

test('sin repo destino no escribe y el traversal tampoco', async () => {
  const missing = await api(server.base, '/api/messages', {
    method: 'POST',
    body: { id: 'MSG-MISS', from: 'NEON-ORQ', to: 'MISSING-1', body: 'x', writeToRepoFirst: true },
  });
  assert.equal(missing.status, 201);
  const blocked = await api(server.base, '/api/messages/MSG-MISS/approve', { method: 'POST', body: {} });
  assert.equal(blocked.status, 409);
  const still = await api(server.base, '/api/messages');
  assert.equal(still.json.data.messages.find((item) => item.id === 'MSG-MISS').status, 'pending');

  await writeFile(path.join(drive, 'outbox', 'trav.json'), JSON.stringify({
    id: 'MSG-TRAV',
    from: 'NEON-ORQ',
    to: 'LOCAL-1',
    body: 'mal',
    writeToRepoFirst: true,
    attachments: [{ path: '../outside.txt', content: 'no', included: true }],
  }));
  await ingestOutbox(deps);
  const traversal = await api(server.base, '/api/messages/MSG-TRAV/approve', { method: 'POST', body: {} });
  assert.equal(traversal.status, 400);
  assert.equal(existsSync(path.join(root, 'outside.txt')), false);
  const queued = await api(server.base, '/api/messages');
  assert.equal(queued.json.data.messages.find((item) => item.id === 'MSG-TRAV').status, 'pending');
});

test('devolver y rechazar cambian el estado', async () => {
  await api(server.base, '/api/messages', {
    method: 'POST',
    body: { id: 'MSG-3', from: 'LOCAL-1', to: 'NEON-ORQ', body: 'duda' },
  });
  const returned = await api(server.base, '/api/messages/MSG-3/return', {
    method: 'POST',
    body: { note: 'falta el done' },
  });
  assert.equal(returned.status, 200);
  assert.equal(returned.json.data.message.status, 'returned');
  assert.equal(returned.json.data.message.note, 'falta el done');

  await api(server.base, '/api/messages', {
    method: 'POST',
    body: { id: 'MSG-4', from: 'NEON-ORQ', to: 'LOCAL-1', body: 'no' },
  });
  const rejected = await api(server.base, '/api/messages/MSG-4/reject', { method: 'POST', body: {} });
  assert.equal(rejected.status, 200);
  assert.equal(rejected.json.data.message.status, 'rejected');
  assert.equal(rejected.json.data.message.note, 'Rechazado en aduana.');
  const again = await api(server.base, '/api/messages/MSG-4/reject', { method: 'POST', body: {} });
  assert.equal(again.status, 409);
});

test('el websocket avisa cuando entra un mensaje', async () => {
  const ws = new WebSocket(server.base.replace('http://', 'ws://') + '/ws');
  await new Promise((resolve, reject) => {
    ws.once('message', () => resolve());
    ws.once('error', reject);
  });
  const event = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout ws')), 2000);
    ws.on('message', (buf) => {
      const parsed = JSON.parse(buf.toString());
      if (parsed.type === 'hello') return;
      clearTimeout(timer);
      resolve(parsed);
    });
  });
  const created = await api(server.base, '/api/messages', {
    method: 'POST',
    body: { from: 'LOCAL-1', to: 'NEON-ORQ', body: 'por el socket' },
  });
  const got = await event;
  assert.equal(got.type, 'message.queued');
  assert.equal(got.data.id, created.json.data.message.id);
  ws.close();
});

test('sirve la página y rechaza JSON roto', async () => {
  const page = await fetch(server.base + '/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /ADUANA/);

  const health = await api(server.base, '/health');
  assert.equal(health.status, 200);
  assert.equal(health.json.data.ok, true);

  const broken = await fetch(server.base + '/api/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{',
  });
  assert.equal(broken.status, 400);
  const body = await broken.json();
  assert.equal(body.message, 'JSON inválido');
});
