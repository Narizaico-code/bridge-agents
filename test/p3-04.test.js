'use strict';

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { buildLaunchCommand, createDispatcher } from '../src/dispatcher.js';
import { buildLaunchCmd } from '../public/ui/shared.js';
import { enterDelayMs, sendText } from '../src/wezterm.js';

function memorySessions() {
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

function claudeSpawn(extra = {}) {
  return {
    id: 'CMD-CLAUDE',
    kind: 'session.spawn',
    to: 'ADUANA',
    spawn: {
      id: 'CMD-CLAUDE',
      tool: 'Claude Code',
      model: 'claude-sonnet-5-6',
      role: 'EJECUTOR',
      phase: 'P2',
      repo: 'C:\\repo',
      animal: 'owl',
      initialPrompt: 'arranca el lote',
      ...extra,
    },
  };
}

test('buildLaunchCommand de Claude Code pasa el prompt posicional sin -p', () => {
  assert.deepEqual(
    buildLaunchCommand('Claude Code', 'claude-sonnet-5-6', '', 'arranca'),
    ['claude', '--model', 'claude-sonnet-5-6', 'arranca'],
  );
  assert.deepEqual(
    buildLaunchCommand('Claude Code', 'claude-sonnet-5-6'),
    ['claude', '--model', 'claude-sonnet-5-6'],
  );
  const withPrompt = buildLaunchCommand('Claude Code', 'claude-sonnet-5-6', '', 'a\nb');
  assert.equal(withPrompt.includes('-p'), false);
  assert.equal(withPrompt.at(-1), 'a b');
  assert.equal(buildLaunchCmd('Claude Code', 'claude-sonnet-5-6', '', 'arranca'), 'claude --model claude-sonnet-5-6 arranca');
});

test('session.spawn Claude Code inline arranca con el prompt y sin send-text', async () => {
  const store = memorySessions();
  const calls = [];
  const dispatcher = createDispatcher({
    config: { bridge: { dryRun: false, spawnDelayMs: 0, includeBridgeContext: false }, smtp: {} },
    sessions: store,
    exec: async (args) => {
      calls.push(args);
      return { code: 0, stdout: args[1] === 'spawn' ? '5151\n' : '', argv: ['wezterm', ...args] };
    },
    execRaw: async () => ({ code: 0 }),
    sleep: async () => {},
  });

  const plan = await dispatcher.dispatch(claudeSpawn());
  assert.equal(plan.initialPromptSent, true);
  assert.equal(plan.initialPromptMode, 'inline');
  assert.equal(plan.paneId, '5151');
  assert.match(plan.command, /claude --model claude-sonnet-5-6 "arranca el lote"/);

  const spawnArgs = calls.find((args) => args[1] === 'spawn');
  assert.deepEqual(spawnArgs.slice(-4), ['claude', '--model', 'claude-sonnet-5-6', 'arranca el lote']);
  assert.equal(spawnArgs.includes('-p'), false);
  assert.equal(calls.some((args) => args[1] === 'send-text'), false);
});

test('session.spawn Claude Code con prompt multilínea escribe brief y no duplica send-text', async () => {
  const repo = await mkdtemp(path.join(os.tmpdir(), 'bridge-claude-brief-'));
  try {
    const calls = [];
    const dispatcher = createDispatcher({
      config: { bridge: { dryRun: false, spawnDelayMs: 0, includeBridgeContext: false }, smtp: {} },
      sessions: memorySessions(),
      exec: async (args) => {
        calls.push(args);
        return { code: 0, stdout: args[1] === 'spawn' ? '6262\n' : '', argv: ['wezterm', ...args] };
      },
      execRaw: async () => ({ code: 0 }),
      sleep: async () => {},
    });

    const prompt = 'Objetivo: corregir.\n\nPasos:\n1. Leer\n2. Aplicar';
    const plan = await dispatcher.dispatch(claudeSpawn({ repo, initialPrompt: prompt }));
    assert.equal(plan.initialPromptSent, true);
    assert.equal(plan.initialPromptMode, 'file');
    assert.match(plan.initialPromptBrief, /^docs\/briefs\/CMD-CLAUDE-.+\.md$/);
    assert.equal(existsSync(path.join(repo, plan.initialPromptBrief)), true);
    assert.equal((await readFile(path.join(repo, plan.initialPromptBrief), 'utf8')).trim(), prompt);
    assert.match(plan.command, /claude --model claude-sonnet-5-6 "Lee el brief completo en docs\/briefs\//);

    const spawnArgs = calls.find((args) => args[1] === 'spawn');
    assert.deepEqual(spawnArgs.slice(-4, -1), ['claude', '--model', 'claude-sonnet-5-6']);
    assert.match(spawnArgs.at(-1), /^Lee el brief completo en docs\/briefs\//);
    assert.equal(spawnArgs.includes('-p'), false);
    assert.equal(spawnArgs.some((arg) => arg.includes('\n')), false);
    assert.equal(calls.some((args) => args[1] === 'send-text'), false);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test('sendText envía el texto limpio, espera y dispara el Enter explícito', async () => {
  const events = [];
  const args = ['cli', 'send-text', '--pane-id', '99', '--no-paste'];
  const sent = await sendText('99', 'hola TUI\n', {
    dryRun: false,
    enterDelayMs: 40,
    sleep: async (ms) => events.push(`sleep:${ms}`),
    runWez: async (received, options) => {
      events.push({ args: received, input: options.input, dryRun: options.dryRun });
      return { code: 0, argv: ['wezterm', ...received] };
    },
  });

  assert.deepEqual(events, [
    { args, input: 'hola TUI', dryRun: false },
    'sleep:40',
    { args, input: '\r', dryRun: false },
  ]);
  assert.equal(sent.input, 'hola TUI');
  assert.equal(sent.enterInput, '\r');
  assert.equal(sent.delayMs, 40);
  assert.equal(sent.calls.length, 2);
});

test('enterDelayMs usa 250 ms por defecto y respeta BRIDGE_ENTER_DELAY_MS', () => {
  const previous = process.env.BRIDGE_ENTER_DELAY_MS;
  try {
    delete process.env.BRIDGE_ENTER_DELAY_MS;
    assert.equal(enterDelayMs(), 250);
    process.env.BRIDGE_ENTER_DELAY_MS = '0';
    assert.equal(enterDelayMs(), 0);
    assert.equal(enterDelayMs({ enterDelayMs: 15 }), 15);
  } finally {
    if (previous === undefined) delete process.env.BRIDGE_ENTER_DELAY_MS;
    else process.env.BRIDGE_ENTER_DELAY_MS = previous;
  }
});
