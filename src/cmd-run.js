'use strict';

import { spawn } from 'node:child_process';
import { isPathInside } from '../helpers/safe-path.js';

export const DEFAULT_CMD_TIMEOUT_MS = 90000;
export const MIN_CMD_TIMEOUT_MS = 1000;
export const MAX_CMD_TIMEOUT_MS = 300000;
export const DEFAULT_CMD_RESULT_MAX = 20000;
export const SAFE_CMD_PREFIXES = [
  'mkdir',
  'git',
  'pnpm',
  'node',
  'dir',
  'ls',
  'Get-ChildItem',
];
// Prefijos admitidos por el auto-modo (del brief P3-01).
const SAFE_PREFIX_RE = /^(mkdir|git|pnpm|node|dir|ls|get-childitem)(?=\s|$)/i;
// Operadores de encadenamiento, redirección o tubería: nunca en auto-modo.
const OPERATOR_RE = /[\r\n;&|<>]/;
// Comandos destructivos prohibidos incluso dentro de la raíz de proyectos.
const DESTRUCTIVE_RE =
  /(^|[^A-Za-z0-9_-])(rm|rd|rmdir|del|erase|remove-item|format-|reg)(?=$|[^A-Za-z0-9_-])/i;

function commandTokens(text) {
  return text
    .trim()
    .split(/\s+/)
    .map((token) => token.replace(/^["']+|["']+$/g, ''))
    .filter(Boolean);
}

// Escapes de ejecución arbitraria dentro de prefijos que parecen seguros:
// en auto-modo quedan pendientes en la Aduana para aprobación humana.
function hasArbitraryExecEscape(text) {
  const tokens = commandTokens(text);
  if (!tokens.length) return false;
  const head = tokens[0].toLowerCase();
  const args = tokens.slice(1).map((token) => token.toLowerCase());
  if (head === 'node') {
    return args.some((arg) => /^(-[ep].*|--eval(?:=.*)?|--print(?:=.*)?)$/i.test(arg));
  }
  if (head === 'pnpm') {
    return args.some((arg) => arg === 'exec' || arg === 'dlx');
  }
  return head === 'npx';
}

export function isSafeCommand(command) {
  const text = String(command || '').trim();
  if (!text) return { ok: false, reason: 'command vacío' };
  if (OPERATOR_RE.test(text)) return { ok: false, reason: 'contiene operadores (; && | > <)' };
  if (DESTRUCTIVE_RE.test(text)) return { ok: false, reason: 'contiene un comando destructivo' };
  if (hasArbitraryExecEscape(text)) {
    return { ok: false, reason: 'contiene un escape de ejecución arbitraria (node -e/--eval/-p/--print, pnpm exec/dlx, npx)' };
  }
  if (!SAFE_PREFIX_RE.test(text)) return { ok: false, reason: 'prefijo no permitido en auto-modo' };
  return { ok: true, reason: '' };
}

export function isCmdRunAutoSafe(cmd, projectsRoot) {
  const cwd = String(cmd?.cwd || '').trim();
  const command = String(cmd?.command || '').trim();
  if (!cwd || !command) return { ok: false, reason: 'cwd y command son obligatorios' };
  if (!isPathInside(projectsRoot, cwd)) {
    return { ok: false, reason: 'cwd fuera de BRIDGE_PROJECTS_ROOT' };
  }
  return isSafeCommand(command);
}

export function truncateOutput(value, max = DEFAULT_CMD_RESULT_MAX) {
  const text = String(value ?? '');
  const limit = Number(max);
  if (!Number.isFinite(limit) || limit <= 0 || text.length <= limit) {
    return { text, truncated: false, removed: 0 };
  }
  const removed = text.length - limit;
  return {
    text: `…[recortado ${removed} caracteres]\n${text.slice(-limit)}`,
    truncated: true,
    removed,
  };
}

// P3-08 · cmd.timeoutMs opcional: entero entre 1 s y 5 min. El default del
// puente es 90 s; cualquier valor raro se rechaza antes de lanzar PowerShell.
export function parseCmdTimeoutMs(value) {
  const invalid = {
    ok: false,
    value: DEFAULT_CMD_TIMEOUT_MS,
    error: `cmd.timeoutMs debe ser un entero entre ${MIN_CMD_TIMEOUT_MS} y ${MAX_CMD_TIMEOUT_MS} ms`,
  };
  if (value == null || value === '') return { ok: true, value: DEFAULT_CMD_TIMEOUT_MS, error: '' };
  const number = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isInteger(number) || number < MIN_CMD_TIMEOUT_MS || number > MAX_CMD_TIMEOUT_MS) {
    return invalid;
  }
  return { ok: true, value: number, error: '' };
}

// P3-08 · En Windows se pasa el script como UTF-16LE + Base64 con
// -EncodedCommand: se eliminan los infiernos de escape de comillas de -Command.
// O1 (juez) · $ProgressPreference silencia los registros de progreso que
// PowerShell manda por stderr como `#< CLIXML` aunque el comando salga con 0.
export function encodePowerShellCommand(command) {
  const script = `$ProgressPreference = 'SilentlyContinue'; ${String(command ?? '')}`;
  return Buffer.from(script, 'utf16le').toString('base64');
}

export function powerShellArgs(command, platform = process.platform) {
  if (platform === 'win32') {
    return ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellCommand(command)];
  }
  return ['-NoProfile', '-Command', String(command ?? '')];
}

function spawnPowerShell({ cwd, command, timeoutMs, platform, args }) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(
        'powershell.exe',
        Array.isArray(args) && args.length ? args : powerShellArgs(command, platform),
        {
          cwd,
          windowsHide: true,
          shell: false,
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
    } catch (error) {
      reject(error);
      return;
    }
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill();
      } catch {
        // el proceso ya terminó
      }
    }, timeoutMs);

    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.once('error', (error) => finish(reject, error));
    child.once('close', (code) => {
      finish(resolve, { code: code == null ? -1 : code, stdout, stderr, timedOut });
    });
  });
}

// Ejecuta PowerShell en cwd y captura stdout, stderr y exitCode. `run` es
// inyectable para pruebas sin PowerShell.
export async function executeCmd(cmd, options = {}) {
  const cwd = String(cmd?.cwd || '').trim();
  const command = String(cmd?.command || '').trim();
  if (!cwd || !command) {
    const error = new Error('cmd.run requiere cwd y command');
    error.status = 400;
    error.field = 'cmd';
    throw error;
  }
  const requested = parseCmdTimeoutMs(cmd?.timeoutMs);
  if (cmd?.timeoutMs != null && cmd?.timeoutMs !== '' && !requested.ok) {
    const error = new Error(requested.error);
    error.status = 400;
    error.field = 'cmd.timeoutMs';
    throw error;
  }
  const explicitTimeout = cmd?.timeoutMs != null && cmd?.timeoutMs !== '' ? requested.value : null;
  const timeoutMs = explicitTimeout ?? (Number(options.timeoutMs) > 0
    ? Number(options.timeoutMs)
    : DEFAULT_CMD_TIMEOUT_MS);
  const max = Number(options.max) > 0 ? Number(options.max) : DEFAULT_CMD_RESULT_MAX;
  const platform = options.platform || process.platform;
  const args = powerShellArgs(command, platform);
  const run = options.run || spawnPowerShell;
  const started = Date.now();
  let raw;
  try {
    raw = await run({ cwd, command, timeoutMs, program: 'powershell.exe', args, platform });
  } catch (error) {
    raw = { code: -1, stdout: '', stderr: error?.message || String(error), timedOut: false };
  }
  const stdout = truncateOutput(raw?.stdout, max);
  const stderr = truncateOutput(raw?.stderr, max);
  const timedOut = raw?.timedOut === true;
  const exitCode = raw?.code == null ? -1 : raw.code;
  return {
    cwd,
    command,
    args,
    timeoutMs,
    exitCode,
    timedOut,
    durationMs: Date.now() - started,
    stdout: stdout.text,
    stderr: stderr.text,
    stdoutTruncated: stdout.truncated,
    stderrTruncated: stderr.truncated,
    outputChars: String(raw?.stdout || '').length + String(raw?.stderr || '').length,
  };
}
