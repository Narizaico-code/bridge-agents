'use strict';

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadModels, resolveModelEffort, validateSpawnModel } from '../configs/models.js';
import { ingestOutbox } from '../helpers/drive-watcher.js';
import { buildLaunchCmd, TOOLS as UI_TOOLS } from '../public/ui/shared.js';
import {
  buildLaunchCommand,
  createDispatcher,
  supportsLaunchPrompt,
} from '../src/dispatcher.js';
import { TOOLS as SESSION_TOOLS } from '../src/sessions/session.model.js';
import { api, listen, makeDeps } from '../test-helpers/harness.js';

const CURSOR = 'Cursor';
const CLAUDE = 'Claude Code';
const AGY = 'Antigravity CLI';

const ASTRA_MODELS = [
  'gpt-6.3-astra-low',
  'gpt-6.3-astra-medium',
  'gpt-6.3-astra-high',
  'gpt-6.3-astra-xhigh',
  'gpt-6.3-astra-max',
];
const HELIUM_MODELS = [
  'gemini-helium-minimal',
  'gemini-helium-low',
  'gemini-helium-medium',
  'gemini-helium-high',
  'gemini-helium-xhigh',
];
const AGY_CLAUDE_56 = [
  'claude-opus-5-6-high', 'claude-opus-5-6-medium', 'claude-opus-5-6-low',
  'claude-sonnet-5-6-high', 'claude-sonnet-5-6-medium', 'claude-sonnet-5-6-low',
];

function memorySessions(sessions = []) {
  const data = { sessions };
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

function spawnBody(id, spawn) {
  return {
    id,
    from: 'NEON-ORQ',
    to: 'LOCAL-1',
    kind: 'session.spawn',
    spawn: {
      role: 'EJECUTOR',
      phase: 'P2',
      repo: 'C:\\repo',
      animal: 'frog',
      ...spawn,
    },
  };
}

test('catálogo Cursor declara Astra/Helium con 10 modelos y effort fijo vacío', () => {
  const models = loadModels();
  const list = models[CURSOR];
  assert.ok(Array.isArray(list), 'falta la sección Cursor');
  assert.deepEqual(list.map((item) => item.id), [...ASTRA_MODELS, ...HELIUM_MODELS]);
  for (const item of list) {
    assert.deepEqual(item.efforts, [''], item.id);
    assert.equal(item.defaultEffort, '', item.id);
    assert.match(item.label, /^(gpt-6\.3-astra|gemini-helium)-/, item.id);
    assert.equal(item.label.includes(item.id), true, item.id);
  }
  const astraLabels = list.slice(0, ASTRA_MODELS.length).map((item) => item.label);
  assert.deepEqual(astraLabels, [
    'gpt-6.3-astra-low (GPT 6.3 Astra Low)',
    'gpt-6.3-astra-medium (GPT 6.3 Astra Medium)',
    'gpt-6.3-astra-high (GPT 6.3 Astra High)',
    'gpt-6.3-astra-xhigh (GPT 6.3 Astra XHigh)',
    'gpt-6.3-astra-max (GPT 6.3 Astra Max)',
  ]);
  assert.equal(validateSpawnModel(models, CURSOR, 'gpt-6.3-astra-xhigh'), null);
  assert.ok(validateSpawnModel(models, CURSOR, 'gpt-6.3-astra-extra'));
  assert.equal(resolveModelEffort(models, CURSOR, 'gemini-helium-xhigh', '').error, null);
  assert.match(resolveModelEffort(models, CURSOR, 'gemini-helium-high', 'low').error, /no es válido/);
  assert.ok(validateSpawnModel(models, CURSOR, 'claude-sonnet-5-6'));
});

test('Claude Code usa 5.6 sin xhigh/max, conserva haiku 5.5 y elimina 5.5', () => {
  const models = loadModels();
  const ids = models[CLAUDE].map((item) => item.id);
  assert.equal(ids.includes('claude-sonnet-5-5'), false);
  assert.equal(ids.includes('claude-opus-5-5'), false);
  assert.equal(ids.includes('claude-haiku-5-5'), true);
  for (const id of ['claude-sonnet-5-6', 'claude-opus-5-6']) {
    const entry = models[CLAUDE].find((item) => item.id === id);
    assert.ok(entry, `falta ${id}`);
    assert.deepEqual(entry.efforts, ['', 'low', 'medium', 'high'], id);
    assert.equal(entry.defaultEffort, 'high', id);
    assert.equal(entry.efforts.includes('xhigh'), false, id);
    assert.equal(entry.efforts.includes('max'), false, id);
  }
  assert.equal(validateSpawnModel(models, CLAUDE, 'claude-sonnet-5-6'), null);
  assert.equal(validateSpawnModel(models, CLAUDE, 'claude-opus-5-6'), null);
  assert.ok(validateSpawnModel(models, CLAUDE, 'claude-sonnet-5-5'));
  assert.ok(validateSpawnModel(models, CLAUDE, 'claude-opus-5-5'));
  assert.match(resolveModelEffort(models, CLAUDE, 'claude-sonnet-5-6', 'xhigh').error, /no es válido/);
  assert.match(resolveModelEffort(models, CLAUDE, 'claude-opus-5-6', 'max').error, /no es válido/);
  assert.equal(resolveModelEffort(models, CLAUDE, 'claude-sonnet-5-6', '').effort, 'high');
  assert.equal(resolveModelEffort(models, CLAUDE, 'claude-opus-5-6', 'low').effort, 'low');
});

test('Antigravity CLI usa Claude 5.6, agrega helium-minimal y no tiene 5.5 ni hydrogen', () => {
  const models = loadModels();
  const list = models[AGY];
  const ids = list.map((item) => item.id);
  assert.equal(ids.some((id) => /5-5/.test(id)), false);
  for (const id of AGY_CLAUDE_56) {
    const entry = list.find((item) => item.id === id);
    assert.ok(entry, `falta ${id}`);
    assert.deepEqual(entry.efforts, [''], id);
    assert.equal(entry.defaultEffort, '', id);
  }
  for (const level of ['minimal', 'low', 'medium', 'high', 'xhigh']) {
    const id = `gemini-helium-${level}`;
    const entry = list.find((item) => item.id === id);
    assert.ok(entry, `falta ${id}`);
    assert.deepEqual(entry.efforts, [''], id);
    assert.equal(entry.defaultEffort, '', id);
  }
  assert.equal(list[0].id, 'gemini-4-neon-high');
  assert.equal(validateSpawnModel(models, AGY, 'claude-opus-5-6-high'), null);
  assert.equal(validateSpawnModel(models, AGY, 'claude-sonnet-5-6-low'), null);
  assert.ok(validateSpawnModel(models, AGY, 'claude-opus-5-5-high'));
  assert.ok(validateSpawnModel(models, AGY, 'claude-sonnet-5-5-low'));
  for (const [tool, entries] of Object.entries(models)) {
    for (const entry of entries) {
      assert.doesNotMatch(String(entry.id), /hydrogen/i, `${tool}/${entry.id}`);
    }
  }
});

test('comando Cursor usa cursor-agent (nunca agent) con --model y prompt posicional', () => {
  assert.ok(SESSION_TOOLS.includes(CURSOR));
  assert.ok(UI_TOOLS.includes(CURSOR));
  assert.equal(supportsLaunchPrompt(CURSOR), true);

  const plain = buildLaunchCommand(CURSOR, 'gpt-6.3-astra-high', '');
  assert.deepEqual(plain, ['cursor-agent', '--model', 'gpt-6.3-astra-high', '--force']);
  assert.equal(plain[0], 'cursor-agent');
  assert.equal(plain.includes('agent'), false);
  assert.equal(plain.includes('-m'), false);

  const withPrompt = buildLaunchCommand(CURSOR, 'gemini-helium-minimal', '', 'a\nb');
  assert.deepEqual(withPrompt, [
    'cursor-agent', '--model', 'gemini-helium-minimal', '--force', 'a b',
  ]);
  assert.equal(buildLaunchCmd(CURSOR, 'gpt-6.3-astra-high'), 'cursor-agent --model gpt-6.3-astra-high --force');
  assert.equal(
    buildLaunchCmd(CURSOR, 'gpt-6.3-astra-max', '', 'arranca'),
    'cursor-agent --model gpt-6.3-astra-max --force "arranca"',
  );
  assert.equal(buildLaunchCmd(CURSOR, 'gemini-helium-xhigh').split(' ')[0], 'cursor-agent');
});

test('session.spawn Cursor con prompt de 32k lo pasa íntegro por brief y no usa send-text', async () => {
  const repo = await mkdtemp(path.join(os.tmpdir(), 'bridge-cursor-'));
  try {
    const calls = [];
    const dispatcher = createDispatcher({
      config: { bridge: { dryRun: false, spawnDelayMs: 0, enterDelayMs: 0 }, smtp: {} },
      sessions: memorySessions(),
      exec: async (args) => {
        calls.push(args);
        return { code: 0, stdout: args[1] === 'spawn' ? '88\n' : '', stderr: '', argv: ['wezterm', ...args] };
      },
      execRaw: async () => ({ code: 0 }),
      sleep: async () => {},
    });
    const initialPrompt = `Objetivo "A" al 100%\n${'x'.repeat(32000)}`;
    const plan = await dispatcher.dispatch({
      id: 'CMD-CUR',
      kind: 'session.spawn',
      to: 'ADUANA',
      spawn: {
        id: 'CMD-CUR',
        tool: CURSOR,
        model: 'gpt-6.3-astra-xhigh',
        repo,
        initialPrompt,
      },
    });
    dispatcher.stop();
    const spawnArgs = calls.find((args) => args[1] === 'spawn');
    const start = spawnArgs.indexOf('cursor-agent');
    assert.ok(start >= 0, JSON.stringify(spawnArgs));
    assert.equal(spawnArgs.includes('agent'), false);
    assert.deepEqual(spawnArgs.slice(start, start + 4), [
      'cursor-agent', '--model', 'gpt-6.3-astra-xhigh', '--force',
    ]);
    assert.match(spawnArgs.at(-1), /^Lee el brief completo en docs\/briefs\/CMD-CUR-/);
    assert.equal(plan.initialPromptSent, true);
    assert.equal(plan.initialPromptMode, 'file');
    assert.match(plan.initialPromptBrief, /^docs\/briefs\/CMD-CUR-.+\.md$/);
    const brief = await readFile(path.join(repo, plan.initialPromptBrief), 'utf8');
    assert.ok(brief.includes(initialPrompt));
    assert.equal(calls.some((args) => args[1] === 'send-text'), false);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test('API y outbox validan session.spawn con tool Cursor', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-p404-'));
  const deps = makeDeps(root, { watcherGraceMs: 0 });
  const server = await listen(deps);
  try {
    const created = await api(server.base, '/api/messages', {
      method: 'POST',
      body: spawnBody('CMD-CUR-API', {
        tool: CURSOR, model: 'gpt-6.3-astra-high',
      }),
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    assert.equal(created.json.data.message.spawn.tool, CURSOR);
    assert.equal(created.json.data.message.spawn.effort, '');

    const cross = await api(server.base, '/api/messages', {
      method: 'POST',
      body: spawnBody('CMD-CUR-CROSS', { tool: CURSOR, model: 'claude-sonnet-5-6' }),
    });
    assert.equal(cross.status, 400);
    assert.ok(cross.json.errors.some((error) => error.field === 'spawn.model'));

    const badEffort = await api(server.base, '/api/messages', {
      method: 'POST',
      body: spawnBody('CMD-CUR-EFFORT', {
        tool: CURSOR, model: 'gemini-helium-high', effort: 'low',
      }),
    });
    assert.equal(badEffort.status, 400);
    assert.ok(badEffort.json.errors.some((error) => error.field === 'spawn.effort'));

    const session = await api(server.base, '/api/sessions', {
      method: 'POST',
      body: {
        id: 'CUR-SES',
        tool: CURSOR,
        model: 'gemini-helium-xhigh',
        role: 'EJECUTOR',
        phase: 'P2',
        repo: root,
        terminal: 'WezTerm',
        animal: 'owl',
        state: 'idle',
        activity: 'Prueba Cursor',
      },
    });
    assert.equal(session.status, 201, JSON.stringify(session.json));

    const outbox = path.join(deps.config.bridge.driveDir, 'outbox');
    await mkdir(outbox, { recursive: true });
    await writeFile(path.join(outbox, 'cmd-session-cursor.json'), JSON.stringify({
      id: 'CMD-CUR-OUT',
      from: 'NEON-ORQ',
      to: 'ADUANA',
      kind: 'session.spawn',
      project: 'alfa',
      spawn: {
        tool: CURSOR, model: 'gemini-helium-xhigh',
        role: 'EJECUTOR', phase: 'P2', repo: root, animal: 'frog',
      },
    }));
    const ingested = await ingestOutbox(deps);
    assert.equal(ingested.length, 1);
    assert.equal(ingested[0].id, 'CMD-CUR-OUT');
    assert.equal(ingested[0].spawn.tool, CURSOR);
    assert.equal(ingested[0].spawn.model, 'gemini-helium-xhigh');
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
