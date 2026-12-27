'use strict';

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadModels, resolveModelEffort, validateSpawnModel } from '../configs/models.js';
import { buildLaunchCmd, TOOLS as UI_TOOLS } from '../public/ui/shared.js';
import { buildLaunchCommand, createDispatcher } from '../src/dispatcher.js';
import { TOOLS as SESSION_TOOLS } from '../src/sessions/session.model.js';
import { classifyPaneOutput } from '../src/startup-classifier.js';
import { powershellScript } from '../src/wezterm.js';

const AGY = 'Antigravity CLI';

const FIXED_EFFORT = [
  'gemini-4-neon-high', 'gemini-4-neon-xhigh', 'gemini-4-neon-medium', 'gemini-4-neon-low',
  'gemini-4-carbon-high', 'gemini-4-carbon-medium', 'gemini-4-carbon-low',
  'gemini-helium-minimal', 'gemini-helium-xhigh', 'gemini-helium-high', 'gemini-helium-medium', 'gemini-helium-low',
  'claude-opus-5-6-high', 'claude-opus-5-6-medium', 'claude-opus-5-6-low',
  'claude-sonnet-5-6-high', 'claude-sonnet-5-6-medium', 'claude-sonnet-5-6-low',
];
const ORCHESTRATORS = ['gemini-pro-orchestrator-neon', 'gemini-pro-orchestrator', 'gemini-pro-orchestrator-argon'];

// Pantallas reales de agy 1.5.30 capturadas con `wezterm cli get-text`.
const TRUST_SCREEN = [
  'Accessing workspace:',
  '',
  'C:\\repo',
  '',
  'Do you trust the contents of this project?',
  '',
  'Antigravity CLI requires permission to read, edit, and execute files here.',
  '',
  '> Yes, I trust this folder',
  '  No, exit',
  '',
  '  ↑/↓ Navigate · enter Confirm',
  '                                                             Gemini 4 Neon · low',
].join('\n');

const IDLE_SCREEN = [
  '      ▄▀▀▄        Antigravity CLI 1.5.30',
  '     ▀▀▀▀▀▀       user@example.com (Google AI Pro)',
  '    ▀▀▀▀▀▀▀▀      Gemini 4 Neon (Low)',
  '   ▄▀▀    ▀▀▄     ~/Proyectos/repo',
  '',
  ' ┃ Auto is now the default agent mode',
  ' ┃ Press Shift+Tab to switch agent modes, or change Agent Mode in /config.',
  ' ┃ esc to dismiss',
  '────────────────────────────────────────',
  '>',
  '────────────────────────────────────────',
  '? for shortcuts                                              Gemini 4 Neon · low',
].join('\n');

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

function fakeDispatcher(sessions, exec) {
  return createDispatcher({
    config: { bridge: { dryRun: false, spawnDelayMs: 0, enterDelayMs: 0 }, smtp: {} },
    sessions,
    exec,
    execRaw: async () => ({ code: 0 }),
    sleep: async () => {},
  });
}

test('el catálogo declara los 21 modelos de agy con neon-high como primero', () => {
  const models = loadModels();
  const list = models[AGY];
  assert.equal(list[0].id, 'gemini-4-neon-high');
  assert.deepEqual(list.map((item) => item.id).sort(), [...FIXED_EFFORT, ...ORCHESTRATORS].sort());
  for (const item of list) {
    const free = ORCHESTRATORS.includes(item.id);
    assert.deepEqual(item.efforts, free ? ['', 'low', 'medium', 'high', 'xhigh', 'max'] : [''], item.id);
    assert.equal(item.defaultEffort, '', item.id);
  }
  assert.equal(validateSpawnModel(models, AGY, 'claude-sonnet-5-6-high'), null);
  assert.match(resolveModelEffort(models, AGY, 'gemini-4-neon-high', 'low').error, /no es válido/);
});

test('backend y UI ofrecen Antigravity CLI como motor y previsualizan agy', () => {
  assert.ok(SESSION_TOOLS.includes(AGY));
  assert.ok(UI_TOOLS.includes(AGY));
  assert.equal(buildLaunchCmd(AGY, 'gemini-4-neon-high'), 'agy --model gemini-4-neon-high --dangerously-skip-permissions');
  assert.equal(
    buildLaunchCmd(AGY, 'gemini-pro-orchestrator', 'max', 'arranca'),
    'agy --model gemini-pro-orchestrator --effort max --dangerously-skip-permissions -i "arranca"',
  );
});

test('comando agy con y sin effort y con y sin prompt inicial', () => {
  const base = ['agy', '--model', 'gemini-4-neon-high'];
  assert.deepEqual(buildLaunchCommand(AGY, 'gemini-4-neon-high', ''), [...base, '--dangerously-skip-permissions']);
  assert.deepEqual(
    buildLaunchCommand(AGY, 'gemini-4-neon-high', 'high'),
    [...base, '--effort', 'high', '--dangerously-skip-permissions'],
  );
  assert.deepEqual(
    buildLaunchCommand(AGY, 'gemini-4-neon-high', '', 'a\nb'),
    [...base, '--dangerously-skip-permissions', '-i', 'a b'],
  );
  assert.deepEqual(
    buildLaunchCommand(AGY, 'gemini-4-neon-high', 'low', 'arranca'),
    [...base, '--effort', 'low', '--dangerously-skip-permissions', '-i', 'arranca'],
  );
});

test('session.spawn agy con prompt de 32k lo pasa íntegro por brief y no usa send-text', async () => {
  const repo = await mkdtemp(path.join(os.tmpdir(), 'bridge-agy-'));
  try {
    const calls = [];
    const dispatcher = fakeDispatcher(memorySessions(), async (args) => {
      calls.push(args);
      return { code: 0, stdout: args[1] === 'spawn' ? '77\n' : '', stderr: '', argv: ['wezterm', ...args] };
    });
    const initialPrompt = `Objetivo "A" al 100%\n${'x'.repeat(32000)}`;
    const plan = await dispatcher.dispatch({
      id: 'CMD-AGY',
      kind: 'session.spawn',
      to: 'ADUANA',
      spawn: { id: 'CMD-AGY', tool: AGY, model: 'gemini-4-neon-high', repo, initialPrompt },
    });
    dispatcher.stop();
    const spawnArgs = calls.find((args) => args[1] === 'spawn');
    assert.deepEqual(spawnArgs.slice(-5, -1), ['--model', 'gemini-4-neon-high', '--dangerously-skip-permissions', '-i']);
    assert.match(spawnArgs.at(-1), /^Lee el brief completo en docs\/briefs\/CMD-AGY-/);
    const brief = await readFile(path.join(repo, plan.initialPromptBrief), 'utf8');
    assert.ok(brief.includes(initialPrompt));
    assert.equal(calls.some((args) => args[1] === 'send-text'), false);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test('message.send a un pane vivo de agy envía texto y después un \\r explícito', async () => {
  const sent = [];
  const sessions = memorySessions([{ id: 'AGY-1', tool: AGY, paneId: '5' }]);
  const dispatcher = fakeDispatcher(sessions, async (args, options) => {
    if (args[1] === 'send-text') sent.push({ args, input: options.input });
    return { code: 0, stdout: '', stderr: '', argv: ['wezterm', ...args] };
  });
  const plan = await dispatcher.dispatch({ id: 'MSG-1', to: 'AGY-1', body: 'sigue\n' });
  dispatcher.stop();
  assert.equal(plan.delivered, true);
  assert.equal(sent.length, 2);
  assert.match(sent[0].input, /^sigue/);
  assert.doesNotMatch(sent[0].input, /[\r\n]$/);
  assert.equal(sent[1].input, '\r');
  for (const call of sent) {
    assert.deepEqual(call.args, ['cli', 'send-text', '--pane-id', '5', '--no-paste']);
  }
});

test('el diálogo de confianza de agy bloquea aunque el pane sea alto y quede arriba', () => {
  for (const padding of [0, 40]) {
    const result = classifyPaneOutput('', TRUST_SCREEN + '\n'.repeat(padding), { tool: AGY });
    assert.equal(result.status, 'blocked_startup', `padding ${padding}`);
    assert.equal(result.blockType, 'trust_prompt');
  }
});

test('la TUI activa de agy no se reporta como bloqueo', () => {
  const result = classifyPaneOutput('', IDLE_SCREEN + '\n'.repeat(12), { tool: AGY });
  assert.equal(result.status, 'working');
});

test('el respaldo PowerShell escapa también las comillas tipográficas', () => {
  const script = powershellScript('C:\\repo', ['agy', '-i', 'di “hola” „ya“']);
  assert.ok(script.endsWith('"di `“hola`” `„ya`“"'), script);
});

test('agy generando no se bloquea por texto de su respuesta', () => {
  const screen = [
    '> explica el instalador',
    '  El asistente muestra "press enter to continue".',
    '⣻  Generating...',
    '────────────────────────────────────────',
    '>',
    '────────────────────────────────────────',
    'esc to cancel                                                Gemini 4 Neon · low',
  ].join('\n');
  assert.equal(classifyPaneOutput('', screen, { tool: AGY }).status, 'working');
});
