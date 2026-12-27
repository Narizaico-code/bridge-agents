'use strict';

import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultHomeEnvFile } from '../../configs/load-env.js';
import { parseEnvText } from './env-file.js';

const repoRootDefault = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const AUTOSTART_HELP = `Uso: bridge-agents autostart <enable|disable|status>

Configura el arranque automático y oculto de bridge-agents al encender Windows
(sin privilegios de administrador):
  enable   Crea ~/.bridge-agents/start-hidden.vbs + start-bridge.cmd y copia el
           acceso en la carpeta Startup del usuario.
  disable  Quita el acceso de Startup y los launchers estables.
  status   Muestra si el autostart está activo y las rutas usadas.
  --help, -h  Muestra esta ayuda
`;

export function defaultAppData(home = os.homedir(), env = process.env) {
  const resolvedHome = path.resolve(home);
  const fromEnv = env?.APPDATA || env?.AppData;
  if (fromEnv) return fromEnv;
  return path.join(resolvedHome, 'AppData', 'Roaming');
}

export function getAutostartPaths(options = {}) {
  const home = path.resolve(options.home || os.homedir());
  const env = options.env || process.env;
  const bridgeDir = path.join(home, '.bridge-agents');
  const vbsPath = path.join(bridgeDir, 'start-hidden.vbs');
  const cmdPath = path.join(bridgeDir, 'start-bridge.cmd');
  const logPath = path.join(bridgeDir, 'server.log');
  const errPath = path.join(bridgeDir, 'server.err.log');
  const appData = options.appData || defaultAppData(home, env);
  const startupDir = options.startupDir
    || path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
  const startupPath = path.join(startupDir, options.startupFile || 'bridge-agents.vbs');
  return {
    home,
    bridgeDir,
    vbsPath,
    cmdPath,
    logPath,
    errPath,
    startupDir,
    startupPath,
  };
}

export function resolveAutostartPort(options = {}) {
  if (options.port !== undefined && options.port !== null && options.port !== '') {
    const explicit = Number(options.port);
    if (Number.isInteger(explicit) && explicit >= 1 && explicit <= 65535) return explicit;
  }
  const env = options.env || process.env;
  if (env?.PORT) {
    const fromEnv = Number(env.PORT);
    if (Number.isInteger(fromEnv) && fromEnv >= 1 && fromEnv <= 65535) return fromEnv;
  }
  const envFile = options.envFile || defaultHomeEnvFile(options.home || os.homedir());
  try {
    if (existsSync(envFile)) {
      const vars = parseEnvText(readFileSync(envFile, 'utf8'));
      const fromFile = Number(vars.PORT);
      if (Number.isInteger(fromFile) && fromFile >= 1 && fromFile <= 65535) return fromFile;
    }
  } catch {
    // usa el default
  }
  return 4310;
}

function vbsString(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

function cmdPath(value) {
  return `"${String(value).replaceAll('%', '%%')}"`;
}

export function buildStartHiddenVbs(options = {}) {
  const cmd = options.cmdPath;
  return [
    "' Generado por bridge-agents autostart (launcher estable)",
    'Option Explicit',
    'Dim shell',
    'Set shell = CreateObject("WScript.Shell")',
    `shell.Run ${vbsString(`"${cmd}"`)}, 0, False`,
    '',
  ].join('\r\n');
}

export function buildStartupVbs(options = {}) {
  const launcher = options.vbsPath;
  const command = `wscript.exe "${launcher}"`;
  return [
    "' Acceso de Startup generado por bridge-agents autostart",
    'Option Explicit',
    'Dim shell',
    'Set shell = CreateObject("WScript.Shell")',
    `shell.Run ${vbsString(command)}, 0, False`,
    '',
  ].join('\r\n');
}

export function buildStartBridgeCmd(options = {}) {
  const port = Number(options.port) || 4310;
  const nodePath = options.nodePath || process.execPath;
  const packageRoot = path.resolve(options.packageRoot || repoRootDefault);
  const entryPath = options.entryPath || path.join(packageRoot, 'index.js');
  const logPath = options.logPath;
  const errPath = options.errPath;
  const lines = [
    '@echo off',
    'setlocal',
    `set "PORT=${port}"`,
    'powershell -NoProfile -ExecutionPolicy Bypass -Command "try { $c = New-Object System.Net.Sockets.TcpClient; $ok = $c.ConnectAsync(\'127.0.0.1\', %PORT%).Wait(500); $c.Close(); if ($ok) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>&1',
    'if not errorlevel 1 exit /b 0',
    `if not exist ${cmdPath(path.dirname(logPath))} mkdir ${cmdPath(path.dirname(logPath))} >nul 2>&1`,
    `if exist ${cmdPath(entryPath)} (`,
    `  cd /d ${cmdPath(packageRoot)}`,
    `  ${cmdPath(nodePath)} ${cmdPath(entryPath)} >> ${cmdPath(logPath)} 2>> ${cmdPath(errPath)}`,
    ') else (',
    `  npx -y github:Narizaico-code/bridge-agents start >> ${cmdPath(logPath)} 2>> ${cmdPath(errPath)}`,
    ')',
    'endlocal',
    '',
  ];
  return lines.join('\r\n');
}

export function getAutostartStatus(options = {}) {
  const platform = options.platform || process.platform;
  const paths = getAutostartPaths(options);
  const files = {
    vbs: existsSync(paths.vbsPath),
    cmd: existsSync(paths.cmdPath),
    startup: existsSync(paths.startupPath),
  };
  const enabled = files.startup && files.vbs && files.cmd;
  return {
    ok: true,
    supported: platform === 'win32',
    platform,
    enabled,
    complete: enabled,
    status: enabled ? 'enabled' : 'disabled',
    port: resolveAutostartPort(options),
    files,
    paths,
  };
}

export function enableAutostart(options = {}) {
  const platform = options.platform || process.platform;
  const paths = getAutostartPaths(options);
  if (platform !== 'win32') {
    return {
      ok: false,
      supported: false,
      platform,
      enabled: false,
      status: 'unsupported',
      reason: 'el autostart integrado solo está disponible en Windows',
      paths,
    };
  }
  const port = resolveAutostartPort(options);
  const nodePath = options.nodePath || process.execPath;
  const packageRoot = path.resolve(options.packageRoot || repoRootDefault);
  const entryPath = options.entryPath || path.join(packageRoot, 'index.js');

  mkdirSync(paths.bridgeDir, { recursive: true });
  mkdirSync(paths.startupDir, { recursive: true });

  const cmdContent = buildStartBridgeCmd({
    port,
    nodePath,
    packageRoot,
    entryPath,
    logPath: paths.logPath,
    errPath: paths.errPath,
  });
  const vbsContent = buildStartHiddenVbs({ cmdPath: paths.cmdPath });
  const startupContent = buildStartupVbs({ vbsPath: paths.vbsPath });

  writeFileSync(paths.cmdPath, cmdContent, 'utf8');
  writeFileSync(paths.vbsPath, vbsContent, 'utf8');
  writeFileSync(paths.startupPath, startupContent, 'utf8');

  return {
    ok: true,
    supported: true,
    platform,
    enabled: true,
    status: 'enabled',
    port,
    nodePath,
    packageRoot,
    entryPath,
    paths,
  };
}

export function disableAutostart(options = {}) {
  const platform = options.platform || process.platform;
  const paths = getAutostartPaths(options);
  if (platform !== 'win32') {
    return {
      ok: false,
      supported: false,
      platform,
      enabled: false,
      status: 'unsupported',
      reason: 'el autostart integrado solo está disponible en Windows',
      paths,
    };
  }
  const removed = [];
  for (const [key, file] of [
    ['startup', paths.startupPath],
    ['vbs', paths.vbsPath],
    ['cmd', paths.cmdPath],
  ]) {
    try {
      if (existsSync(file)) {
        rmSync(file, { force: true });
        removed.push({ key, file });
      }
    } catch {
      // best-effort: sigue con el resto
    }
  }
  return {
    ok: true,
    supported: true,
    platform,
    enabled: false,
    status: 'disabled',
    removed,
    paths,
  };
}

export function parseAutostartArgs(argv = []) {
  const options = { action: null, help: false, port: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--port') {
      i += 1;
      if (argv[i] === undefined) throw new Error('Falta el valor para --port');
      options.port = argv[i];
    } else if (arg.startsWith('--port=')) {
      options.port = arg.slice('--port='.length);
    } else if (arg.startsWith('-')) {
      throw new Error(`Opción desconocida: ${arg}`);
    } else if (!options.action) {
      options.action = arg.toLowerCase();
    } else {
      throw new Error(`Argumento desconocido: ${arg}`);
    }
  }
  return options;
}

export async function runAutostartCommand(argv = [], context = {}) {
  const output = context.output || process.stdout;
  const options = parseAutostartArgs(argv);
  if (options.help) {
    output.write(AUTOSTART_HELP);
    return { help: true, ok: true };
  }
  const action = options.action || 'status';
  if (!['enable', 'disable', 'status'].includes(action)) {
    output.write(`Acción desconocida: ${action}\n\n${AUTOSTART_HELP}`);
    return { ok: false, code: 1 };
  }
  const baseOptions = {
    ...context,
    port: options.port ?? context.port,
  };
  if (action === 'enable') {
    const result = enableAutostart(baseOptions);
    if (!result.supported) {
      output.write(`Autostart: ${result.reason}\n`);
      return { ...result, code: 1 };
    }
    output.write(`Autostart ACTIVADO en Windows (puerto ${result.port}).\n`);
    output.write(`  Launcher: ${result.paths.vbsPath}\n`);
    output.write(`  Comando:  ${result.paths.cmdPath}\n`);
    output.write(`  Startup:  ${result.paths.startupPath}\n`);
    return { ...result, code: 0 };
  }
  if (action === 'disable') {
    const result = disableAutostart(baseOptions);
    if (!result.supported) {
      output.write(`Autostart: ${result.reason}\n`);
      return { ...result, code: 1 };
    }
    output.write('Autostart DESACTIVADO: bridge-agents ya no iniciará con Windows.\n');
    for (const item of result.removed) output.write(`  Eliminado: ${item.file}\n`);
    return { ...result, code: 0 };
  }
  const result = getAutostartStatus(baseOptions);
  output.write(`Autostart: ${result.enabled ? 'ACTIVADO' : 'DESACTIVADO'}${result.supported ? '' : ' (solo Windows)'}\n`);
  output.write(`  Launcher VBS: ${result.paths.vbsPath} ${result.files.vbs ? '[ok]' : '[falta]'}\n`);
  output.write(`  Comando CMD:  ${result.paths.cmdPath} ${result.files.cmd ? '[ok]' : '[falta]'}\n`);
  output.write(`  Startup:      ${result.paths.startupPath} ${result.files.startup ? '[ok]' : '[falta]'}\n`);
  if (result.enabled) output.write(`  Puerto:       ${result.port}\n`);
  return { ...result, code: 0 };
}
