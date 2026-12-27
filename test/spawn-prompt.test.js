'use strict';

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  INITIAL_PROMPT_FILE_LIMIT,
  createDispatcher,
  prepareLaunchPrompt,
  promptNeedsBrief,
} from '../src/dispatcher.js';
import {
  latestPaneForCwd,
  openTerminal,
  parsePaneList,
  terminalLabel,
} from '../src/wezterm.js';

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

function openCodeSpawn(extra = {}) {
  return {
    id: 'CMD-PANE',
    kind: 'session.spawn',
    to: 'ADUANA',
    spawn: {
      id: 'CMD-PANE',
      tool: 'OpenCode Go',
      model: 'opencode-go/deepseek-v4.1-flash',
      role: 'EJECUTOR',
      phase: 'P2',
      repo: 'C:\\repo',
      animal: 'frog',
      initialPrompt: 'arranca',
      ...extra,
    },
  };
}

test('prompt corto va inline y multilínea o largo se detecta como brief', () => {
  assert.equal(promptNeedsBrief('arranca el lote'), false);
  assert.equal(promptNeedsBrief('linea 1\nlinea 2'), true);
  assert.equal(promptNeedsBrief('dime "hola"'), true);
  assert.equal(promptNeedsBrief('revisa el 100% de tests'), true);
  assert.equal(promptNeedsBrief('x'.repeat(INITIAL_PROMPT_FILE_LIMIT + 1)), true);
});

test('prepareLaunchPrompt escribe docs/briefs y devuelve una instrucción corta', async () => {
  const repo = await mkdtemp(path.join(os.tmpdir(), 'bridge-brief-'));
  try {
    const prompt = 'Objetivo: revisar el lote.\n\nPasos:\n1. Leer tests\n2. Corregir';
    const prepared = await prepareLaunchPrompt({ prompt, repo, sessionId: 'CMD:1' });
    assert.equal(prepared.mode, 'file');
    assert.match(prepared.text, /^Lee el brief completo en docs\/briefs\/CMD-1-.+\.md y ejecútalo\.$/);
    assert.equal(existsSync(path.join(repo, prepared.briefPath)), true);
    assert.equal((await readFile(path.join(repo, prepared.briefPath), 'utf8')).trim(), prompt);

    const short = await prepareLaunchPrompt({ prompt: 'arranca', repo, sessionId: 'CMD-1' });
    assert.deepEqual(short, { text: 'arranca', mode: 'inline' });
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test('latestPaneForCwd normaliza file:// y elige el pane_id más reciente', () => {
  const list = JSON.stringify([
    { pane_id: 3, cwd: 'file:///C:/Repo/' },
    { pane_id: 7, cwd: 'c:\\repo' },
    { pane_id: 9, cwd: 'file:///C:/otro/' },
    { pane_id: 8, cwd: 'file:///C:/Repo/sub/' },
  ]);
  assert.equal(parsePaneList(list).length, 4);
  assert.equal(latestPaneForCwd(list, 'C:\\repo'), '7');
  assert.equal(latestPaneForCwd('no-json', 'C:\\repo'), '');
  assert.equal(terminalLabel('wezterm-start', '7'), 'pane:7');
  assert.equal(terminalLabel('wezterm', '7'), 'wezterm:pane:7');
});

test('openTerminal captura el paneId tras wezterm start con cli list', async () => {
  const list = JSON.stringify([
    { pane_id: 10, cwd: 'file:///C:/repo/' },
    { pane_id: 12, cwd: 'file:///C:/repo/' },
  ]);
  const result = await openTerminal({
    repo: 'C:\\repo',
    command: ['opencode', 'mini', '--prompt', 'arranca'],
    sleep: async () => {},
    captureDelay: 0,
    runWez: async (args) => {
      if (args[1] === 'spawn') throw new Error('failed to connect to the mux server');
      if (args[0] === 'cli' && args[1] === 'list') {
        assert.deepEqual(args, ['cli', 'list', '--format', 'json']);
        return { code: 0, stdout: list, stderr: '', argv: ['wezterm', ...args] };
      }
      throw new Error(`llamada inesperada: ${args.join(' ')}`);
    },
    runRaw: async (program, args) => {
      assert.equal(program, 'wezterm');
      assert.equal(args[0], 'start');
      return { code: 0 };
    },
  });
  assert.equal(result.backend, 'wezterm-start');
  assert.equal(result.paneId, '12');
  assert.equal(result.paneCaptured, true);
  assert.match(result.commandText, /--prompt arranca/);
});

test('session.spawn por wezterm start guarda pane:<id> y message.send lo reutiliza', async () => {
  const store = memorySessions();
  const calls = [];
  const list = JSON.stringify([{ pane_id: 31, cwd: 'C:\\repo' }]);
  const dispatcher = createDispatcher({
    config: { bridge: { dryRun: false, spawnDelayMs: 0 }, smtp: {} },
    sessions: store,
    exec: async (args, options) => {
      calls.push({ args, options });
      if (args[1] === 'spawn') throw new Error('failed to connect to the mux server');
      if (args[1] === 'list') return { code: 0, stdout: list, stderr: '', argv: ['wezterm', ...args] };
      return { code: 0, stdout: '', stderr: '', argv: ['wezterm', ...args] };
    },
    execRaw: async (program, args) => {
      calls.push({ args: [program, ...args], options: {} });
      return { code: 0 };
    },
    sleep: async () => {},
  });

  const plan = await dispatcher.dispatch(openCodeSpawn());
  assert.equal(plan.backend, 'wezterm-start');
  assert.equal(plan.paneId, '31');
  assert.equal(plan.paneCaptured, true);
  assert.equal(plan.initialPromptSent, true);
  assert.equal(plan.initialPromptMode, 'inline-fallback');
  assert.equal(plan.session.paneId, '31');
  assert.equal(plan.session.terminal, 'pane:31');
  assert.equal(store.data.sessions[0].terminal, 'pane:31');

  const spawnCall = calls.find((call) => call.args[0] === 'cli' && call.args[1] === 'spawn');
  assert.deepEqual(spawnCall.args.slice(-4, -1), ['--model', 'opencode-go/deepseek-v4.1-flash', '--prompt']);
  assert.match(spawnCall.args.at(-1), /^arranca/);
  const startCall = calls.find((call) => call.args[0] === 'wezterm' && call.args[1] === 'start');
  assert.deepEqual(startCall.args.slice(-2, -1), ['--prompt']);
  assert.match(startCall.args.at(-1), /^arranca/);

  const sent = await dispatcher.dispatch({ id: 'MSG-SIGUE', to: 'CMD-PANE', body: 'sigue con el lote' });
  assert.equal(sent.delivered, true);
  const textCall = calls.find((call) => call.args[1] === 'send-text');
  assert.deepEqual(textCall.args, ['cli', 'send-text', '--pane-id', '31', '--no-paste']);
  assert.match(textCall.options.input, /sigue con el lote/);
});

test('session.spawn OpenCode con prompt multilínea pasa un --prompt corto al brief', async () => {
  const repo = await mkdtemp(path.join(os.tmpdir(), 'bridge-spawn-brief-'));
  try {
    const store = memorySessions();
    const calls = [];
    const dispatcher = createDispatcher({
      config: { bridge: { dryRun: false, spawnDelayMs: 0 }, smtp: {} },
      sessions: store,
      exec: async (args) => {
        calls.push(args);
        return { code: 0, stdout: args[1] === 'spawn' ? '4242\n' : '', stderr: '', argv: ['wezterm', ...args] };
      },
      execRaw: async () => ({ code: 0 }),
      sleep: async () => {},
    });

    const plan = await dispatcher.dispatch(openCodeSpawn({
      repo,
      initialPrompt: 'Objetivo: corregir.\n\nPasos:\n1. Leer\n2. Aplicar',
    }));
    assert.equal(plan.initialPromptMode, 'file');
    assert.match(plan.initialPromptBrief, /^docs\/briefs\/CMD-PANE-.+\.md$/);
    assert.equal(existsSync(path.join(repo, plan.initialPromptBrief)), true);
    assert.match(plan.command, /--prompt "Lee el brief completo en docs\/briefs\/CMD-PANE-.+\.md y ejecútalo\."/);

    const spawnArgs = calls.find((args) => args[1] === 'spawn');
    const promptIndex = spawnArgs.indexOf('--prompt');
    assert.ok(promptIndex > 0);
    assert.match(spawnArgs[promptIndex + 1], /^Lee el brief completo en docs\/briefs\//);
    assert.equal(spawnArgs.some((arg) => arg.includes('\n')), false);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});
