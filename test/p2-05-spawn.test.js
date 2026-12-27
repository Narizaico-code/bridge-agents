'use strict';

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDispatcher } from '../src/dispatcher.js';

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

test('session.spawn con effort usa opencode mini y sufijo #effort; cae a wezterm start, wt o powershell', async () => {
  const store = memorySessions();
  const base = {
    id: 'CMD-FB',
    kind: 'session.spawn',
    to: 'ADUANA',
    spawn: {
      tool: 'OpenCode Go',
      model: 'opencode-go/deepseek-v4.1-flash',
      role: 'EJECUTOR',
      phase: 'P2',
      repo: 'C:\\repo',
      animal: 'frog',
      effort: 'max',
      initialPrompt: 'arranca',
    },
  };
  const okWez = async (args) => {
    if (args[1] === 'spawn') {
      assert.ok(args.includes('mini'));
      assert.equal(args.includes('--variant'), false);
      assert.equal(args[args.indexOf('--model') + 1], 'opencode-go/deepseek-v4.1-flash#max');
      const tail = args.slice(args.indexOf('--') + 1);
      assert.deepEqual(tail.slice(0, -1), [
        'cmd.exe', '/k', 'opencode', 'mini', '--model', 'opencode-go/deepseek-v4.1-flash#max',
        '--prompt',
      ]);
      assert.match(tail.at(-1), /^arranca/);
      assert.match(tail.at(-1), /\[BRIDGE-AGENTES \|/);
      assert.equal(args.some((arg) => arg.includes("'")), false);
      return { code: 0, stdout: '4242\n', stderr: '', argv: ['wezterm', ...args] };
    }
    return { code: 0, stdout: '', stderr: '', argv: ['wezterm', ...args] };
  };
  const direct = createDispatcher({
    config: { bridge: { dryRun: false, spawnDelayMs: 0 }, smtp: {} },
    sessions: store,
    exec: okWez,
    execRaw: async () => ({ code: 0 }),
    sleep: async () => {},
  });
  const launched = await direct.dispatch(base);
  assert.equal(launched.backend, 'wezterm');
  assert.equal(launched.paneId, '4242');
  assert.equal(launched.delivered, true);
  assert.equal(launched.initialPromptSent, true);
  assert.equal(launched.session.effort, 'max');
  assert.match(launched.session.activity, /effort: max/);
  assert.equal(launched.command.includes('--variant'), false);
  assert.match(launched.command, /opencode mini --model opencode-go\/deepseek-v4\.1-flash#max/);

  const missing = () => {
    const error = new Error('spawn wezterm ENOENT');
    error.code = 'ENOENT';
    return error;
  };
  const wt = createDispatcher({
    config: { bridge: { dryRun: false, spawnDelayMs: 0 }, smtp: {} },
    sessions: memorySessions(),
    exec: async () => {
      throw missing();
    },
    execRaw: async (program, args) => {
      if (program === 'wezterm') throw missing();
      assert.equal(program, 'wt.exe');
      const tail = args.slice(2);
      assert.deepEqual(tail.slice(0, -1), [
        'cmd.exe', '/k', 'opencode', 'mini', '--model', 'opencode-go/deepseek-v4.1-flash#max',
        '--prompt',
      ]);
      assert.match(tail.at(-1), /^arranca/);
      return { code: 0 };
    },
    sleep: async () => {},
  });
  const wtPlan = await wt.dispatch(base);
  assert.equal(wtPlan.backend, 'wt');
  assert.equal(wtPlan.delivered, true);
  assert.equal(wtPlan.paneId, '');
  assert.equal(wtPlan.session.terminal, 'Windows Terminal');
  assert.equal(wtPlan.initialPromptSent, true);
  assert.equal(wtPlan.initialPromptMode, 'inline-fallback');

  const start = createDispatcher({
    config: { bridge: { dryRun: false, spawnDelayMs: 0 }, smtp: {} },
    sessions: memorySessions(),
    exec: async () => {
      throw new Error('failed to connect to the mux server');
    },
    execRaw: async (program, args) => {
      assert.equal(program, 'wezterm');
      assert.equal(args[0], 'start');
      const tail = args.slice(args.indexOf('--') + 1);
      assert.deepEqual(tail.slice(0, -1), [
        'cmd.exe', '/k', 'opencode', 'mini', '--model', 'opencode-go/deepseek-v4.1-flash#max',
        '--prompt',
      ]);
      assert.match(tail.at(-1), /^arranca/);
      assert.match(tail.at(-1), /\[BRIDGE-AGENTES \|/);
      assert.equal(args.some((arg) => arg.includes("'")), false);
      return { code: 0 };
    },
    sleep: async () => {},
  });
  const startPlan = await start.dispatch(base);
  assert.equal(startPlan.backend, 'wezterm-start');
  assert.equal(startPlan.delivered, true);
  assert.equal(startPlan.initialPromptSent, true);
  assert.match(startPlan.command, /--prompt "?arranca/);

  const powershell = createDispatcher({
    config: { bridge: { dryRun: false, spawnDelayMs: 0 }, smtp: {} },
    sessions: memorySessions(),
    exec: async () => {
      throw missing();
    },
    execRaw: async (program, args) => {
      if (program === 'wt.exe') {
        const error = new Error('wt.exe ENOENT');
        error.code = 'ENOENT';
        throw error;
      }
      assert.equal(program, 'powershell.exe');
      assert.equal(args[0], '-NoProfile');
      assert.equal(args[1], '-NoExit');
      assert.equal(args[2], '-Command');
      assert.equal(args[3].includes("'"), false);
      assert.match(
        args[3],
        /"opencode" "mini" "--model" "opencode-go\/deepseek-v4\.1-flash#max" "--prompt" "arranca/,
      );
      return { code: 0 };
    },
    sleep: async () => {},
  });
  const psPlan = await powershell.dispatch(base);
  assert.equal(psPlan.backend, 'powershell');
  assert.equal(psPlan.delivered, true);
  assert.equal(psPlan.session.terminal, 'PowerShell');

  const broken = createDispatcher({
    config: { bridge: { dryRun: false, spawnDelayMs: 0 }, smtp: {} },
    sessions: memorySessions(),
    exec: async () => {
      throw missing();
    },
    execRaw: async (program) => {
      const error = new Error(`${program}: no disponible`);
      error.code = 'ENOENT';
      throw error;
    },
    sleep: async () => {},
  });
  const failed = await broken.dispatch(base);
  assert.equal(failed.delivered, false);
  assert.equal(failed.backend, 'none');
  assert.equal(failed.error, 'powershell.exe: no disponible');
  assert.ok(failed.attempts.length >= 3);
});
