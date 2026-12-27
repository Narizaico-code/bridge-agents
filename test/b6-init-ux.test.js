'use strict';

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  AGENT_CLIS,
  AGENT_NAMES,
  agentConfigPaths,
  detectInstalledAgents,
  getAgentConfigPath,
  installMcp,
  inspectMcpConfigs,
  selectAgentsInteractive,
} from '../src/cli/mcp-installer.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temps = [];
const tempDir = (label = 'bridge-b6-') => {
  const dir = mkdtempSync(path.join(os.tmpdir(), label));
  temps.push(dir);
  return dir;
};
function collector() {
  let text = '';
  return {
    write(chunk) { text += String(chunk); return true; },
    get text() { return text; },
  };
}
function mockAgentRunner(installedNames, platform = 'win32') {
  const expectedCommand = platform === 'win32' ? 'where' : 'which';
  const calls = [];
  const runner = (command, args = []) => {
    calls.push({ command, args });
    const name = args[0];
    const installed = command === expectedCommand && installedNames.includes(name);
    return {
      ok: installed,
      stdout: installed ? `C:\\tools\\${name}.exe\n` : '',
      stderr: '',
    };
  };
  return { runner, calls };
}
function fakeTtyInput() {
  const input = new PassThrough();
  input.isTTY = true;
  let raw = false;
  input.setRawMode = (value) => { raw = Boolean(value); };
  input.rawState = () => raw;
  return input;
}
after(() => { for (const dir of temps) rmSync(dir, { recursive: true, force: true }); });

test('detección de agentes: detecta CLIs instalados (incluido codex) y marca los ausentes', () => {
  const win = mockAgentRunner(['claude', 'grok', 'codex'], 'win32');
  const detected = detectInstalledAgents({ platform: 'win32', runner: win.runner });
  assert.equal(detected.claude.installed, true);
  assert.equal(detected.opencode.installed, false);
  assert.equal(detected.cursor.installed, false);
  assert.equal(detected.grok.installed, true);
  assert.equal(detected.antigravity.installed, false);
  assert.equal(detected.codex.installed, true);
  assert.equal(detected.codex.cli, 'codex');
  assert.equal(detected.cursor.cli, 'cursor-agent');
  assert.equal(detected.antigravity.cli, 'agy');
  assert.deepEqual(win.calls.map((call) => call.args[0]), Object.values(AGENT_CLIS));
  assert.ok(win.calls.some((call) => call.args[0] === 'codex'));
  assert.equal(win.calls.every((call) => call.command === 'where'), true);

  const linux = mockAgentRunner(['cursor-agent', 'agy'], 'linux');
  const linuxDetected = detectInstalledAgents({ platform: 'linux', runner: linux.runner });
  assert.equal(linuxDetected.cursor.installed, true);
  assert.equal(linuxDetected.antigravity.installed, true);
  assert.equal(linuxDetected.claude.installed, false);
  assert.equal(linuxDetected.codex.installed, false);
  assert.equal(linux.calls.every((call) => call.command === 'which'), true);

  const viaExists = detectInstalledAgents({
    platform: 'win32',
    commandExists: (name) => (name === 'opencode' ? 'C:\\bin\\opencode.exe' : false),
  });
  assert.equal(viaExists.opencode.installed, true);
  assert.equal(viaExists.opencode.path, 'C:\\bin\\opencode.exe');
  assert.equal(viaExists.claude.installed, false);
  assert.equal(viaExists.codex.installed, false);
});

test('selector TTY: flechas, Espacio y Enter; pre-marca detectados y muestra estados', async () => {
  const detected = {
    claude: { installed: true },
    opencode: { installed: false },
    cursor: { installed: false },
    grok: { installed: false },
    antigravity: { installed: false },
    codex: { installed: false },
  };
  const input = fakeTtyInput();
  const output = collector();
  const promise = selectAgentsInteractive({ input, output, isTTY: true, detected });
  input.emit('keypress', null, { name: 'down' });
  input.emit('keypress', ' ', { name: 'space' });
  input.emit('keypress', null, { name: 'return' });
  const picked = await promise;
  assert.deepEqual(picked, ['claude', 'opencode']);
  assert.equal(input.rawState(), false);
  assert.ok(output.text.includes('(detectado)'));
  assert.ok(output.text.includes('(no instalado)'));
  assert.ok(output.text.includes('[x] Claude Code'));
  assert.ok(output.text.includes('Codex CLI (codex)'));
  assert.ok(output.text.includes('Flechas ↑/↓'));
  assert.match(output.text, /Espacio/);
  assert.match(output.text, /Enter para continuar/);

  const cancelInput = fakeTtyInput();
  const cancelOut = collector();
  const cancelPromise = selectAgentsInteractive({
    input: cancelInput,
    output: cancelOut,
    isTTY: true,
    detected,
  });
  cancelInput.emit('keypress', '\x03', { name: 'c', ctrl: true });
  await assert.rejects(cancelPromise, /cancelada/i);
  assert.equal(cancelInput.rawState(), false);
});

test('selector TTY sin agentes detectados avisa y permite continuar vacío; fallback de texto', async () => {
  const none = Object.fromEntries(AGENT_NAMES.map((agent) => [agent, { installed: false }]));
  const input = fakeTtyInput();
  const output = collector();
  const promise = selectAgentsInteractive({ input, output, isTTY: true, detected: none });
  input.emit('keypress', null, { name: 'return' });
  assert.deepEqual(await promise, []);
  assert.match(output.text, /No se detectó ningún agente instalado/);
  assert.match(output.text, /déjalo vacío y pulsa Enter/);

  const textOut = collector();
  const asked = [];
  const fromDetected = await selectAgentsInteractive({
    input: new PassThrough(),
    output: textOut,
    isTTY: false,
    detected: { claude: { installed: true }, grok: { installed: true }, codex: { installed: true } },
    question: async (prompt) => { asked.push(prompt); return ''; },
  });
  assert.deepEqual(fromDetected, ['claude', 'grok', 'codex']);
  assert.match(asked[0], /Enter = claude, grok, codex/);
  assert.ok(textOut.text.includes('(detectado)'));
  assert.ok(textOut.text.includes('(no instalado)'));
  assert.ok(textOut.text.includes('~') && textOut.text.includes('.grok'));
  assert.ok(textOut.text.includes('.codex'));

  const picked = await selectAgentsInteractive({
    input: new PassThrough(),
    output: collector(),
    isTTY: false,
    detected: none,
    question: async () => '2, 6',
  });
  assert.deepEqual(picked, ['opencode', 'codex']);

  const cleared = await selectAgentsInteractive({
    input: new PassThrough(),
    output: collector(),
    isTTY: false,
    detected: { claude: { installed: true } },
    question: async () => 'none',
  });
  assert.deepEqual(cleared, []);
});

test('Grok Build usa ~/.grok/mcp.json separado de Cursor y Codex usa ~/.codex/config.toml', () => {
  const baseDir = tempDir();
  const paths = agentConfigPaths(baseDir);
  assert.equal(paths.grok, path.join(baseDir, '.grok', 'mcp.json'));
  assert.equal(paths.cursor, path.join(baseDir, '.cursor', 'mcp.json'));
  assert.equal(paths.codex, path.join(baseDir, '.codex', 'config.toml'));
  assert.notEqual(paths.grok, paths.cursor);
  assert.equal(getAgentConfigPath('grok', baseDir), paths.grok);
  assert.equal(getAgentConfigPath('codex', baseDir), paths.codex);

  const results = installMcp({ agents: ['cursor', 'grok', 'codex'], baseDir, repoRoot: REPO_ROOT });
  assert.deepEqual(results.map((item) => item.agent), ['cursor', 'grok', 'codex']);
  assert.equal(results.every((item) => item.status === 'created'), true, JSON.stringify(results));
  assert.ok(existsSync(paths.cursor));
  assert.ok(existsSync(paths.grok));
  assert.ok(existsSync(paths.codex));
  const cursorConfig = JSON.parse(readFileSync(paths.cursor, 'utf8'));
  const grokConfig = JSON.parse(readFileSync(paths.grok, 'utf8'));
  assert.ok(cursorConfig.mcpServers['bridge-agents']);
  assert.ok(grokConfig.mcpServers['bridge-agents']);
  assert.match(readFileSync(paths.codex, 'utf8'), /\[mcp_servers\.bridge-agents\]/);
  assert.equal(inspectMcpConfigs(baseDir).find((item) => item.agent === 'grok').configured, true);
  assert.equal(inspectMcpConfigs(baseDir).find((item) => item.agent === 'cursor').configured, true);
  assert.equal(inspectMcpConfigs(baseDir).find((item) => item.agent === 'codex').configured, true);

  const examples = JSON.parse(readFileSync(path.join(REPO_ROOT, 'docs', 'mcp-config-ejemplos.json'), 'utf8'));
  assert.equal(examples.grokBuild.archivo, '.grok/mcp.json');
  assert.equal(examples.cursor.archivo, '.cursor/mcp.json');
  assert.equal(examples.codex.archivo, '.codex/config.toml');
});

test('Codex TOML es idempotente, preserva contenido existente y crea backup .bak', () => {
  const baseDir = tempDir();
  const file = getAgentConfigPath('codex', baseDir);
  mkdirSync(path.dirname(file), { recursive: true });
  const original = 'model = "gpt-5-codex"\n\n[mcp_servers.otro]\ncommand = "x"\n';
  writeFileSync(file, original);
  const opts = { agents: ['codex'], baseDir, repoRoot: REPO_ROOT };

  const [first] = installMcp(opts);
  assert.equal(first.status, 'updated', first.error);
  assert.ok(first.backup && existsSync(first.backup));
  assert.match(path.basename(first.backup), /\.bak\.\d+$/);
  assert.equal(readFileSync(first.backup, 'utf8'), original);
  const merged = readFileSync(file, 'utf8');
  assert.ok(merged.startsWith('model = "gpt-5-codex"'));
  assert.ok(merged.includes('[mcp_servers.otro]'));
  assert.equal((merged.match(/\[mcp_servers\.bridge-agents\]/g) || []).length, 1);
  assert.match(merged, /command = "node"/);
  assert.match(merged, /args = \[".*mcp-server\.cjs"\]/);
  assert.equal(inspectMcpConfigs(baseDir).find((item) => item.agent === 'codex').configured, true);

  const [second] = installMcp(opts);
  assert.equal(second.status, 'unchanged');
  assert.equal(second.backup, undefined);
  assert.equal(readFileSync(file, 'utf8'), merged);
  assert.equal((readFileSync(file, 'utf8').match(/\[mcp_servers\.bridge-agents\]/g) || []).length, 1);
});
