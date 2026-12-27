'use strict';

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  clearNgrokCache,
  ensureNgrokTunnel,
  findNgrokTunnelUrl,
  getNgrokUrl,
} from '../src/cli/ngrok.js';
import {
  disableAutostart,
  enableAutostart,
  getAutostartStatus,
  parseAutostartArgs,
  runAutostartCommand,
} from '../src/cli/autostart.js';
import {
  buildMcpLauncherSource,
  getMcpLauncherPath,
  writeMcpLauncher,
} from '../src/cli/mcp-launcher.js';
import {
  enableCursorAgentMcp,
  getAgentConfigPath,
  installMcp,
  inspectMcpConfigs,
} from '../src/cli/mcp-installer.js';
import { runInit } from '../src/cli/init.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temps = [];
const tempDir = (label = 'bridge-b9-') => {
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
const tunnel = (port, url = `https://demo-${port}.ngrok.app`) => ({
  public_url: url,
  config: { addr: `http://127.0.0.1:${port}` },
});
after(() => {
  clearNgrokCache();
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

test('ngrok: detecta public_url https del puerto correcto y desactiva con BRIDGE_NGROK=false', async () => {
  const data = {
    tunnels: [
      tunnel(4310),
      { public_url: 'http://demo-4399.ngrok.app', config: { addr: 'http://localhost:4399' } },
    ],
  };
  assert.equal(findNgrokTunnelUrl({ tunnels: [] }, 4310), null);
  assert.equal(findNgrokTunnelUrl(data, 4399), 'http://demo-4399.ngrok.app');
  assert.equal(findNgrokTunnelUrl(data, 4310), 'https://demo-4310.ngrok.app');

  let probes = 0;
  let spawns = 0;
  const out = collector();
  const disabled = await ensureNgrokTunnel({
    port: 4310,
    env: { BRIDGE_NGROK: 'false' },
    output: out,
    readTunnels: async () => { probes += 1; return { ok: true, data }; },
    spawnImpl: () => { spawns += 1; return { unref() {} }; },
  });
  assert.equal(disabled.status, 'disabled');
  assert.equal(disabled.url, null);
  assert.equal(probes, 0);
  assert.equal(spawns, 0);
  assert.equal(out.text, '');
});

test('ngrok: reutiliza túnel activo sin duplicar procesos e imprime el enlace', async () => {
  let spawns = 0;
  const out = collector();
  const result = await ensureNgrokTunnel({
    port: 4310,
    env: {},
    output: out,
    commandExists: () => true,
    readTunnels: async () => ({ ok: true, data: { tunnels: [tunnel(4310, 'https://reuso.ngrok.app')] } }),
    spawnImpl: () => { spawns += 1; return { unref() {} }; },
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'reused');
  assert.equal(result.url, 'https://reuso.ngrok.app');
  assert.equal(spawns, 0);
  assert.match(out.text, /Acceso remoto \(ngrok\): https:\/\/reuso\.ngrok\.app/);
});

test('ngrok: lanza `ngrok http <port>` detached/oculto y hace polling hasta obtener public_url', async () => {
  let probeCount = 0;
  const spawnCalls = [];
  let unreffed = false;
  const child = { unref() { unreffed = true; }, on() {} };
  const out = collector();
  const result = await ensureNgrokTunnel({
    port: 4555,
    env: {},
    output: out,
    pollIntervalMs: 1,
    timeoutMs: 50,
    sleep: async () => {},
    commandExists: () => 'C:\\bin\\ngrok.exe',
    spawnImpl: (command, args, options) => {
      spawnCalls.push({ command, args, options });
      return child;
    },
    readTunnels: async () => {
      probeCount += 1;
      if (probeCount === 1) return { ok: true, data: { tunnels: [] } };
      return { ok: true, data: { tunnels: [tunnel(4555, 'https://nuevo.ngrok.app')] } };
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'started');
  assert.equal(result.url, 'https://nuevo.ngrok.app');
  assert.equal(spawnCalls.length, 1);
  assert.equal(spawnCalls[0].command, 'ngrok');
  assert.deepEqual(spawnCalls[0].args, ['http', '4555']);
  assert.equal(spawnCalls[0].options.detached, true);
  assert.equal(spawnCalls[0].options.windowsHide, true);
  assert.equal(spawnCalls[0].options.stdio, 'ignore');
  assert.equal(unreffed, true);
  assert.match(out.text, /Acceso remoto \(ngrok\): https:\/\/nuevo\.ngrok\.app/);
});

test('ngrok: si no está instalado o falla (authtoken) no truena e imprime cómo activarlo', async () => {
  const missingOut = collector();
  const missing = await ensureNgrokTunnel({
    port: 4310,
    env: {},
    output: missingOut,
    commandExists: () => false,
    readTunnels: async () => ({ ok: true, data: { tunnels: [] } }),
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 'not-installed');
  assert.match(missingOut.text, /winget install --id Ngrok\.Ngrok --exact/);
  assert.match(missingOut.text, /ngrok config add-authtoken <token>/);
  assert.equal(missingOut.text.trim().split(/\r?\n/).length, 1);

  const failOut = collector();
  const failed = await ensureNgrokTunnel({
    port: 4310,
    env: { BRIDGE_NGROK: 'true' },
    output: failOut,
    pollIntervalMs: 1,
    timeoutMs: 10,
    sleep: async () => {},
    commandExists: () => false,
    spawnImpl: () => ({ unref() {}, on() {} }),
    readTunnels: async () => ({ ok: false, error: 'ERR_NGROK_4018' }),
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.status, 'error');
  assert.match(failOut.text, /add-authtoken/);
  assert.equal(failOut.text.trim().split(/\r?\n/).length, 1);
});

test('ngrok: getNgrokUrl cachea la consulta local y /api/config expone ngrokUrl', async () => {
  clearNgrokCache();
  let fetches = 0;
  const fetchImpl = async () => {
    fetches += 1;
    return {
      ok: true,
      json: async () => ({ tunnels: [tunnel(4310, 'https://cache.ngrok.app')] }),
    };
  };
  const first = await getNgrokUrl({ port: 4310, env: {}, fetchImpl, cacheTtlMs: 5000 });
  const second = await getNgrokUrl({ port: 4310, env: {}, fetchImpl, cacheTtlMs: 5000 });
  assert.equal(first, 'https://cache.ngrok.app');
  assert.equal(second, 'https://cache.ngrok.app');
  assert.equal(fetches, 1);
  clearNgrokCache();

  const { createApp } = await import('../configs/app.js');
  const { makeDeps } = await import('../test-helpers/harness.js');
  const root = tempDir('bridge-b9-app-');
  const deps = makeDeps(root, { dryRun: true });
  deps.resolveNgrokUrl = async () => 'https://visible.ngrok.app';
  const app = createApp(deps);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const { port } = server.address();
    const res = await fetch(`http://127.0.0.1:${port}/api/config`);
    const json = await res.json();
    assert.equal(json.data.ngrokUrl, 'https://visible.ngrok.app');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  const html = readFileSync(path.join(REPO_ROOT, 'public', 'index.html'), 'utf8');
  const appJs = readFileSync(path.join(REPO_ROOT, 'public', 'app.js'), 'utf8');
  assert.match(html, /id="btnNgrokUrl"/);
  assert.match(appJs, /ngrokUrl/);
});

test('autostart: enable crea VBS + CMD con chequeo de puerto y copia en Startup; status/disable', () => {
  const home = tempDir('bridge-b9-home-');
  const env = { APPDATA: path.join(home, 'AppData', 'Roaming') };
  const base = { platform: 'win32', home, env, port: 4399, nodePath: 'C:\\nodejs\\node.exe', packageRoot: 'C:\\repo-demo' };

  const before = getAutostartStatus(base);
  assert.equal(before.enabled, false);

  const enabled = enableAutostart(base);
  assert.equal(enabled.ok, true);
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.port, 4399);
  for (const file of [enabled.paths.vbsPath, enabled.paths.cmdPath, enabled.paths.startupPath]) {
    assert.ok(existsSync(file), file);
  }
  const cmd = readFileSync(enabled.paths.cmdPath, 'utf8');
  assert.match(cmd, /set "PORT=4399"/);
  assert.match(cmd, /ConnectAsync\('127\.0\.0\.1', %PORT%\)/);
  assert.match(cmd, /index\.js/);
  assert.match(cmd, /github:Narizaico-code\/bridge-agents start/);
  const vbs = readFileSync(enabled.paths.vbsPath, 'utf8');
  assert.match(vbs, /start-bridge\.cmd/);
  assert.match(vbs, /shell\.Run/i);
  const startup = readFileSync(enabled.paths.startupPath, 'utf8');
  assert.match(startup, /start-hidden\.vbs/);

  const status = getAutostartStatus(base);
  assert.equal(status.enabled, true);
  assert.equal(status.status, 'enabled');

  const disabled = disableAutostart(base);
  assert.equal(disabled.ok, true);
  assert.equal(disabled.enabled, false);
  assert.equal(existsSync(enabled.paths.startupPath), false);
  assert.equal(existsSync(enabled.paths.vbsPath), false);
  assert.equal(existsSync(enabled.paths.cmdPath), false);
  assert.equal(getAutostartStatus(base).enabled, false);

  const linux = enableAutostart({ ...base, platform: 'linux' });
  assert.equal(linux.supported, false);
  assert.equal(linux.ok, false);
  assert.deepEqual(parseAutostartArgs(['enable', '--port', '4400']), { action: 'enable', help: false, port: '4400' });
});

test('autostart CLI: status/enable/disable imprimen estado y respetan directorios temporales', async () => {
  const home = tempDir('bridge-b9-cli-');
  const env = { APPDATA: path.join(home, 'AppData', 'Roaming') };
  const out = collector();
  const enabled = await runAutostartCommand(['enable', '--port', '4398'], { platform: 'win32', home, env, output: out });
  assert.equal(enabled.ok, true);
  assert.equal(enabled.code, 0);
  assert.match(out.text, /Autostart ACTIVADO/);
  const statusOut = collector();
  const status = await runAutostartCommand(['status'], { platform: 'win32', home, env, output: statusOut });
  assert.equal(status.enabled, true);
  assert.match(statusOut.text, /Autostart: ACTIVADO/);
  const disableOut = collector();
  const disabled = await runAutostartCommand(['disable'], { platform: 'win32', home, env, output: disableOut });
  assert.equal(disabled.enabled, false);
  assert.match(disableOut.text, /Autostart DESACTIVADO/);
});

test('init en Windows activa autostart (salvo --no-autostart), crea launcher MCP y habilita cursor-agent', async () => {
  const work = tempDir('bridge-b9-init-');
  const home = path.join(work, 'home');
  mkdirSync(home, { recursive: true });
  const calls = [];
  const runner = (command, args = []) => {
    calls.push({ command, args });
    if ((command === 'where' || command === 'which') && args[0] === 'cursor-agent') {
      return { ok: true, stdout: 'C:\\bin\\cursor-agent.exe\n', stderr: '' };
    }
    if (command === 'cursor-agent') return { ok: true, stdout: 'ready\n', stderr: '' };
    return { ok: false, stdout: '', stderr: '' };
  };
  const out = collector();
  const result = await runInit([
    '--yes', '--skip-install', '--agents', 'cursor',
    '--drive-dir', path.join(work, 'drive', 'bridge'),
    '--projects-root', path.join(work, 'proj'),
    '--env-path', path.join(home, '.bridge-agents', '.env'),
    '--base-dir', home,
    '--port', '4397',
  ], {
    cwd: work,
    output: out,
    env: {},
    home,
    platform: 'win32',
    runner,
    detectRoots: () => [],
    copyToClipboard: async () => ({ ok: true, method: 'mock' }),
  });
  assert.equal(result.ok, true, out.text);
  assert.equal(result.autostart?.enabled, true);
  assert.ok(existsSync(result.autostart.paths.startupPath));
  assert.equal(result.autostart.port, 4397);
  assert.ok(existsSync(getMcpLauncherPath(home)));
  assert.ok(calls.some((call) => call.command === 'cursor-agent'
    && call.args.join(' ') === 'mcp enable bridge-agents'));
  assert.ok(existsSync(path.join(home, '.cursor', 'mcp.json')));
  assert.match(out.text, /iniciar con Windows/);
  assert.match(out.text, /bridge-agents autostart disable/);

  const work2 = tempDir('bridge-b9-init-no-');
  const home2 = path.join(work2, 'home');
  mkdirSync(home2, { recursive: true });
  const out2 = collector();
  const skipped = await runInit([
    '--yes', '--skip-install', '--no-autostart', '--agents', 'none',
    '--drive-dir', path.join(work2, 'drive', 'bridge'),
    '--projects-root', path.join(work2, 'proj'),
    '--env-path', path.join(home2, '.bridge-agents', '.env'),
    '--base-dir', home2,
  ], {
    cwd: work2,
    output: out2,
    env: {},
    home: home2,
    platform: 'win32',
    detectRoots: () => [],
    copyToClipboard: async () => ({ ok: true, method: 'mock' }),
  });
  assert.equal(skipped.ok, true, out2.text);
  assert.equal(skipped.autostart, null);
  assert.equal(existsSync(path.join(home2, 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'bridge-agents.vbs')), false);
  assert.equal(/iniciar con Windows/.test(out2.text), false);
});

test('MCP: rutas globales reales, merge seguro en ~/.claude.json y ~/.config/opencode/opencode.json', () => {
  const baseDir = tempDir('bridge-b9-mcp-');
  assert.equal(getAgentConfigPath('claude', baseDir), path.join(baseDir, '.claude.json'));
  assert.equal(getAgentConfigPath('opencode', baseDir), path.join(baseDir, '.config', 'opencode', 'opencode.json'));
  assert.equal(getAgentConfigPath('cursor', baseDir), path.join(baseDir, '.cursor', 'mcp.json'));
  assert.equal(getAgentConfigPath('grok', baseDir), path.join(baseDir, '.grok', 'mcp.json'));
  assert.equal(getAgentConfigPath('antigravity', baseDir), path.join(baseDir, '.gemini', 'config', 'mcp_config.json'));
  assert.equal(getAgentConfigPath('codex', baseDir), path.join(baseDir, '.codex', 'config.toml'));

  const claudeFile = getAgentConfigPath('claude', baseDir);
  const claudeOriginal = {
    numStartups: 42,
    theme: 'dark',
    projects: { 'C:\\repo': { history: ['a', 'b'] } },
    mcpServers: {
      otro: { command: 'npx', args: ['otro'] },
      'bridge-agents': { command: 'node', args: ['viejo.js'] },
    },
  };
  writeFileSync(claudeFile, `${JSON.stringify(claudeOriginal, null, 2)}\n`);
  const opencodeFile = getAgentConfigPath('opencode', baseDir);
  mkdirSync(path.dirname(opencodeFile), { recursive: true });
  const opencodeOriginal = {
    $schema: 'https://opencode.ai/config.json',
    theme: 'tokyo',
    mcp: {
      enabled: true,
      servers: {
        otro: { type: 'local', command: ['npx', 'otro'] },
      },
    },
  };
  writeFileSync(opencodeFile, `${JSON.stringify(opencodeOriginal, null, 2)}\n`);

  const results = installMcp({ agents: ['claude', 'opencode'], baseDir, repoRoot: REPO_ROOT, apiUrl: 'http://127.0.0.1:4391' });
  assert.equal(results.every((item) => item.status === 'updated'), true, JSON.stringify(results));
  const launcher = getMcpLauncherPath(baseDir);
  assert.ok(existsSync(launcher));

  const claudeBackup = results.find((item) => item.agent === 'claude').backup;
  assert.ok(claudeBackup && existsSync(claudeBackup));
  assert.match(path.basename(claudeBackup), /\.bak\.\d+$/);
  assert.deepEqual(JSON.parse(readFileSync(claudeBackup, 'utf8')), claudeOriginal);
  const claudeMerged = JSON.parse(readFileSync(claudeFile, 'utf8'));
  assert.equal(claudeMerged.numStartups, 42);
  assert.equal(claudeMerged.theme, 'dark');
  assert.deepEqual(claudeMerged.projects, claudeOriginal.projects);
  assert.deepEqual(claudeMerged.mcpServers.otro, claudeOriginal.mcpServers.otro);
  assert.deepEqual(claudeMerged.mcpServers['bridge-agents'], {
    type: 'stdio',
    command: 'node',
    args: [launcher],
    env: { BRIDGE_API_URL: 'http://127.0.0.1:4391' },
  });
  assert.deepEqual(Object.keys(claudeMerged).sort(), Object.keys(claudeOriginal).sort());

  const opencodeBackup = results.find((item) => item.agent === 'opencode').backup;
  assert.ok(opencodeBackup && existsSync(opencodeBackup));
  assert.deepEqual(JSON.parse(readFileSync(opencodeBackup, 'utf8')), opencodeOriginal);
  const opencodeMerged = JSON.parse(readFileSync(opencodeFile, 'utf8'));
  assert.equal(opencodeMerged.theme, 'tokyo');
  assert.equal(opencodeMerged.mcp.enabled, true);
  assert.deepEqual(opencodeMerged.mcp.servers.otro, opencodeOriginal.mcp.servers.otro);
  assert.deepEqual(opencodeMerged.mcp.servers['bridge-agents'], {
    type: 'local',
    command: ['node', launcher],
    environment: { BRIDGE_API_URL: 'http://127.0.0.1:4391' },
    protocol: 'legacy',
    codemode: false,
  });
  assert.equal(inspectMcpConfigs(baseDir).find((item) => item.agent === 'claude').configured, true);
  assert.equal(inspectMcpConfigs(baseDir).find((item) => item.agent === 'opencode').configured, true);

  const again = installMcp({ agents: ['claude', 'opencode'], baseDir, repoRoot: REPO_ROOT, apiUrl: 'http://127.0.0.1:4391' });
  assert.equal(again.every((item) => item.status === 'unchanged'), true, JSON.stringify(again));
});

test('MCP: launcher estable mcp-server.cjs usa la copia instalada y declara fallback npx', () => {
  const baseDir = tempDir('bridge-b9-launcher-');
  const fakeServer = path.join(baseDir, 'fake-server.cjs');
  writeFileSync(fakeServer, "process.stdout.write(JSON.stringify({ ok: true, argv: process.argv.slice(2) }) + '\\n');\n");
  const source = buildMcpLauncherSource({ baseDir, serverPath: fakeServer });
  assert.match(source, /require\.resolve/);
  assert.match(source, /github:Narizaico-code\/bridge-agents/);
  assert.ok(source.includes(JSON.stringify(fakeServer).slice(1, -1)));

  const written = writeMcpLauncher({ baseDir, serverPath: fakeServer });
  assert.equal(written.status, 'created');
  assert.equal(written.path, path.join(baseDir, '.bridge-agents', 'mcp-server.cjs'));
  const again = writeMcpLauncher({ baseDir, serverPath: fakeServer });
  assert.equal(again.status, 'unchanged');

  const run = spawnSync(process.execPath, [written.path, '--probe'], { encoding: 'utf8', timeout: 15000, windowsHide: true });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout.trim()), { ok: true, argv: ['--probe'] });
});

test('MCP: cursor-agent mcp enable bridge-agents automático (mock) y best-effort si no existe', () => {
  const baseDir = tempDir('bridge-b9-cursor-');
  const calls = [];
  const runner = (command, args = []) => {
    calls.push({ command, args });
    if (command === 'where' && args[0] === 'cursor-agent') {
      return { ok: true, stdout: 'C:\\bin\\cursor-agent.exe\n', stderr: '' };
    }
    if (command === 'cursor-agent') return { ok: true, stdout: 'MCP bridge-agents enabled\n', stderr: '' };
    return { ok: false, stdout: '', stderr: '' };
  };
  const [result] = installMcp({ agents: ['cursor'], baseDir, repoRoot: REPO_ROOT, platform: 'win32', runner });
  assert.equal(result.status, 'created');
  assert.equal(result.cursorAgent.enabled, true);
  assert.equal(result.cursorAgent.status, 'ready');
  assert.equal(result.cursorStatus, 'ready');
  assert.ok(calls.some((call) => call.command === 'cursor-agent'
    && call.args.join(' ') === 'mcp enable bridge-agents'));

  const skipCalls = [];
  const skipped = enableCursorAgentMcp({
    platform: 'win32',
    commandExists: () => false,
    runner: (command, args) => { skipCalls.push({ command, args }); return { ok: true }; },
  });
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.enabled, false);
  assert.equal(skipCalls.length, 0);
});
