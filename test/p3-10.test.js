'use strict';

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { appendStartupLine, fileSize, rotateLogFile, startupLine } from '../src/log-rotation.js';
import { formatCrash, installProcessLogger, toError } from '../src/process-logger.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readRepo = (rel) => readFile(path.join(repo, rel), 'utf8');
const ISO = /^\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\] /;

async function tempDir(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'bridge-p3-10-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('rotateLogFile deja intacto un log por debajo de 2 MB', async (t) => {
  const dir = await tempDir(t);
  const file = path.join(dir, 'server.log');
  await writeFile(file, 'linea corta\n');
  const result = await rotateLogFile({ file });
  assert.equal(result.rotated, false);
  assert.equal(result.size, 12);
  assert.equal(await readFile(file, 'utf8'), 'linea corta\n');
});

test('rotateLogFile rota por encima de 2 MB y sobrescribe el respaldo anterior', async (t) => {
  const dir = await tempDir(t);
  const file = path.join(dir, 'server.log');
  await writeFile(file, 'x'.repeat(2048));
  const result = await rotateLogFile({ file, maxBytes: 1024 });
  assert.equal(result.rotated, true);
  assert.equal(result.backup, `${file}.1`);
  assert.equal(await fileSize(file), 0);
  assert.equal((await stat(`${file}.1`)).size, 2048);

  await writeFile(file, 'y'.repeat(3000));
  const segundo = await rotateLogFile({ file, maxBytes: 1024 });
  assert.equal(segundo.rotated, true);
  assert.equal((await readFile(`${file}.1`, 'utf8')).length, 3000);
});

test('rotateLogFile trata un log inexistente como vacío', async (t) => {
  const dir = await tempDir(t);
  const file = path.join(dir, 'nuevo.log');
  assert.equal(await fileSize(file), 0);
  assert.deepEqual(await rotateLogFile({ file }), { rotated: false, size: 0 });
  await assert.rejects(() => rotateLogFile({}), /ruta del log/);
});

test('appendStartupLine escribe timestamp ISO y puerto acumulando líneas', async (t) => {
  const dir = await tempDir(t);
  const file = path.join(dir, 'data', 'server.log');
  const iso = startupLine({ at: new Date('2026-12-10T18:30:00.000Z'), port: 4310 });
  assert.equal(iso, '[2026-12-10T18:30:00.000Z] arranque aduana puerto 4310\n');
  await appendStartupLine(file, { at: new Date('2026-12-10T18:30:00.000Z'), port: 4310 });
  await appendStartupLine(file, { at: new Date('2026-12-10T18:31:00.000Z'), port: 4310, note: 'watchdog' });
  const lineas = (await readFile(file, 'utf8')).trim().split('\n');
  assert.equal(lineas.length, 2);
  assert.match(lineas[1], /^\[2026-12-10T18:31:00\.000Z\] arranque aduana puerto 4310 \(watchdog\)$/);
});

test('formatCrash incluye fecha ISO, tipo y stack completo', () => {
  const error = new Error('boom');
  const texto = formatCrash(error, { type: 'uncaughtException', at: new Date('2026-12-10T18:30:00.000Z') });
  assert.equal(texto.startsWith('[2026-12-10T18:30:00.000Z] uncaughtException: Error: boom'), true);
  assert.match(texto, /\n {4}at /);
  assert.equal(texto.endsWith('\n'), true);
});

test('formatCrash normaliza razones que no son Error', () => {
  assert.match(formatCrash('sin red', { type: 'unhandledRejection' }), ISO);
  assert.match(formatCrash('sin red'), /Error: sin red/);
  assert.match(formatCrash({ code: 'ECONNREFUSED' }), /ECONNREFUSED/);
  assert.equal(toError(42).message, '42');
});

test('installProcessLogger captura ambos eventos y se puede desinstalar', () => {
  const target = new EventEmitter();
  const stderr = [];
  const exits = [];
  target.stderr = { write: (line) => stderr.push(line) };
  target.exit = (code) => exits.push(code);

  const { handlers, uninstall } = installProcessLogger({
    target,
    now: () => new Date('2026-12-10T18:30:00.000Z'),
  });

  target.emit('uncaughtException', new Error('crash'));
  target.emit('unhandledRejection', 'promesa rota', Promise.resolve());
  assert.equal(stderr.length, 2);
  assert.match(stderr[0], /uncaughtException: Error: crash/);
  assert.match(stderr[1], /unhandledRejection: Error: promesa rota/);
  assert.deepEqual(exits, [1]);

  uninstall();
  target.emit('uncaughtException', new Error('otra'));
  assert.equal(stderr.length, 2);
  assert.equal(target.listenerCount('uncaughtException'), 0);
  assert.equal(typeof handlers.unhandledRejection, 'function');
});

test('installProcessLogger no sale del proceso si exitOnUncaught es false', () => {
  const target = new EventEmitter();
  const exits = [];
  const lineas = [];
  target.stderr = { write: (line) => lineas.push(line) };
  target.exit = (code) => exits.push(code);
  const { uninstall } = installProcessLogger({ target, write: (l) => lineas.push(l), exitOnUncaught: false });
  target.emit('uncaughtException', new Error('x'));
  assert.deepEqual(exits, []);
  assert.equal(lineas.length, 1);
  uninstall();
});

test('.gitignore no trackea data/server.log*', async () => {
  const gitignore = await readRepo('.gitignore');
  assert.match(gitignore, /^data\/server\.log\*$/m);
  assert.match(gitignore, /^data\/server\.err\.log$/m);
});

test('index.js registra el logger de crashes al arranque', async () => {
  const index = await readRepo('index.js');
  assert.match(index, /import \{ installProcessLogger \} from '\.\/src\/process-logger\.js';/);
  assert.match(index, /^installProcessLogger\(\);$/m);
});

test('start-hidden.ps1 rota el log, lo redirige y cuida el puerto', async () => {
  const ps1 = await readRepo('scripts/start-hidden.ps1');
  assert.match(ps1, /\$port = 4310/);
  assert.match(ps1, /Test-AduanaPort/);
  // Arranque tras encender la PC: el antiguo `exit 0` temprano dejaba ngrok sin
  // levantar cuando 4310 ya escuchaba, así que el túnel se asegura en cada pasada.
  assert.doesNotMatch(ps1, /if \(Test-AduanaPort \$port\) \{ exit 0 \}/);
  assert.match(ps1, /Ensure-Ngrok/);
  assert.match(ps1, /Stop-StaleNgrok/);
  assert.match(ps1, /Get-NgrokExe/);
  assert.match(ps1, /Microsoft\\WinGet\\Packages/);
  assert.match(ps1, /New-Item -ItemType Directory .*dataDir/);
  assert.match(ps1, /\$maxBytes = 2MB/);
  assert.match(ps1, /rotate-log\.mjs/);
  assert.match(ps1, /server\.log\.1/);
  assert.match(ps1, /1>>"\$logPath" 2>>"\$errPath"/);
  assert.match(ps1, /arranque aduana puerto/);
  assert.match(ps1, /api\/tunnels/);
  assert.match(ps1, /-not \$ngrokUp/);
  assert.doesNotMatch(ps1, /Start-Process[^\n]*-RedirectStandardOutput/);
});

test('install-watchdog.ps1 registra la tarea cada 2 minutos sin admin', async () => {
  const ps1 = await readRepo('scripts/install-watchdog.ps1');
  assert.match(ps1, /\$TaskName = 'BridgeAgentesWatchdog'/);
  assert.match(ps1, /Register-ScheduledTask[\s\S]*-Force/);
  assert.match(ps1, /-Minutes 2/);
  assert.match(ps1, /-AllowStartIfOnBatteries/);
  assert.match(ps1, /-DontStopIfGoingOnBatteries/);
  assert.match(ps1, /-RunLevel Limited/);
  assert.match(ps1, /-Execute 'wscript\.exe'/);
  assert.match(ps1, /\/\/B \/\/Nologo/);
  assert.match(ps1, /watchdog-hidden\.vbs/);
  assert.match(ps1, /start-hidden\.ps1/);
  assert.match(ps1, /schtasks\.exe \/Create/);
  assert.match(ps1, /schtasks\.exe \/Query/);
});

test('watchdog-hidden.vbs lanza start-hidden.ps1 sin consola ni rutas fijas', async () => {
  const vbs = await readRepo('scripts/watchdog-hidden.vbs');
  assert.match(vbs, /CreateObject\("Scripting\.FileSystemObject"\)/);
  assert.match(vbs, /WScript\.ScriptFullName/);
  assert.match(vbs, /start-hidden\.ps1/);
  assert.match(vbs, /CreateObject\("WScript\.Shell"\)\.Run/);
  assert.match(
    vbs,
    /powershell\.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File/,
  );
  assert.match(vbs, /, 0, False/);
  assert.doesNotMatch(vbs, /[A-Za-z]:\\/);
});

test('uninstall-watchdog.ps1 elimina la tarea sin tocar 4310 ni ngrok', async () => {
  const ps1 = await readRepo('scripts/uninstall-watchdog.ps1');
  assert.match(ps1, /Unregister-ScheduledTask -TaskName \$TaskName/);
  assert.match(ps1, /schtasks\.exe \/Delete/);
  assert.doesNotMatch(ps1, /Stop-Process/);
  assert.doesNotMatch(ps1, /ngrok http/);
});

test('rotate-log.mjs usa el helper compartido y rota stdout y stderr', async () => {
  const cli = await readRepo('scripts/rotate-log.mjs');
  assert.match(cli, /import \{ appendStartupLine, rotateLogFile \} from '\.\.\/src\/log-rotation\.js';/);
  assert.match(cli, /'server\.log', 'server\.err\.log'/);
  assert.match(cli, /appendStartupLine\(path\.join\(dataDir, 'server\.log'\)/);
});

function powershellDisponible() {
  if (process.platform !== 'win32') return false;
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'exit 0'], {
      stdio: 'ignore',
      timeout: 30000,
    });
    return true;
  } catch {
    return false;
  }
}

test('los scripts de PowerShell pasan el parser', async (t) => {
  if (!powershellDisponible()) return t.skip('PowerShell no disponible');
  for (const rel of ['scripts/start-hidden.ps1', 'scripts/install-watchdog.ps1', 'scripts/uninstall-watchdog.ps1']) {
    const ruta = path.join(repo, rel).replace(/'/g, "''");
    const comando = [
      '$tokens = $null; $errors = $null;',
      `[void][System.Management.Automation.Language.Parser]::ParseFile('${ruta}', [ref]$tokens, [ref]$errors);`,
      'if ($errors.Count -gt 0) { $errors | ForEach-Object { $_.Message }; exit 1 }',
      'exit 0',
    ].join(' ');
    assert.doesNotThrow(
      () => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', comando], {
        encoding: 'utf8',
        timeout: 60000,
      }),
      `Error de sintaxis en ${rel}`,
    );
  }
});
