'use strict';

import { statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveEnvFile } from '../../configs/load-env.js';
import { readEnvFile } from './env-file.js';
import { inspectMcpConfigs } from './mcp-installer.js';

export const MIN_NODE = [22, 13, 0];
export const MIN_NODE_VERSION = '22.13.0';

export const DOCTOR_HELP = `Uso: bridge-agents doctor [opciones]

Verifica Node.js >= ${MIN_NODE_VERSION}, .env, BRIDGE_DRIVE_DIR,
BRIDGE_PROJECTS_ROOT, BRIDGE_ACCESS_TOKEN vs BRIDGE_ENABLE_NGROK,
disponibilidad de WezTerm/PowerShell y estado de las configs MCP.

Opciones:
  --env-path <ruta>   Archivo .env a revisar (por defecto: ./.env si existe o ~/.bridge-agents/.env)
  --base-dir <ruta>   Base de configs MCP (por defecto: carpeta del usuario)
  --json              Imprime el resultado completo como JSON
  --help, -h          Muestra esta ayuda
`;

export function parseNodeVersion(version) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(version ?? '').trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

export function nodeVersionAtLeast(version, min = MIN_NODE) {
  const parsed = Array.isArray(version) ? version : parseNodeVersion(version);
  if (!parsed) return false;
  for (let i = 0; i < 3; i += 1) {
    if (parsed[i] > min[i]) return true;
    if (parsed[i] < min[i]) return false;
  }
  return true;
}

function isDirectory(target) {
  try {
    return statSync(target).isDirectory();
  } catch {
    return false;
  }
}

// Busca un ejecutable en PATH sin lanzar procesos (portable y mockeable).
export function findBinaryOnPath(name, options = {}) {
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const pathValue = env.PATH || env.Path || env.path || '';
  const dirs = String(pathValue).split(platform === 'win32' ? ';' : ':').filter(Boolean);
  const exts = platform === 'win32'
    ? String(env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, platform === 'win32' ? `${name}${ext.toLowerCase()}` : name);
      try {
        if (statSync(candidate).isFile()) return candidate;
      } catch {
        // sigue buscando
      }
    }
  }
  return null;
}

export function runDoctor(options = {}) {
  const cwd = path.resolve(options.cwd || process.cwd());
  const home = options.home || os.homedir();
  const envFile = options.envFile
    ? path.resolve(cwd, options.envFile)
    : resolveEnvFile({ cwd, home });
  const baseDir = path.resolve(cwd, options.baseDir || home);
  const platform = options.platform || process.platform;
  const nodeVersion = options.nodeVersion || process.versions.node;
  const envOverrides = options.env !== undefined ? options.env : process.env;
  const output = options.output || process.stdout;
  const file = readEnvFile(envFile);
  // El archivo .env manda para el diagnóstico; process.env solo rellena claves
  // ausentes (útil si el usuario exportó variables sueltas en su shell).
  const vars = { ...envOverrides, ...file.vars };
  const commandCheck = options.commandCheck
    || ((name) => Boolean(findBinaryOnPath(name, { platform, env: envOverrides })));

  const checks = [];
  const add = (id, label, status, detail) => {
    checks.push({ id, label, status, detail });
  };

  const parsedNode = parseNodeVersion(nodeVersion);
  const nodeOk = Boolean(parsedNode) && nodeVersionAtLeast(parsedNode, MIN_NODE);
  add(
    'node',
    'Node.js',
    nodeOk ? 'ok' : 'fail',
    nodeOk
      ? `${parsedNode.join('.')} cumple >= ${MIN_NODE_VERSION}`
      : `${nodeVersion || 'desconocida'} requiere >= ${MIN_NODE_VERSION}`,
  );

  add(
    'env',
    '.env',
    file.exists ? 'ok' : 'fail',
    file.exists ? file.envFile : `no existe ${file.envFile} (ejecuta: bridge-agents init)`,
  );

  const driveDir = vars.BRIDGE_DRIVE_DIR || '';
  if (!driveDir) {
    add('drive', 'BRIDGE_DRIVE_DIR', 'fail', 'no configurado en .env');
  } else if (isDirectory(driveDir)) {
    add('drive', 'BRIDGE_DRIVE_DIR', 'ok', `${driveDir} (existe)`);
  } else {
    add('drive', 'BRIDGE_DRIVE_DIR', 'warn', `${driveDir} (no existe todavía; créala con bridge-agents init)`);
  }

  const projectsRoot = vars.BRIDGE_PROJECTS_ROOT || '';
  if (!projectsRoot) {
    add('projects', 'BRIDGE_PROJECTS_ROOT', 'fail', 'no configurado en .env');
  } else if (isDirectory(projectsRoot)) {
    add('projects', 'BRIDGE_PROJECTS_ROOT', 'ok', `${projectsRoot} (existe)`);
  } else {
    add('projects', 'BRIDGE_PROJECTS_ROOT', 'warn', `${projectsRoot} (no existe todavía; revisa la ruta)`);
  }

  const token = vars.BRIDGE_ACCESS_TOKEN || '';
  const ngrokEnabled = String(vars.BRIDGE_ENABLE_NGROK || '').trim().toLowerCase() === 'true';
  const accessLabel = 'BRIDGE_ACCESS_TOKEN vs BRIDGE_ENABLE_NGROK';
  if (ngrokEnabled && !token) {
    add('access', accessLabel, 'fail', 'BRIDGE_ENABLE_NGROK=true sin token: define BRIDGE_ACCESS_TOKEN o desactiva ngrok');
  } else if (token && token.length < 16) {
    add('access', accessLabel, 'warn', `token corto (${token.length} caracteres); genera uno seguro con bridge-agents init`);
  } else if (ngrokEnabled) {
    add('access', accessLabel, 'ok', 'BRIDGE_ENABLE_NGROK=true con token configurado (túnel opt-in)');
  } else if (token) {
    add('access', accessLabel, 'ok', 'token configurado; BRIDGE_ENABLE_NGROK=false (sin túnel)');
  } else {
    add('access', accessLabel, 'warn', 'sin token: solo loopback local (127.0.0.1/::1); acceso remoto bloqueado con 403');
  }

  if (platform === 'win32') {
    const wezterm = commandCheck('wezterm');
    add(
      'wezterm',
      'WezTerm',
      wezterm ? 'ok' : 'warn',
      wezterm ? 'disponible en PATH' : 'no encontrado en PATH; el despacho de panes no funcionará',
    );
    const powershell = commandCheck('powershell') || commandCheck('pwsh');
    add(
      'powershell',
      'PowerShell',
      powershell ? 'ok' : 'warn',
      powershell ? 'disponible en PATH (cmd.run y terminales)' : 'no encontrado en PATH; cmd.run fallará',
    );
    add('platform', 'Plataforma', 'info', 'Windows: despacho nativo WezTerm/PowerShell');
  } else {
    const friendly = platform === 'darwin' ? 'macOS' : 'Linux';
    const wezterm = commandCheck('wezterm');
    add(
      'wezterm',
      'WezTerm',
      wezterm ? 'ok' : 'info',
      wezterm ? 'disponible en PATH' : `no encontrado en PATH (opcional en ${friendly})`,
    );
    add(
      'powershell',
      'PowerShell',
      'info',
      `${friendly}: PowerShell no es requisito; cmd.run/terminales WezTerm están pensados para Windows`,
    );
    add(
      'platform',
      'Compatibilidad Linux/macOS',
      'info',
      `${friendly}: servidor, watcher de Drive y MCP son portables; el despacho a terminales WezTerm/PowerShell es experimental fuera de Windows (nota de compatibilidad limpia; usa tmux o terminal manual).`,
    );
  }

  for (const info of inspectMcpConfigs(baseDir)) {
    const status = info.configured ? 'ok' : info.error ? 'warn' : 'info';
    const detail = info.configured
      ? `${info.file} (bridge-agents registrado)`
      : info.error
        ? `${info.file} (${info.error})`
        : `${info.file} (sin configurar)`;
    add(`mcp:${info.agent}`, `MCP ${info.label}`, status, detail);
  }

  const summary = { ok: 0, warn: 0, fail: 0, info: 0 };
  for (const check of checks) summary[check.status] += 1;
  const ok = summary.fail === 0;

  if (!options.quiet) {
    output.write('bridge-agents doctor\n');
    for (const check of checks) {
      output.write(`[${check.status.toUpperCase()}] ${check.label}: ${check.detail}\n`);
    }
    output.write(
      `\nResumen doctor: ${summary.ok} ok · ${summary.warn} warn · ${summary.fail} fail · ${summary.info} info -> ${ok ? 'LISTO' : 'REVISAR'}\n`,
    );
  }
  return { ok, checks, summary, envFile: file.envFile };
}

export function parseDoctorArgs(argv = []) {
  const options = { json: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') options.json = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--env-path' || arg === '--dotenv' || arg === '--base-dir') {
      const key = arg === '--base-dir' ? 'baseDir' : 'envFile';
      i += 1;
      if (argv[i] === undefined) throw new Error(`Falta el valor para ${arg}`);
      options[key] = argv[i];
    } else if (
      arg.startsWith('--env-path=')
      || arg.startsWith('--dotenv=')
      || arg.startsWith('--base-dir=')
    ) {
      const index = arg.indexOf('=');
      const key = arg.slice(0, index) === '--base-dir' ? 'baseDir' : 'envFile';
      options[key] = arg.slice(index + 1);
    } else {
      throw new Error(`Opción desconocida: ${arg}`);
    }
  }
  return options;
}

export async function runDoctorCommand(argv = [], context = {}) {
  const output = context.output || process.stdout;
  const options = parseDoctorArgs(argv);
  if (options.help) {
    output.write(DOCTOR_HELP);
    return { help: true, ok: true };
  }
  const result = runDoctor({
    ...context,
    envFile: options.envFile ?? context.envFile,
    baseDir: options.baseDir ?? context.baseDir,
    quiet: options.json,
    output,
  });
  if (options.json) output.write(`${JSON.stringify(result, null, 2)}\n`);
  return result;
}
