'use strict';

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { defaultHomeEnvFile, loadEnv, resolveEnvFile } from '../configs/load-env.js';
import { copyToClipboard } from '../src/cli/clipboard.js';
import { runDoctor } from '../src/cli/doctor.js';
import { parseEnvText } from '../src/cli/env-file.js';
import { GMAIL_APP_PASSWORD_URL, runInit } from '../src/cli/init.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temps = [];
const tempDir = (label = 'bridge-b7-') => {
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
function promptResponder(answers, asked = []) {
  return async (prompt) => {
    asked.push(prompt);
    for (const [pattern, answer] of answers) {
      if (pattern.test(prompt)) return typeof answer === 'function' ? answer(prompt) : answer;
    }
    return '';
  };
}
const detectedFor = (...installed) => Object.fromEntries(
  ['claude', 'opencode', 'cursor', 'grok', 'antigravity', 'codex']
    .map((agent) => [agent, { installed: installed.includes(agent) }]),
);
const mockClipboard = (copies) => async (text, opts) => {
  copies.push({ text, opts });
  return { ok: true, method: 'mock' };
};
after(() => { for (const dir of temps) rmSync(dir, { recursive: true, force: true }); });

test('init interactivo ultra-corto: exactamente 3 pasos, defaults automáticos, cierre corto y portapapeles', async () => {
  const work = tempDir();
  const home = path.join(work, 'home');
  mkdirSync(home, { recursive: true });
  const asked = [];
  const copies = [];
  const output = collector();
  const ask = promptResponder([
    [/Correo de Gmail/, 'demo@example.com'],
    [/Contraseña de Aplicación/, 'app-pass-demo'],
    [/Selecciona números o nombres/, 'claude,codex'],
  ], asked);
  const result = await runInit([], {
    cwd: work,
    output,
    input: new PassThrough(),
    home,
    env: {},
    platform: 'linux',
    detectRoots: () => [],
    detectAgents: () => detectedFor('claude', 'codex'),
    ask,
    copyToClipboard: mockClipboard(copies),
  });

  assert.equal(result.ok, true, output.text);
  assert.equal(asked.length, 3, JSON.stringify(asked));
  assert.match(asked[0], /Correo de Gmail/);
  assert.equal(/\[/.test(asked[0]), false, 'sin corchetes raros si el correo está vacío por defecto');
  assert.match(asked[1], /Contraseña de Aplicación de 16 letras/);
  assert.match(asked[2], /Selecciona números o nombres/);
  for (const pattern of [
    /Ruta local de la carpeta bridge/,
    /Nombre corto del primer proyecto/,
    /Ruta de tu carpeta raíz de proyectos/,
    /Puerto local de la Aduana/,
    /¿Vas a abrir la Aduana desde otro dispositivo/,
    /avisos automáticos por correo/,
    /¿Aplicar esta configuración\?/,
  ]) {
    assert.equal(asked.some((prompt) => pattern.test(prompt)), false, `pregunta eliminada: ${pattern}`);
  }

  const driveDir = path.join(home, 'Google-Drive', 'bridge');
  const envFile = path.join(home, '.bridge-agents', '.env');
  assert.equal(result.envFile, envFile);
  assert.equal(result.driveDir, driveDir);
  assert.equal(result.projectsRoot, path.join(home, 'Proyectos'));
  assert.ok(existsSync(envFile));
  assert.equal(existsSync(path.join(work, '.env')), false);
  for (const sub of ['outbox', 'inbox', 'ingested', 'failed']) {
    assert.ok(existsSync(path.join(driveDir, sub)), `falta ${sub}`);
  }
  assert.ok(existsSync(path.join(driveDir, 'GEMINI-SKILL.md')));

  const vars = parseEnvText(readFileSync(envFile, 'utf8'));
  assert.equal(vars.PORT, '4310');
  assert.equal(vars.BRIDGE_API_URL, 'http://127.0.0.1:4310');
  assert.equal(vars.BRIDGE_DRIVE_DIR, driveDir);
  assert.equal(vars.BRIDGE_PROJECTS_ROOT, path.join(home, 'Proyectos'));
  assert.equal(vars.BRIDGE_DRY_RUN, 'false');
  assert.equal(vars.BRIDGE_ENABLE_NGROK, 'false');
  assert.equal(vars.BRIDGE_AUTO_MODE, 'true');
  assert.ok(vars.BRIDGE_ACCESS_TOKEN.length >= 32, 'token generado automáticamente');
  assert.equal(vars.SMTP_USER, 'demo@example.com');
  assert.equal(vars.SMTP_TO, 'demo@example.com');
  assert.equal(vars.SMTP_PASS, 'app-pass-demo');
  assert.deepEqual(result.agents, ['claude', 'codex']);
  assert.ok(existsSync(path.join(home, '.claude.json')));
  assert.ok(existsSync(path.join(home, '.codex', 'config.toml')));

  assert.ok(output.text.includes('directo desde tu PC a tu propio Gmail para despertar a Gemini'));
  assert.ok(output.text.includes(GMAIL_APP_PASSWORD_URL));
  assert.ok(output.text.includes('portapapeles'));
  assert.ok(output.text.includes('Ctrl+V'));
  assert.ok(output.text.includes('npx github:Narizaico-code/bridge-agents start'));
  assert.ok(output.text.includes('MISMA cuenta de Google'));

  assert.equal(copies.length, 1);
  const block = copies[0].text;
  const skill = readFileSync(path.join(REPO_ROOT, 'docs', 'gemini-skill', 'SKILL.md'), 'utf8').trim();
  assert.ok(block.includes(skill), 'el bloque debe incluir el SKILL.md completo');
  assert.ok(block.includes('skill llamada "bridge-agentes"'));
  assert.ok(block.includes(driveDir));
  assert.ok(block.includes('subject:"[BRIDGE-NEON] <slug-proyecto>/"'));
  assert.equal(result.clipboard.ok, true);
  assert.equal(result.geminiBlock, block);

  const closing = output.text.slice(output.text.indexOf('Listo:')).trim().split(/\r?\n/);
  assert.ok(closing.length >= 4 && closing.length <= 8, `cierre de ${closing.length} líneas`);
  assert.match(closing[0], /bridge\//);
  assert.match(closing[0], /\.bridge-agents/);
});

test('init interactivo: correo vacío omite la contraseña y no escribe variables SMTP', async () => {
  const work = tempDir();
  const home = path.join(work, 'home');
  mkdirSync(home, { recursive: true });
  const asked = [];
  const output = collector();
  const result = await runInit([], {
    cwd: work,
    output,
    input: new PassThrough(),
    home,
    env: {},
    platform: 'linux',
    detectRoots: () => [],
    detectAgents: () => detectedFor(),
    ask: promptResponder([
      [/Correo de Gmail/, ''],
      [/Selecciona números o nombres/, 'none'],
    ], asked),
    copyToClipboard: mockClipboard([]),
  });
  assert.equal(result.ok, true, output.text);
  assert.equal(asked.length, 2, JSON.stringify(asked));
  assert.equal(asked.some((prompt) => /Contraseña de Aplicación/.test(prompt)), false);
  assert.equal(output.text.includes(GMAIL_APP_PASSWORD_URL), false, 'enlace solo si hay correo');
  const vars = parseEnvText(readFileSync(path.join(home, '.bridge-agents', '.env'), 'utf8'));
  assert.equal(vars.SMTP_USER, undefined);
  assert.equal(vars.SMTP_TO, undefined);
  assert.equal(vars.SMTP_PASS, undefined);
  assert.deepEqual(result.agents, []);
});

test('init: cancelar (abort/Ctrl+C) durante las preguntas no toca el disco', async () => {
  const work = tempDir();
  const home = path.join(work, 'home');
  mkdirSync(home, { recursive: true });
  const output = collector();
  const result = await runInit([], {
    cwd: work,
    output,
    input: new PassThrough(),
    home,
    env: {},
    platform: 'linux',
    detectRoots: () => [],
    ask: async () => {
      const error = new Error('cancelado');
      error.name = 'AbortError';
      throw error;
    },
    copyToClipboard: mockClipboard([]),
  });
  assert.equal(result.cancelled, true);
  assert.equal(existsSync(path.join(home, 'Google-Drive', 'bridge')), false);
  assert.equal(existsSync(path.join(home, '.bridge-agents', '.env')), false);
  assert.equal(existsSync(path.join(home, '.claude.json')), false);
  assert.equal(existsSync(path.join(home, '.config', 'opencode', 'opencode.json')), false);
  assert.match(output.text, /Cancelado\. No se creó ni modificó ningún archivo/);
});

test('init por stream no-TTY: correo, contraseña y selección de agente con líneas precargadas', async () => {
  const work = tempDir();
  const home = path.join(work, 'home');
  mkdirSync(home, { recursive: true });
  const input = new PassThrough();
  input.end('demo@example.com\napp-pass-stream\nclaude\n');
  const output = collector();
  const result = await runInit([], {
    cwd: work,
    output,
    input,
    home,
    env: {},
    platform: 'linux',
    detectRoots: () => [],
    detectAgents: () => detectedFor('claude'),
    copyToClipboard: mockClipboard([]),
  });
  assert.equal(result.ok, true, output.text);
  assert.deepEqual(result.agents, ['claude']);
  const vars = parseEnvText(readFileSync(path.join(home, '.bridge-agents', '.env'), 'utf8'));
  assert.equal(vars.SMTP_USER, 'demo@example.com');
  assert.equal(vars.SMTP_PASS, 'app-pass-stream');
  assert.equal(vars.PORT, '4310');
});

test('init desde otro cwd (tipo System32) guarda .env en ~/.bridge-agents/.env y doctor lo encuentra', async () => {
  const work = tempDir();
  const home = path.join(work, 'home');
  const systemDir = path.join(work, 'Windows', 'System32');
  mkdirSync(home, { recursive: true });
  mkdirSync(systemDir, { recursive: true });
  const result = await runInit(['--yes', '--skip-install', '--agents', 'codex'], {
    cwd: systemDir,
    output: collector(),
    input: new PassThrough(),
    home,
    env: {},
    platform: 'linux',
    detectRoots: () => [],
    copyToClipboard: mockClipboard([]),
  });
  assert.equal(result.ok, true, JSON.stringify(result.mcpResults));
  const envFile = path.join(home, '.bridge-agents', '.env');
  assert.equal(result.envFile, envFile);
  assert.ok(existsSync(envFile));
  assert.equal(existsSync(path.join(systemDir, '.env')), false, 'nunca escribe .env en process.cwd()');
  const vars = parseEnvText(readFileSync(envFile, 'utf8'));
  assert.equal(vars.BRIDGE_DRIVE_DIR, path.join(home, 'Google-Drive', 'bridge'));
  assert.equal(vars.BRIDGE_PROJECTS_ROOT, path.join(home, 'Proyectos'));
  assert.equal(vars.PORT, '4310');
  assert.ok(vars.BRIDGE_ACCESS_TOKEN.length >= 32);
  const codexFile = path.join(home, '.codex', 'config.toml');
  assert.ok(existsSync(codexFile));
  assert.match(readFileSync(codexFile, 'utf8'), /\[mcp_servers\.bridge-agents\]/);

  const otherCwd = path.join(work, 'otra-carpeta');
  mkdirSync(otherCwd);
  const doctor = runDoctor({
    cwd: otherCwd,
    home,
    env: {},
    platform: 'linux',
    nodeVersion: '24.22.2',
    commandCheck: () => false,
    output: collector(),
  });
  assert.equal(doctor.envFile, envFile);
  assert.equal(doctor.checks.find((check) => check.id === 'env').status, 'ok');
  assert.equal(doctor.checks.find((check) => check.id === 'drive').status, 'ok');
  assert.equal(doctor.checks.find((check) => check.id === 'access').status, 'ok');
  assert.equal(doctor.ok, true);
});

test('resolución de .env: ./.env local tiene prioridad, fallback ~/.bridge-agents/.env y carga real', () => {
  const work = tempDir();
  const home = path.join(work, 'home');
  const local = path.join(work, 'local');
  const other = path.join(work, 'other');
  mkdirSync(path.join(home, '.bridge-agents'), { recursive: true });
  mkdirSync(local);
  mkdirSync(other);
  assert.equal(defaultHomeEnvFile(home), path.join(home, '.bridge-agents', '.env'));
  const homeEnv = defaultHomeEnvFile(home);
  writeFileSync(homeEnv, 'BRIDGE_B7_TEST=home\n');
  writeFileSync(path.join(local, '.env'), 'BRIDGE_B7_TEST=local\n');
  assert.equal(resolveEnvFile({ cwd: other, home }), homeEnv);
  assert.equal(resolveEnvFile({ cwd: local, home }), path.join(local, '.env'));
  assert.equal(resolveEnvFile({ cwd: other, home, envFile: 'custom.env' }), path.join(other, 'custom.env'));

  const key = 'BRIDGE_B7_TEST';
  const previous = process.env[key];
  try {
    delete process.env[key];
    loadEnv({ cwd: other, home });
    assert.equal(process.env[key], 'home');
    delete process.env[key];
    loadEnv({ cwd: local, home });
    assert.equal(process.env[key], 'local');
    process.env[key] = 'preset';
    loadEnv({ cwd: local, home });
    assert.equal(process.env[key], 'preset', 'no pisa variables ya definidas en el entorno');
  } finally {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }

  const childHome = path.join(work, 'home-child');
  mkdirSync(path.join(childHome, '.bridge-agents'), { recursive: true });
  const childDrive = path.join(childHome, 'Google-Drive', 'bridge');
  writeFileSync(
    defaultHomeEnvFile(childHome),
    `PORT=4321\nBRIDGE_DRIVE_DIR=${childDrive}\n`,
  );
  const configPath = pathToFileURL(path.join(REPO_ROOT, 'configs', 'config.js')).href;
  const childEnv = { ...process.env, HOME: childHome, USERPROFILE: childHome };
  for (const keyName of ['PORT', 'BRIDGE_DRIVE_DIR', 'BRIDGE_PROJECTS_ROOT', 'BRIDGE_API_URL', 'BRIDGE_B7_TEST']) {
    delete childEnv[keyName];
  }
  const script = `import { config } from ${JSON.stringify(configPath)}; console.log(JSON.stringify({ port: config.port, driveDir: config.bridge.driveDir }));`;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: other,
    env: childEnv,
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
  });
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout.trim()), {
    port: 4321,
    driveDir: childDrive,
  });
});

test('portapapeles: Windows PowerShell, fallback clip.exe UTF-16LE, macOS, Linux y fallo silencioso', () => {
  const text = 'Guía de Gemini: ñ á é ü';
  const calls = [];
  const runnerFor = (responses, record = calls) => (command, args, options) => {
    record.push({ command, args, input: Buffer.isBuffer(options.input) ? options.input : Buffer.from(options.input || '') });
    const reply = responses[command];
    if (typeof reply === 'function') return reply(command, args, options);
    return reply || { status: 1, error: new Error('ENOENT') };
  };

  const okCalls = [];
  const win = copyToClipboard(text, {
    platform: 'win32',
    runner: runnerFor({ powershell: { status: 0 } }, okCalls),
  });
  assert.deepEqual(win, { ok: true, method: 'powershell' });
  assert.equal(okCalls[0].command, 'powershell');
  assert.ok(okCalls[0].args.includes('-NoProfile'));
  assert.ok(okCalls[0].args.includes('-EncodedCommand'));
  assert.equal(okCalls[0].input.toString('utf8'), text);

  const fallbackCalls = [];
  const winFallback = copyToClipboard(text, {
    platform: 'win32',
    runner: runnerFor({ powershell: { status: 1 }, 'clip.exe': { status: 0 } }, fallbackCalls),
  });
  assert.deepEqual(winFallback, { ok: true, method: 'clip.exe' });
  const clipCall = fallbackCalls.find((call) => call.command === 'clip.exe');
  assert.equal(clipCall.input.toString('utf16le'), text);
  assert.equal(clipCall.input[0] === 0xff && clipCall.input[1] === 0xfe, false, 'sin BOM');

  const macCalls = [];
  assert.deepEqual(copyToClipboard(text, {
    platform: 'darwin',
    runner: runnerFor({ pbcopy: { status: 0 } }, macCalls),
  }), { ok: true, method: 'pbcopy' });
  assert.equal(macCalls[0].input.toString('utf8'), text);

  const linuxCalls = [];
  const linux = copyToClipboard(text, {
    platform: 'linux',
    runner: runnerFor({
      'wl-copy': { status: 1 },
      xclip: { status: 0 },
      xsel: { status: 0 },
    }, linuxCalls),
  });
  assert.deepEqual(linux, { ok: true, method: 'xclip' });
  assert.deepEqual(linuxCalls.map((call) => call.command), ['wl-copy', 'xclip']);
  assert.deepEqual(linuxCalls[1].args, ['-selection', 'clipboard']);

  const silent = copyToClipboard(text, { platform: 'linux', runner: () => ({ status: 1 }) });
  assert.equal(silent.ok, false);
  assert.equal(silent.method, null);
  assert.equal(copyToClipboard('', { platform: 'win32' }).ok, false);
});
