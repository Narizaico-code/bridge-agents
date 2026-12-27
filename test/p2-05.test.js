'use strict';

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ingestOutbox } from '../helpers/drive-watcher.js';
import { projectBuckets } from '../helpers/project.js';
import { createDispatcher } from '../src/dispatcher.js';
import { api, listen, makeDeps } from '../test-helpers/harness.js';

async function driveFixture(extra = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-p205-'));
  const deps = makeDeps(root, { watcherGraceMs: 0, ...extra });
  const drive = deps.config.bridge.driveDir;
  await mkdir(path.join(drive, 'outbox'), { recursive: true });
  return {
    root,
    deps,
    drive,
    async drop() {
      await rm(root, { recursive: true, force: true });
    },
  };
}

function payload(id, extra = {}) {
  return JSON.stringify({ id, from: 'NEON-ORQ', to: 'LOCAL-1', body: `cuerpo ${id}`, ...extra });
}

test('ingesta y salida por <proyecto>/outbox, failed y rotación sin tocar reservadas', async () => {
  const fx = await driveFixture({ archiveMaxFiles: 2 });
  try {
    const alfa = projectBuckets(fx.drive, 'alfa');
    await mkdir(alfa.outbox, { recursive: true });
    await mkdir(alfa.ingested, { recursive: true });
    for (let index = 1; index <= 5; index += 1) {
      await writeFile(path.join(alfa.ingested, `viejo-${index}.json`), '{}');
    }
    await writeFile(path.join(alfa.outbox, 'MSG-ALFA.json'), payload('MSG-ALFA'));
    await writeFile(path.join(alfa.outbox, 'roto.json'), '{');
    await writeFile(path.join(fx.drive, 'outbox', 'MSG-RAIZ.json'), payload('MSG-RAIZ'));

    // Un project inválido escrito en la raíz debe fallar sin crear rutas fuera.
    await writeFile(
      path.join(fx.drive, 'outbox', 'MSG-ESCAPE.json'),
      payload('MSG-ESCAPE', { project: '../escape' }),
    );

    // Las carpetas reservadas nunca se vigilan como proyectos.
    await mkdir(path.join(fx.drive, 'failed', 'outbox'), { recursive: true });
    await writeFile(path.join(fx.drive, 'failed', 'outbox', 'MSG-RESERVED.json'), payload('MSG-RESERVED'));

    const ingested = await ingestOutbox(fx.deps);
    // P3-11: roto/MSG-ESCAPE necesitan dos lecturas estables para failed/.
    await ingestOutbox(fx.deps);
    const ids = ingested.map((item) => item.id).sort();
    assert.deepEqual(ids, ['MSG-ALFA', 'MSG-RAIZ']);

    const alfaMessage = ingested.find((item) => item.id === 'MSG-ALFA');
    assert.equal(alfaMessage.project, 'alfa');
    assert.equal(existsSync(path.join(alfa.ingested, 'MSG-ALFA.json')), true);
    assert.equal(existsSync(path.join(alfa.failed, 'roto.json')), true);
    assert.equal(existsSync(path.join(fx.drive, 'ingested', 'MSG-RAIZ.json')), true);
    assert.equal(existsSync(path.join(fx.drive, 'failed', 'MSG-ESCAPE.json')), true);
    assert.equal(existsSync(path.join(fx.root, 'escape')), false);
    assert.equal(existsSync(path.join(fx.drive, 'failed', 'MSG-RESERVED.json')), false);

    const stored = await fx.deps.queue.read();
    assert.equal(stored.messages.some((item) => item.id === 'MSG-RESERVED'), false);
    assert.equal(stored.messages.some((item) => item.id === 'MSG-ESCAPE'), false);
    assert.equal((await readdir(alfa.ingested)).length, 2);
    // roto.json + roto.json.error.json (P3-11)
    assert.equal((await readdir(alfa.failed)).length, 2);
  } finally {
    await fx.drop();
  }
});

test('project inválido se bloquea en la API y el válido crea las cuatro carpetas', async () => {
  const fx = await driveFixture();
  const server = await listen(fx.deps);
  try {
    const blocked = await api(server.base, '/api/messages', {
      method: 'POST',
      body: { id: 'MSG-BAD', from: 'NEON-ORQ', to: 'NEON-ORQ', body: 'x', project: '../escape' },
    });
    assert.equal(blocked.status, 400);
    assert.ok(blocked.json.errors.some((error) => error.field === 'project'));

    const created = await api(server.base, '/api/messages', {
      method: 'POST',
      body: { id: 'MSG-PROJ', from: 'NEON-ORQ', to: 'NEON-ORQ', body: 'ok', project: 'alfa' },
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.data.message.project, 'alfa');
    const approved = await api(server.base, '/api/messages/MSG-PROJ/approve', { method: 'POST', body: {} });
    assert.equal(approved.status, 200);
    assert.equal(approved.json.data.message.delivery.project, 'alfa');
    const buckets = projectBuckets(fx.drive, 'alfa');
    for (const bucket of [buckets.outbox, buckets.inbox, buckets.ingested, buckets.failed]) {
      assert.equal(existsSync(bucket), true, bucket);
    }
    const inbox = JSON.parse(await readFile(path.join(buckets.inbox, 'MSG-PROJ.json'), 'utf8'));
    assert.equal(inbox.project, 'alfa');

    // Sin project explícito se deriva del repo de la sesión origen.
    const repo = path.join(fx.root, 'proyecto-derivado');
    await mkdir(repo, { recursive: true });
    await api(server.base, '/api/sessions', {
      method: 'POST',
      body: {
        id: 'SRC-1',
        tool: 'OpenCode Go',
        model: 'opencode-go/deepseek-v4.1-flash',
        role: 'EJECUTOR',
        phase: 'P2',
        repo,
        terminal: 'WezTerm #1',
        animal: 'frog',
        state: 'waiting',
        activity: 'origen',
      },
    });
    await api(server.base, '/api/messages', {
      method: 'POST',
      body: { id: 'MSG-DER', from: 'SRC-1', to: 'NEON-ORQ', body: 'derivado' },
    });
    const derived = await api(server.base, '/api/messages/MSG-DER/approve', { method: 'POST', body: {} });
    assert.equal(derived.status, 200);
    assert.equal(derived.json.data.message.delivery.project, 'proyecto-derivado');
    assert.equal(
      existsSync(path.join(fx.drive, 'proyecto-derivado', 'inbox', 'MSG-DER.json')),
      true,
    );
  } finally {
    await server.close();
    await fx.drop();
  }
});

test('el ping SMTP hacia NEON incluye el proyecto y usa su inbox', async () => {
  const fx = await driveFixture();
  const server = await listen(fx.deps);
  try {
    fx.deps.config.bridge.dryRun = false;
    fx.deps.config.smtp = {
      host: 'smtp.test', port: 587, user: 'bridge@test', pass: 'x', to: 'neon@test', tag: 'T', secure: false,
    };
    const mails = [];
    fx.deps.dispatcher = createDispatcher({
      config: fx.deps.config,
      sessions: fx.deps.sessions,
      hub: fx.deps.hub,
      exec: async () => ({ code: 0, stdout: '', stderr: '', argv: [] }),
      sendMail: async (options) => {
        mails.push(options);
        return { delivered: true };
      },
      sleep: async () => {},
    });
    await api(server.base, '/api/messages', {
      method: 'POST',
      body: { id: 'MSG-MAIL', from: 'NEON-ORQ', to: 'NEON-ORQ', project: 'alfa', body: 'listo' },
    });
    const approved = await api(server.base, '/api/messages/MSG-MAIL/approve', { method: 'POST', body: {} });
    assert.equal(approved.status, 200);
    assert.equal(mails.length, 1);
    assert.equal(mails[0].subject, '[T] alfa/MSG-MAIL');
    assert.match(mails[0].text, /\[alfa\]/);
    assert.equal(existsSync(path.join(fx.drive, 'alfa', 'inbox', 'MSG-MAIL.json')), true);
  } finally {
    await server.close();
    await fx.drop();
  }
});


test('POST approve devuelve backend/error y el validador acepta initialPrompt de 32000', async () => {
  const fx = await driveFixture();
  const server = await listen(fx.deps);
  try {
    const tooLong = await api(server.base, '/api/messages', {
      method: 'POST',
      body: {
        id: 'CMD-LARGO',
        from: 'NEON-ORQ',
        to: 'ADUANA',
        kind: 'session.spawn',
        spawn: {
          tool: 'Grok Build',
          model: 'grok-4.7-xhigh',
          role: 'EJECUTOR',
          phase: 'P2',
          repo: 'C:\\repo',
          animal: 'fox',
          initialPrompt: 'x'.repeat(32001),
        },
      },
    });
    assert.equal(tooLong.status, 400);
    assert.ok(tooLong.json.errors.some((error) => error.field === 'spawn.initialPrompt'));

    const exact = await api(server.base, '/api/messages', {
      method: 'POST',
      body: {
        id: 'CMD-EXACTO',
        from: 'NEON-ORQ',
        to: 'ADUANA',
        kind: 'session.spawn',
        spawn: {
          tool: 'OpenCode Go',
          model: 'opencode-go/deepseek-v4.1-flash',
          role: 'EJECUTOR',
          phase: 'P2',
          repo: 'C:\\repo',
          animal: 'frog',
          effort: 'max',
          initialPrompt: 'x'.repeat(32000),
        },
      },
    });
    assert.equal(exact.status, 201);
    assert.equal(exact.json.data.message.spawn.initialPrompt.length, 32000);
    assert.equal(exact.json.data.message.spawn.effort, 'max');

    const recorded = [];
    fx.deps.dispatcher = createDispatcher({
      config: fx.deps.config,
      sessions: fx.deps.sessions,
      hub: fx.deps.hub,
      exec: async () => {
        const error = new Error('spawn wezterm ENOENT');
        error.code = 'ENOENT';
        throw error;
      },
      execRaw: async (program) => {
        if (program === 'wt.exe') return { code: 0 };
        const error = new Error('ENOENT');
        error.code = 'ENOENT';
        throw error;
      },
      sleep: async () => {},
    });
    fx.deps.statusPublisher = {
      recordDispatch: async (message, plan) => recorded.push({ message, plan }),
    };

    const approved = await api(server.base, '/api/messages/CMD-EXACTO/approve', { method: 'POST', body: {} });
    assert.equal(approved.status, 200);
    const delivery = approved.json.data.message.delivery;
    assert.equal(delivery.backend, 'wt');
    assert.equal(delivery.error, '');
    assert.equal(delivery.delivered, true);
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0].plan.backend, 'wt');
  } finally {
    await server.close();
    await fx.drop();
  }
});

test('approve devuelve el error exacto cuando ninguna terminal responde', async () => {
  const fx = await driveFixture();
  const server = await listen(fx.deps);
  try {
    await api(server.base, '/api/messages', {
      method: 'POST',
      body: {
        id: 'CMD-SIN',
        from: 'NEON-ORQ',
        to: 'ADUANA',
        kind: 'session.spawn',
        spawn: {
          tool: 'Grok Build',
          model: 'grok-4.7',
          role: 'EJECUTOR',
          phase: 'P2',
          repo: 'C:\\repo',
          animal: 'fox',
        },
      },
    });
    fx.deps.dispatcher = createDispatcher({
      config: fx.deps.config,
      sessions: fx.deps.sessions,
      hub: fx.deps.hub,
      exec: async () => {
        throw new Error('sin wezterm');
      },
      execRaw: async () => {
        throw new Error('sin terminal');
      },
      sleep: async () => {},
    });
    const approved = await api(server.base, '/api/messages/CMD-SIN/approve', { method: 'POST', body: {} });
    assert.equal(approved.status, 200);
    assert.equal(approved.json.data.message.delivery.delivered, false);
    assert.equal(approved.json.data.message.delivery.backend, 'none');
    assert.equal(approved.json.data.message.delivery.error, 'sin terminal');
  } finally {
    await server.close();
    await fx.drop();
  }
});

