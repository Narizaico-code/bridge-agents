'use strict';

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runDoctor } from '../src/cli/doctor.js';
import {
  detectDriveRoots,
  driveCandidates,
  ensureBridgeStructure,
  suggestBridgeDir,
  validateProjectSlug,
} from '../src/cli/drive-detect.js';
import { parseEnvText } from '../src/cli/env-file.js';
import { parseInitArgs, runInit } from '../src/cli/init.js';
import {
  AGENT_NAMES,
  getAgentConfigPath,
  inspectMcpConfigs,
  installMcp,
  parseAgents,
} from '../src/cli/mcp-installer.js';
import { parseStartArgs } from '../src/cli/start.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temps = [];
const tempDir = (label = 'bridge-b2-') => {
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
after(() => { for (const dir of temps) rmSync(dir, { recursive: true, force: true }); });

test('drive-detect: candidatos típicos, sugerencia y estructura bridge/ con slug', () => {
  const home = tempDir();
  const win = driveCandidates({ home, platform: 'win32', env: {} });
  for (const expected of [
    path.join(home, 'Google Drive'),
    path.join(home, 'GoogleDrive'),
    path.join(home, 'Google-Drive'),
    'G:\\Mi unidad',
    'G:\\My Drive',
  ]) assert.ok(win.includes(expected), `falta candidato: ${expected}`);

  const linux = driveCandidates({ home, platform: 'linux', env: {} });
  assert.equal(linux.includes(path.win32.join('G:\\', 'Mi unidad')), false);
  assert.deepEqual(detectDriveRoots({ home, platform: 'linux', env: {} }), []);
  assert.equal(suggestBridgeDir({ home, platform: 'linux', env: {} }).bridgeDir, path.join(home, 'Google-Drive', 'bridge'));

  const googleDrive = path.join(home, 'Google Drive');
  mkdirSync(googleDrive, { recursive: true });
  assert.ok(detectDriveRoots({ home, platform: 'linux', env: {} }).includes(googleDrive));
  assert.equal(suggestBridgeDir({ home, platform: 'linux', env: {} }).bridgeDir, path.join(googleDrive, 'bridge'));

  const macHome = tempDir();
  const cloudDrive = path.join(macHome, 'Library', 'CloudStorage', 'GoogleDrive-demo', 'My Drive');
  mkdirSync(cloudDrive, { recursive: true });
  assert.ok(detectDriveRoots({ home: macHome, platform: 'darwin', env: {} }).includes(cloudDrive));

  const bridgeDir = path.join(tempDir(), 'bridge');
  const created = ensureBridgeStructure(bridgeDir, { projectSlug: 'mi-proyecto' });
  for (const sub of ['outbox', 'inbox', 'ingested', 'failed']) {
    assert.ok(existsSync(path.join(bridgeDir, sub)), `falta ${sub}`);
    assert.ok(existsSync(path.join(bridgeDir, 'mi-proyecto', sub)), `falta proyecto/${sub}`);
  }
  assert.equal(created.projectSlug, 'mi-proyecto');
  assert.equal(validateProjectSlug('mi-proyecto').ok, true);
  assert.equal(validateProjectSlug('outbox').ok, false);
  assert.equal(validateProjectSlug('../malo').ok, false);
  assert.throws(() => ensureBridgeStructure(bridgeDir, { projectSlug: 'inbox' }), /reservado/);
});

test('mcp-installer: backup .bak.<ts> y merge no destructivo en los agentes JSON (Codex usa TOML)', () => {
  for (const agent of AGENT_NAMES.filter((name) => name !== 'codex')) {
    const baseDir = tempDir();
    const file = getAgentConfigPath(agent, baseDir);
    mkdirSync(path.dirname(file), { recursive: true });
    const original = agent === 'opencode'
      ? {
          $schema: 'https://opencode.ai/config.json',
          theme: 'dark',
          mcp: { servers: { 'other-mcp': { type: 'local', command: ['npx', 'other'] } } },
        }
      : { theme: 'dark', mcpServers: { 'other-mcp': { command: 'npx', args: ['other'] } } };
    writeFileSync(file, `${JSON.stringify(original, null, 2)}\n`);
    const opts = { agents: [agent], baseDir, repoRoot: REPO_ROOT, apiUrl: 'http://127.0.0.1:4399' };

    const [result] = installMcp(opts);
    assert.equal(result.agent, agent);
    assert.equal(result.status, 'updated', `${agent}: ${result.error || ''}`);
    assert.ok(result.backup && existsSync(result.backup), `backup ${agent}`);
    assert.match(path.basename(result.backup), /\.bak\.\d+$/);
    assert.deepEqual(JSON.parse(readFileSync(result.backup, 'utf8')), original);

    const merged = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(merged.theme, 'dark');
    const launcher = path.join(baseDir, '.bridge-agents', 'mcp-server.cjs');
    assert.ok(existsSync(launcher));
    if (agent === 'opencode') {
      assert.ok(merged.mcp.servers['other-mcp']);
      const entry = merged.mcp.servers['bridge-agents'];
      assert.equal(entry.type, 'local');
      assert.deepEqual(entry.command, ['node', launcher]);
      assert.equal(entry.environment.BRIDGE_API_URL, 'http://127.0.0.1:4399');
    } else {
      assert.ok(merged.mcpServers['other-mcp']);
      const entry = merged.mcpServers['bridge-agents'];
      assert.equal(entry.command, 'node');
      assert.deepEqual(entry.args, [launcher]);
      assert.equal(entry.env.BRIDGE_API_URL, 'http://127.0.0.1:4399');
    }
    const [again] = installMcp(opts);
    assert.equal(again.status, 'unchanged');
    assert.equal(again.backup, undefined);
  }
});

test('mcp-installer: crea archivos nuevos, soporta --agents y no pisa JSON inválido', () => {
  const baseDir = tempDir();
  const results = installMcp({ agents: parseAgents('all'), baseDir, repoRoot: REPO_ROOT });
  assert.deepEqual(results.map((item) => item.agent), AGENT_NAMES);
  assert.equal(results.every((item) => item.status === 'created' || item.status === 'unchanged'), true);
  assert.equal(results.some((item) => item.status === 'created'), true);
  assert.equal(results.every((item) => !item.backup), true);
  for (const agent of AGENT_NAMES) {
    assert.ok(existsSync(getAgentConfigPath(agent, baseDir)), agent);
  }
  const shared = JSON.parse(readFileSync(getAgentConfigPath('cursor', baseDir), 'utf8'));
  assert.ok(shared.mcpServers['bridge-agents']);
  assert.match(readFileSync(getAgentConfigPath('codex', baseDir), 'utf8'), /\[mcp_servers\.bridge-agents\]/);
  assert.equal(inspectMcpConfigs(baseDir).every((item) => item.configured), true);
  assert.deepEqual(parseAgents('claude,opencode'), ['claude', 'opencode']);
  assert.deepEqual(parseAgents('none'), []);
  assert.throws(() => parseAgents('inventado'), /desconocido/i);

  const badBase = tempDir();
  const badFile = getAgentConfigPath('claude', badBase);
  writeFileSync(badFile, '{ roto');
  const [bad] = installMcp({ agents: ['claude'], baseDir: badBase, repoRoot: REPO_ROOT });
  assert.equal(bad.status, 'error');
  assert.equal(readFileSync(badFile, 'utf8'), '{ roto');
});

test('init --yes crea Drive, .env, token, MCP y bloque Gemini en directorios temporales', async () => {
  const work = tempDir('bridge-b2-init-');
  const envFile = path.join(work, '.env');
  const baseDir = path.join(work, 'home');
  mkdirSync(baseDir);
  const driveDir = path.join(work, 'drive', 'bridge');
  const projectsRoot = path.join(work, 'proyectos');
  mkdirSync(projectsRoot);
  const out = collector();
  const result = await runInit([
    '--yes', '--drive-dir', driveDir, '--projects-root', projectsRoot,
    '--env-path', envFile, '--base-dir', baseDir,
    '--agents', 'claude,opencode', '--remote',
    '--email', 'demo@example.com', '--smtp-pass', 'app-pass-demo',
    '--slug', 'demo', '--port', '4399',
  ], {
    cwd: work,
    output: out,
    env: {},
    home: path.join(work, 'home'),
    copyToClipboard: async () => ({ ok: true, method: 'mock' }),
  });

  assert.equal(result.ok, true);
  for (const sub of ['outbox', 'inbox', 'ingested', 'failed']) {
    assert.ok(existsSync(path.join(driveDir, sub)), `falta ${sub}`);
    assert.ok(existsSync(path.join(driveDir, 'demo', sub)), `falta demo/${sub}`);
  }
  const vars = parseEnvText(readFileSync(envFile, 'utf8'));
  assert.equal(vars.BRIDGE_DRIVE_DIR, driveDir);
  assert.equal(vars.BRIDGE_PROJECTS_ROOT, projectsRoot);
  assert.equal(vars.BRIDGE_DRY_RUN, 'false');
  assert.equal(vars.BRIDGE_ENABLE_NGROK, 'false');
  assert.equal(vars.BRIDGE_AUTO_MODE, 'true');
  assert.equal(vars.PORT, '4399');
  assert.equal(vars.BRIDGE_API_URL, 'http://127.0.0.1:4399');
  assert.ok(vars.BRIDGE_ACCESS_TOKEN.length >= 32);
  assert.equal(vars.SMTP_USER, 'demo@example.com');
  assert.equal(vars.SMTP_TO, 'demo@example.com');
  assert.equal(vars.SMTP_PASS, 'app-pass-demo');
  assert.equal(result.backup, null);
  assert.ok(existsSync(path.join(baseDir, '.claude.json')));
  assert.ok(existsSync(path.join(baseDir, '.config', 'opencode', 'opencode.json')));
  assert.equal(existsSync(path.join(baseDir, '.cursor', 'mcp.json')), false);
  assert.equal(existsSync(path.join(baseDir, '.gemini', 'config', 'mcp_config.json')), false);
  assert.equal(result.clipboard.ok, true);
  assert.ok(result.geminiBlock.includes('Crea o guarda en Gemini una skill llamada "bridge-agentes"'));
  assert.ok(result.geminiBlock.includes('name: bridge-agentes'));
  assert.ok(result.geminiBlock.includes(driveDir));
  assert.ok(result.geminiBlock.includes('subject:"[BRIDGE-NEON] <slug-proyecto>/"'));
  assert.ok(out.text.includes(driveDir));
  assert.match(out.text, /portapapeles.*Ctrl\+V/);
  assert.match(out.text, /npx github:Narizaico-code\/bridge-agents start/);
});

test('init --yes hace backup del .env existente, conserva ajenas y maneja token/ngrok', async () => {
  const work = tempDir();
  const envFile = path.join(work, '.env');
  const original = 'MY_CUSTOM=keep-me\nBRIDGE_DRIVE_DIR=viejo\n';
  writeFileSync(envFile, original);
  const baseDir = path.join(work, 'home');
  mkdirSync(baseDir);
  const driveDir = path.join(work, 'nuevo-drive');
  const common = ['--yes', '--drive-dir', driveDir, '--projects-root', path.join(work, 'proj'), '--base-dir', baseDir, '--agents', 'none'];

  const result = await runInit([...common, '--env-path', envFile], {
    cwd: work,
    output: collector(),
    env: {},
    home: baseDir,
    copyToClipboard: async () => ({ ok: true, method: 'mock' }),
  });
  assert.equal(result.ok, true);
  assert.ok(result.backup && existsSync(result.backup));
  assert.match(path.basename(result.backup), /\.env\.bak\.\d+$/);
  assert.equal(readFileSync(result.backup, 'utf8'), original);
  const vars = parseEnvText(readFileSync(envFile, 'utf8'));
  assert.equal(vars.MY_CUSTOM, 'keep-me');
  assert.equal(vars.BRIDGE_DRIVE_DIR, driveDir);
  assert.ok(vars.BRIDGE_ACCESS_TOKEN.length >= 32);
  assert.equal(vars.BRIDGE_ENABLE_NGROK, 'false');
  assert.equal(vars.BRIDGE_DRY_RUN, 'false');
  assert.equal(vars.BRIDGE_AUTO_MODE, 'true');
  assert.equal(result.mcpResults.length, 0);

  const envFile2 = path.join(work, 'second.env');
  const r2 = await runInit([...common, '--env-path', envFile2, '--ngrok'], {
    cwd: work,
    output: collector(),
    env: {},
    home: baseDir,
    copyToClipboard: async () => ({ ok: true, method: 'mock' }),
  });
  assert.equal(r2.ok, true);
  const v2 = parseEnvText(readFileSync(envFile2, 'utf8'));
  assert.equal(v2.BRIDGE_ENABLE_NGROK, 'true');
  assert.ok(v2.BRIDGE_ACCESS_TOKEN.length >= 32);
  assert.equal(parseInitArgs(['--no-mcp']).agents, 'none');
});

test('doctor: verifica node, .env, rutas, token/ngrok, terminales y MCP', () => {
  const work = tempDir();
  const driveDir = path.join(work, 'drive');
  const projectsRoot = path.join(work, 'proj');
  mkdirSync(driveDir);
  mkdirSync(projectsRoot);
  const envFile = path.join(work, '.env');
  const lines = [
    'PORT=4310',
    `BRIDGE_DRIVE_DIR=${driveDir}`,
    `BRIDGE_PROJECTS_ROOT=${projectsRoot}`,
    'BRIDGE_DRY_RUN=true',
    'BRIDGE_ACCESS_TOKEN=token-largo-seguro-de-prueba-123456',
    'BRIDGE_ENABLE_NGROK=false',
    '',
  ];
  writeFileSync(envFile, lines.join('\n'));
  const baseDir = path.join(work, 'home');
  mkdirSync(baseDir);
  installMcp({ agents: ['claude', 'opencode'], baseDir, repoRoot: REPO_ROOT });
  const base = { cwd: work, baseDir, env: {}, nodeVersion: '24.22.2', commandCheck: () => true, output: collector() };
  const check = (result, id) => result.checks.find((item) => item.id === id);

  const out = collector();
  const result = runDoctor({ ...base, envFile, platform: 'win32', nodeVersion: '22.13.0', output: out });
  assert.equal(result.ok, true);
  for (const id of ['node', 'env', 'drive', 'projects', 'access', 'wezterm', 'powershell', 'mcp:claude', 'mcp:opencode']) {
    assert.equal(check(result, id).status, 'ok', id);
  }
  assert.equal(check(result, 'mcp:cursor').status, 'info');
  assert.match(out.text, /doctor/i);

  const old = runDoctor({ ...base, envFile, platform: 'win32', nodeVersion: '20.11.0' });
  assert.equal(old.ok, false);
  assert.equal(check(old, 'node').status, 'fail');

  const badEnv = path.join(work, 'bad.env');
  writeFileSync(badEnv, [
    `BRIDGE_DRIVE_DIR=${driveDir}`, `BRIDGE_PROJECTS_ROOT=${projectsRoot}`,
    'BRIDGE_ENABLE_NGROK=true', 'BRIDGE_ACCESS_TOKEN=', '',
  ].join('\n'));
  const bad = runDoctor({ ...base, envFile: badEnv, platform: 'win32' });
  assert.equal(bad.ok, false);
  assert.equal(check(bad, 'access').status, 'fail');

  const localEnv = path.join(work, 'local.env');
  writeFileSync(localEnv, [
    `BRIDGE_DRIVE_DIR=${driveDir}`, `BRIDGE_PROJECTS_ROOT=${projectsRoot}`,
    'BRIDGE_ENABLE_NGROK=false', 'BRIDGE_ACCESS_TOKEN=', '',
  ].join('\n'));
  const local = runDoctor({ ...base, envFile: localEnv, platform: 'win32', commandCheck: () => false });
  assert.equal(local.ok, true);
  assert.equal(check(local, 'access').status, 'warn');
  assert.equal(check(local, 'wezterm').status, 'warn');

  const linuxOut = collector();
  const linux = runDoctor({ ...base, envFile, platform: 'linux', commandCheck: () => false, output: linuxOut });
  assert.equal(linux.ok, true);
  assert.equal(check(linux, 'platform').status, 'info');
  assert.match(check(linux, 'platform').detail, /Linux|macOS/);
  assert.equal(check(linux, 'powershell').status, 'info');

  const noEnv = runDoctor({ ...base, envFile: path.join(work, 'no-existe.env'), platform: 'win32' });
  assert.equal(noEnv.ok, false);
  assert.equal(check(noEnv, 'env').status, 'fail');
});

test('CLI bin: --version, --help, errores, start y subcomando mcp por stdio', async () => {
  const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'bridge-agents');
  assert.equal(pkg.private, undefined);
  assert.equal(pkg.bin['bridge-agents'], './bin/bridge-agents.js');
  const bin = path.join(REPO_ROOT, 'bin', 'bridge-agents.js');
  const version = spawnSync(process.execPath, [bin, '--version'], { encoding: 'utf8', timeout: 10000 });
  assert.equal(version.status, 0);
  assert.equal(version.stdout.trim(), pkg.version);
  const help = spawnSync(process.execPath, [bin, '--help'], { encoding: 'utf8', timeout: 10000 });
  assert.equal(help.status, 0);
  for (const word of ['init', 'start', 'doctor', 'mcp']) assert.match(help.stdout, new RegExp(word));
  const unknown = spawnSync(process.execPath, [bin, 'nope'], { encoding: 'utf8', timeout: 10000 });
  assert.equal(unknown.status, 1);
  assert.equal(parseStartArgs(['--port', '4400']).port, 4400);
  assert.throws(() => parseStartArgs(['--port', '99999']), /inválido/);

  const cliWork = tempDir();
  const cliEnv = path.join(cliWork, '.env');
  const cliBase = path.join(cliWork, 'home');
  const cliInit = spawnSync(process.execPath, [
    bin, 'init', '--yes', '--drive-dir', path.join(cliWork, 'drive'),
    '--projects-root', path.join(cliWork, 'proj'), '--env-path', cliEnv,
    '--base-dir', cliBase, '--agents', 'none',
  ], { cwd: cliWork, encoding: 'utf8', timeout: 15000 });
  assert.equal(cliInit.status, 0, cliInit.stderr);
  const cliVars = parseEnvText(readFileSync(cliEnv, 'utf8'));
  assert.equal(cliVars.BRIDGE_ENABLE_NGROK, 'false');
  assert.equal(cliVars.BRIDGE_DRY_RUN, 'false');
  const cliDoctor = spawnSync(process.execPath, [
    bin, 'doctor', '--env-path', cliEnv, '--base-dir', cliBase,
  ], { cwd: cliWork, encoding: 'utf8', timeout: 15000 });
  assert.equal(cliDoctor.status, 0, cliDoctor.stderr);

  const child = spawn(process.execPath, [bin, 'mcp'], { cwd: REPO_ROOT, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  child.stderr.resume();
  const response = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout mcp')), 15000);
    let buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      const line = buffer.split('\n').find((item) => item.trim());
      if (line) { clearTimeout(timer); resolve(JSON.parse(line)); }
    });
    child.once('error', reject);
    child.stdin.write('{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n');
  });
  child.stdin.end();
  await new Promise((resolve) => child.once('exit', resolve));
  assert.equal(response.id, 1);
  assert.deepEqual(response.result.tools.map((tool) => tool.name), [
    'bridge_send_message', 'bridge_request_session', 'bridge_check_status',
  ]);
});

test('npm pack --dry-run: files whitelist y paquete sin .env, data/, briefs ni tests', () => {
  const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.deepEqual(pkg.files, [
    'bin/', 'configs/', 'docs/gemini-skill/', 'helpers/', 'mcp/', 'middlewares/',
    'public/', 'scripts/', 'src/', 'index.js', '.env.example', 'README.md', 'LICENSE*',
  ]);
  const res = process.platform === 'win32'
    ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm pack --dry-run --json'], {
        cwd: REPO_ROOT, encoding: 'utf8', timeout: 60000, windowsHide: true,
      })
    : spawnSync('npm', ['pack', '--dry-run', '--json'], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 60000 });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const parsed = JSON.parse(res.stdout);
  const files = (parsed[0]?.files || []).map((item) => item.path.replaceAll('\\', '/'));
  assert.ok(files.length > 0);
  for (const expected of [
    'package.json', 'bin/bridge-agents.js', 'src/cli/init.js', 'src/cli/doctor.js',
    'src/cli/mcp-installer.js', 'src/cli/drive-detect.js', 'src/cli/start.js',
    'mcp/server.js', 'docs/gemini-skill/SKILL.md', 'scripts/start-hidden.ps1', '.env.example',
  ]) assert.ok(files.includes(expected), `falta en el paquete: ${expected}`);
  for (const file of files) {
    assert.equal(file === '.env' || (file.startsWith('.env.') && file !== '.env.example'), false, `privado: ${file}`);
    assert.equal(file.startsWith('data/'), false, `privado: ${file}`);
    assert.equal(file.startsWith('test/') || file.startsWith('test-helpers/'), false, `test: ${file}`);
    assert.equal(file.startsWith('docs/') && !file.startsWith('docs/gemini-skill/'), false, `docs privado: ${file}`);
    assert.equal(file.endsWith('.pem') || file.endsWith('.key') || file.endsWith('.bak'), false, `secreto: ${file}`);
    assert.equal(file.endsWith('.ps1') && !file.startsWith('scripts/'), false, `script local: ${file}`);
  }
});
