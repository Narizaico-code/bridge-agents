'use strict';

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectDriveRoots } from './drive-detect.js';

export const MIN_NODE = [22, 13, 0];
export const MIN_NODE_VERSION = '22.13.0';
export const NODE_INSTALL_COMMAND = 'winget install --id OpenJS.NodeJS.LTS --exact';
export const NODE_DOWNLOAD_URL = 'https://nodejs.org';

export const PREREQ_TARGETS = {
  drive: {
    label: 'Google Drive Desktop',
    impact: 'Drive syncs the bridge/ folder (outbox, inbox, ingested, failed) between cloud Gemini and this machine; without it orders and replies cannot travel. / Drive sincroniza la carpeta bridge/ entre Gemini en la nube y esta máquina; sin él las órdenes y respuestas no viajan.',
    args: ['install', '--id', 'Google.GoogleDrive', '--exact', '--accept-source-agreements', '--accept-package-agreements'],
    command: 'winget install --id Google.GoogleDrive --exact --accept-source-agreements --accept-package-agreements',
    manualUrl: 'https://www.google.com/drive/download/',
  },
  wezterm: {
    label: 'WezTerm',
    impact: 'WezTerm opens panes and injects prompts into local agent sessions; without it pane dispatch falls back to limited terminals and may fail. / WezTerm abre panes e inyecta prompts en las sesiones locales; sin él el despacho a panes usa alternativas limitadas y puede fallar.',
    args: ['install', '--id', 'wez.wezterm', '--exact', '--accept-source-agreements', '--accept-package-agreements'],
    command: 'winget install --id wez.wezterm --exact --accept-source-agreements --accept-package-agreements',
    manualUrl: 'https://wezterm.org/',
  },
};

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

export function checkNodeVersion(version = process.versions.node, min = MIN_NODE) {
  const detected = String(version ?? '').trim() || 'unknown';
  const required = min.join('.');
  if (nodeVersionAtLeast(version, min)) {
    return { ok: true, version: detected, required };
  }
  return {
    ok: false,
    version: detected,
    required,
    message: [
      `bridge-agents requires Node.js >= ${required} (detected: ${detected}).`,
      `bridge-agents requiere Node.js >= ${required} (versión detectada: ${detected}).`,
      `Update / Actualiza: ${NODE_INSTALL_COMMAND}`,
      `Or download / o descarga: ${NODE_DOWNLOAD_URL}`,
    ].join('\n'),
  };
}

export function defaultRunner(command, args = []) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 300000,
  });
  const status = typeof result.status === 'number' ? result.status : -1;
  return {
    ok: !result.error && status === 0,
    status,
    stdout: String(result.stdout || ''),
    stderr: String(result.stderr || ''),
    error: result.error || null,
  };
}

export function findGoogleDriveExecutable(options = {}) {
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const exists = options.existsSync || existsSync;
  if (platform !== 'win32') return null;
  const bases = [];
  const programFiles = env.ProgramFiles || env.PROGRAMFILES;
  const programFilesX86 = env['ProgramFiles(x86)'] || env['PROGRAMFILES(X86)'];
  if (programFiles) bases.push(programFiles);
  if (programFilesX86) bases.push(programFilesX86);
  if (!bases.length) bases.push('C:\\Program Files', 'C:\\Program Files (x86)');
  for (const base of bases) {
    for (const sub of [['Google', 'Drive File Stream'], ['Google', 'Drive']]) {
      const candidate = path.join(base, ...sub, 'GoogleDriveFS.exe');
      if (exists(candidate)) return candidate;
    }
  }
  return null;
}

export function detectWezterm(options = {}) {
  const platform = options.platform || process.platform;
  const runner = options.runner || defaultRunner;
  const command = platform === 'win32' ? 'where' : 'which';
  const result = runner(command, ['wezterm']);
  const lines = String(result?.stdout || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (result?.ok && lines.length) return { found: true, path: lines[0], via: command };
  return { found: false, path: null, via: command };
}

export function detectWinget(options = {}) {
  const platform = options.platform || process.platform;
  if (platform !== 'win32') return { available: false, command: null };
  const runner = options.runner || defaultRunner;
  const result = runner('where', ['winget']);
  const lines = String(result?.stdout || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return result?.ok && lines.length
    ? { available: true, command: lines[0] }
    : { available: false, command: null };
}

export function detectPrerequisites(options = {}) {
  const home = options.home || os.homedir();
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const runner = options.runner || defaultRunner;
  const detectRoots = options.detectRoots || detectDriveRoots;
  const node = checkNodeVersion(options.nodeVersion || process.versions.node);
  const roots = detectRoots({ home, platform, env, extra: options.driveRoots });
  const executable = findGoogleDriveExecutable({ platform, env, existsSync: options.existsSync });
  const wezterm = detectWezterm({ platform, runner });
  const winget = detectWinget({ platform, runner });
  return {
    node,
    platform,
    drive: { found: roots.length > 0 || Boolean(executable), roots, executable },
    wezterm,
    winget,
  };
}

export function installPrerequisite(target, options = {}) {
  const spec = PREREQ_TARGETS[target];
  if (!spec) throw new Error(`Prerrequisito desconocido: ${target}`);
  const platform = options.platform || process.platform;
  const runner = options.runner || defaultRunner;
  if (platform !== 'win32') {
    return { ok: false, installed: false, manual: true, reason: 'unsupported-platform', command: spec.command, manualUrl: spec.manualUrl };
  }
  const result = runner('winget', spec.args);
  const ok = Boolean(result?.ok);
  return {
    ok,
    installed: ok,
    manual: !ok,
    command: spec.command,
    manualUrl: spec.manualUrl,
    stdout: String(result?.stdout || ''),
    stderr: String(result?.stderr || ''),
  };
}

// Primera fase sin efectos en disco: detecta, avisa y pregunta qué instalar.
// Devuelve las instalaciones pendientes para ejecutarlas solo si el usuario
// confirma la configuración completa.
export async function planPrerequisites(options = {}) {
  const output = options.output || process.stdout;
  const platform = options.platform || process.platform;
  const interactive = Boolean(options.interactive);
  const skipInstall = Boolean(options.skipInstall);
  const info = detectPrerequisites(options);
  const report = { detected: info, installed: [], warnings: [], manual: [] };
  const pending = [];
  const missing = ['drive', 'wezterm'].filter((key) => !info[key].found);
  for (const key of missing) {
    const spec = PREREQ_TARGETS[key];
    output.write(`\n[aviso/warning] ${spec.label}: no detectado / not detected.\n`);
    output.write(`Impacto / Impact: ${spec.impact}\n`);
    if (platform !== 'win32' || !info.winget.available) {
      const why = platform !== 'win32'
        ? 'Sistema no Windows / non-Windows system'
        : 'winget no disponible / winget not available';
      output.write(`${why}. Instalación manual / manual install: ${spec.manualUrl}\n`);
      report.manual.push({ key, url: spec.manualUrl, reason: platform !== 'win32' ? 'non-windows' : 'no-winget' });
      continue;
    }
    if (!interactive || skipInstall) {
      output.write(`Instalación manual / manual install: ${spec.manualUrl}\n`);
      output.write(`Comando opcional en Windows / optional Windows command: ${spec.command}\n`);
      report.warnings.push({ key, command: spec.command, url: spec.manualUrl });
      continue;
    }
    const question = `¿Instalar ${spec.label} con winget? / Install ${spec.label} with winget? [y/N]`;
    const answer = String(await options.ask(question, '')).trim();
    if (!/^(y|yes|s|si|sí)$/i.test(answer)) {
      output.write(`Omitido / skipped. Instalación manual / manual install: ${spec.manualUrl}\n`);
      report.warnings.push({ key, skipped: true, url: spec.manualUrl });
      continue;
    }
    pending.push(key);
  }
  return { info, report, pending };
}

export function applyPrerequisitesPlan(plan, options = {}) {
  const output = options.output || process.stdout;
  const platform = options.platform || process.platform;
  if (!plan) return { detected: {}, installed: [], warnings: [], manual: [] };
  for (const key of plan.pending || []) {
    const spec = PREREQ_TARGETS[key];
    const result = installPrerequisite(key, { platform, runner: options.runner });
    if (result.ok) {
      output.write(`${spec.label}: instalado / installed con winget.\n`);
      plan.report.installed.push(key);
    } else {
      output.write(`${spec.label}: winget falló / failed. Instalación manual / manual install: ${spec.manualUrl}\n`);
      plan.report.manual.push({ key, url: spec.manualUrl, failed: true });
    }
  }
  return plan.report;
}

export async function ensurePrerequisites(options = {}) {
  const plan = await planPrerequisites(options);
  return applyPrerequisitesPlan(plan, options);
}
