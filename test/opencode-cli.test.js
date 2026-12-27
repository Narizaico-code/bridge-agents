'use strict';

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildLaunchCommand, openCodeModelId } from '../src/dispatcher.js';
import { powershellScript, windowsShellCommand } from '../src/wezterm.js';
import { buildLaunchCmd } from '../public/ui/shared.js';

test('OpenCode usa opencode mini y codifica el effort como sufijo #variant', () => {
  assert.deepEqual(
    buildLaunchCommand('OpenCode Go', 'opencode-go/deepseek-v4.1-flash', 'max'),
    ['opencode', 'mini', '--model', 'opencode-go/deepseek-v4.1-flash#max'],
  );
  assert.deepEqual(
    buildLaunchCommand('OpenCode', 'opencode-go/minimax-m4'),
    ['opencode', 'mini', '--model', 'opencode-go/minimax-m4'],
  );
  assert.equal(openCodeModelId('opencode-go/minimax-m4', ''), 'opencode-go/minimax-m4');
  assert.equal(openCodeModelId('opencode-go/minimax-m4', 'low'), 'opencode-go/minimax-m4#low');

  assert.equal(
    buildLaunchCmd('OpenCode Go', 'opencode-go/minimax-m4'),
    'opencode mini --model opencode-go/minimax-m4',
  );
  assert.equal(
    buildLaunchCmd('OpenCode', 'opencode-go/minimax-m4', 'low'),
    'opencode mini --model opencode-go/minimax-m4#low',
  );
  assert.equal(buildLaunchCmd('OpenCode Go', 'opencode-go/minimax-m4', 'low').includes('--variant'), false);
});

test('OpenCode recibe el prompt inicial en el arranque con --prompt', () => {
  assert.deepEqual(
    buildLaunchCommand('OpenCode Go', 'opencode-go/deepseek-v4.1-flash', 'max', 'arranca\nel lote'),
    [
      'opencode', 'mini', '--model', 'opencode-go/deepseek-v4.1-flash#max',
      '--prompt', 'arranca el lote',
    ],
  );
  assert.deepEqual(
    buildLaunchCommand('Grok Build', 'grok-4.7', '', 'arranca'),
    ['grok', '--model', 'grok-4.7'],
  );
});

test('otros motores conservan su comando y no reciben mini', () => {
  assert.deepEqual(
    buildLaunchCommand('Grok Build', 'grok-4.7'),
    ['grok', '--model', 'grok-4.7'],
  );
  assert.deepEqual(
    buildLaunchCommand('Claude Code', 'claude-sonnet-5-6'),
    ['claude', '--model', 'claude-sonnet-5-6'],
  );
  assert.equal(
    buildLaunchCmd('Claude Code', 'claude-sonnet-5-6'),
    'claude --model claude-sonnet-5-6',
  );
});

test('Windows envuelve el comando con cmd.exe /k y no usa comillas simples', () => {
  assert.deepEqual(
    windowsShellCommand(['opencode', 'mini', '--model', 'opencode-go/deepseek-v4.1-flash#low']),
    ['cmd.exe', '/k', 'opencode', 'mini', '--model', 'opencode-go/deepseek-v4.1-flash#low'],
  );

  const script = powershellScript(
    'C:\\repo',
    ['opencode', 'mini', '--model', 'opencode-go/deepseek-v4.1-flash#low'],
  );
  assert.equal(script.includes("'"), false);
  assert.match(script, /Set-Location -LiteralPath "C:\\repo"/);
  assert.match(script, /& "opencode" "mini" "--model" "opencode-go\/deepseek-v4\.1-flash#low"/);
});
