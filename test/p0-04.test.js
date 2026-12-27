'use strict';

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createDispatcher } from '../src/dispatcher.js';
import { ingestOutbox } from '../helpers/drive-watcher.js';
import { writeIncludedAttachments } from '../helpers/safe-path.js';
import { api, listen, makeDeps, repoRoot } from '../test-helpers/harness.js';

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-p004-'));
  const deps = makeDeps(root, { watcherGraceMs: 0 });
  const server = await listen(deps);
  return {
    root,
    deps,
    base: server.base,
    async close() {
      await server.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

function spawnBody(id, spawn) {
  return {
    id,
    from: 'NEON-ORQ',
    to: 'LOCAL-1',
    kind: 'session.spawn',
    spawn: {
      role: 'EJECUTOR',
      phase: 'P0',
      repo: 'C:\\repo',
      animal: 'frog',
      ...spawn,
    },
  };
}

function memoryStore() {
  const data = { sessions: [] };
  return {
    data,
    read: async () => ({ sessions: data.sessions }),
    update: async (mutator) => {
      const next = await mutator(data);
      data.sessions = next.sessions;
      return next;
    },
  };
}

test('la API rechaza session.spawn con model inexistente, de otro tool o tool desconocido', async () => {
  const fx = await fixture();
  try {
    const missing = await api(fx.base, '/api/messages', {
      method: 'POST',
      body: spawnBody('CMD-BAD-MODEL', { tool: 'OpenCode Go', model: 'opencode-go/no-existe' }),
    });
    assert.equal(missing.status, 400);
    assert.ok(missing.json.errors.some((error) => error.field === 'spawn.model'));

    const crossTool = await api(fx.base, '/api/messages', {
      method: 'POST',
      body: spawnBody('CMD-CROSS-MODEL', { tool: 'OpenCode Go', model: 'grok-4.7-xhigh' }),
    });
    assert.equal(crossTool.status, 400);
    assert.ok(crossTool.json.errors.some((error) => error.field === 'spawn.model'));

    const badTool = await api(fx.base, '/api/messages', {
      method: 'POST',
      body: spawnBody('CMD-BAD-TOOL', { tool: 'Motor Fantasma', model: 'modelo-x' }),
    });
    assert.equal(badTool.status, 400);
    assert.ok(badTool.json.errors.some((error) => error.field === 'spawn.tool'));

    const noModel = await api(fx.base, '/api/messages', {
      method: 'POST',
      body: spawnBody('CMD-NO-MODEL', { tool: 'OpenCode Go' }),
    });
    assert.equal(noModel.status, 400);
    assert.ok(noModel.json.errors.some((error) => error.field === 'spawn.model'));

    const valid = await api(fx.base, '/api/messages', {
      method: 'POST',
      body: spawnBody('CMD-VALID', { tool: 'Grok Build', model: 'grok-4.7-xhigh' }),
    });
    assert.equal(valid.status, 201);
  } finally {
    await fx.close();
  }
});

test('la ingesta desde Drive manda a failed un session.spawn con model inválido', async () => {
  const fx = await fixture();
  try {
    const outbox = path.join(fx.deps.config.bridge.driveDir, 'outbox');
    await mkdir(outbox, { recursive: true });
    const badName = 'cmd-session-cross-tool.json';
    await writeFile(path.join(outbox, badName), JSON.stringify(spawnBody('CMD-DRIVE-CROSS', {
      tool: 'Claude Code',
      model: 'opencode-go/minimax-m4',
    })));

    const ingested = await ingestOutbox(fx.deps);
    assert.equal(ingested.length, 0);
    // P3-11: el archivo debe verse estable en dos lecturas antes de failed/.
    await ingestOutbox(fx.deps);
    assert.equal(existsSync(path.join(fx.deps.config.bridge.driveDir, 'failed', badName)), true);
    const queue = await fx.deps.queue.read();
    assert.equal(queue.messages.some((message) => message.id === 'CMD-DRIVE-CROSS'), false);

    const goodName = 'cmd-session-good.json';
    await writeFile(path.join(outbox, goodName), JSON.stringify(spawnBody('CMD-DRIVE-GOOD', {
      tool: 'Claude Code',
      model: 'claude-sonnet-5-6',
    })));
    const good = await ingestOutbox(fx.deps);
    assert.equal(good.length, 1);
    assert.equal(good[0].id, 'CMD-DRIVE-GOOD');
  } finally {
    await fx.close();
  }
});

test('dispatcher no ejecuta session.spawn inválido y trata Gemini Neon como nube', async () => {
  const calls = [];
  const store = memoryStore();
  const dispatcher = createDispatcher({
    config: { bridge: { dryRun: false, spawnDelayMs: 0 }, smtp: {} },
    sessions: store,
    exec: async (args, options) => {
      calls.push({ args, options });
      return { code: 0, stdout: '777\n', stderr: '', argv: ['wezterm', ...args] };
    },
    sleep: async () => {},
  });

  const invalid = await dispatcher.dispatch({
    id: 'CMD-LAST-BARRIER',
    kind: 'session.spawn',
    to: 'LOCAL-1',
    spawn: {
      tool: 'Grok Build',
      model: 'opencode-go/minimax-m4',
      repo: 'C:\\repo',
      role: 'EJECUTOR',
      phase: 'P0',
      animal: 'dog',
    },
  });
  assert.equal(invalid.delivered, false);
  assert.equal(calls.length, 0);
  assert.equal(store.data.sessions.length, 0);

  const cloud = await dispatcher.dispatch({
    id: 'CMD-NEON',
    kind: 'session.spawn',
    to: 'LOCAL-1',
    phase: 'P0',
    spawn: {
      tool: 'Gemini Neon',
      model: 'gemini-4-neon',
      repo: 'C:\\repo-neon',
      role: 'ORQUESTADOR',
      phase: 'P0',
      animal: 'owl',
      initialPrompt: 'esto no debe ir a WezTerm',
    },
  });

  assert.equal(calls.length, 0);
  assert.equal(cloud.cloud, true);
  assert.equal(cloud.paneId, '');
  assert.equal(cloud.session.enabled, true);
  assert.equal(cloud.session.terminal, 'Nube + Trigger Gmail');
  assert.equal(cloud.session.tool, 'Gemini Neon');
  assert.equal(cloud.session.model, 'gemini-4-neon');
  assert.equal(store.data.sessions.length, 1);
  assert.equal(store.data.sessions[0].paneId, '');
});

test('writeToRepoFirst no escribe fuera del repo con ..\\ en Windows', async () => {
  const fx = await fixture();
  try {
    const repo = path.join(fx.root, 'repo-win');
    await mkdir(repo, { recursive: true });
    const session = await api(fx.base, '/api/sessions', {
      method: 'POST',
      body: {
        id: 'WIN-TRAV',
        tool: 'OpenCode Go',
        model: 'opencode-go/deepseek-v4.1-flash',
        role: 'EJECUTOR',
        phase: 'P0',
        repo,
        terminal: 'WezTerm #1',
        animal: 'frog',
        state: 'waiting',
        activity: 'Prueba traversal',
      },
    });
    assert.equal(session.status, 201);

    const outbox = path.join(fx.deps.config.bridge.driveDir, 'outbox');
    await mkdir(outbox, { recursive: true });
    await writeFile(path.join(outbox, 'trav-win-msg.json'), JSON.stringify({
      id: 'MSG-TRAV-WIN',
      from: 'NEON-ORQ',
      to: 'WIN-TRAV',
      body: 'mal',
      writeToRepoFirst: true,
      attachments: [{ path: '..\\outside-win-api.txt', content: 'no', included: true }],
    }));
    const ingested = await ingestOutbox(fx.deps);
    assert.equal(ingested.length, 1);

    const approved = await api(fx.base, '/api/messages/MSG-TRAV-WIN/approve', { method: 'POST', body: {} });
    assert.equal(approved.status, 400);
    assert.equal(existsSync(path.join(fx.root, 'outside-win-api.txt')), false);
    const queue = await fx.deps.queue.read();
    assert.equal(queue.messages.find((message) => message.id === 'MSG-TRAV-WIN').status, 'pending');
  } finally {
    await fx.close();
  }
});

test('traversal Windows con ..\\ se bloquea al escribir adjuntos en el repo', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-p004-trav-'));
  const repo = path.join(root, 'repo');
  await mkdir(repo, { recursive: true });
  try {
    await assert.rejects(
      () => writeIncludedAttachments(repo, [
        { path: '..\\outside-win.txt', content: 'no', included: true },
      ]),
      /sale del repositorio/,
    );
    assert.equal(existsSync(path.join(root, 'outside-win.txt')), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('la vista previa de Gemini Neon se muestra como sesión nube', async () => {
  const files = ['public/app.js', path.join('public', 'ui', 'shared.js')];
  const sources = await Promise.all(files.map((file) => readFile(path.join(repoRoot, file), 'utf8')));
  const source = sources.join('\n');
  assert.match(source, /# Sesión nube Gemini Neon \(Drive \+ Gmail, no abre WezTerm\)/);
  assert.equal(source.includes('gemini --model'), false);
});
