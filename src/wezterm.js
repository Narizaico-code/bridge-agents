'use strict';

import { spawn } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_TIMEOUT = 15000;
// Claude Code (Ink) con --no-paste ignora el `\r` que llega pegado al texto;
// se envía el texto y, tras este respiro, un segundo send-text con el Enter.
export const DEFAULT_ENTER_DELAY = 250;
// `wezterm start` abre la ventana en segundo plano; hay que darle tiempo a
// registrar el pane antes de consultar `wezterm cli list`.
export const PANE_CAPTURE_DELAY = 1200;

export const TERMINAL_BACKENDS = {
  WEZTERM: 'wezterm',
  WEZTERM_START: 'wezterm-start',
  WT: 'wt',
  POWERSHELL: 'powershell',
  NONE: 'none',
};

// `wezterm cli spawn` imprime el pane_id en la salida estándar.
export function parsePaneId(output) {
  const matches = String(output || '').match(/\d+/g);
  return matches ? matches[matches.length - 1] : '';
}

// `wezterm cli list --format json` entrega cwd como file:///C:/... o como
// C:\...; se comparan ambos en minúsculas y con barras invertidas.
export function normalizeCwd(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  let local = text;
  if (/^file:/i.test(text)) {
    try {
      local = fileURLToPath(text);
    } catch {
      local = decodeURIComponent(text.replace(/^file:\/\/\/?/i, ''));
    }
  }
  return local.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

export function parsePaneList(output) {
  try {
    const parsed = JSON.parse(String(output || ''));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// El pane más reciente (pane_id mayor) cuyo cwd coincide con el repo.
export function latestPaneForCwd(output, cwd) {
  const target = normalizeCwd(cwd);
  if (!target) return '';
  const matches = parsePaneList(output)
    .filter((pane) => pane && pane.pane_id != null && normalizeCwd(pane.cwd) === target)
    .sort((a, b) => Number(b.pane_id) - Number(a.pane_id));
  return matches.length ? String(matches[0].pane_id) : '';
}

export function isMissingBinary(error) {
  if (!error) return false;
  if (error.code === 'ENOENT') return true;
  return /ENOENT|no such file|is not recognized|no se reconoce/i.test(String(error.message || ''));
}

export function isProcessAlive(pid) {
  const value = Number(pid);
  if (!Number.isInteger(value) || value <= 0) return false;
  try {
    process.kill(value, 0);
    return true;
  } catch (error) {
    // ESRCH significa que el PID ya no existe; EPERM implica que sigue vivo.
    return error?.code !== 'ESRCH';
  }
}

export function weztermSocketDirs(options = {}) {
  const home = options.homedir || os.homedir();
  const runtime = options.xdgRuntimeDir !== undefined
    ? options.xdgRuntimeDir
    : process.env.XDG_RUNTIME_DIR;
  const dirs = [path.join(home, '.local', 'share', 'wezterm')];
  if (runtime) {
    // WezTerm suele usar <runtime>/wezterm/gui-sock-PID; se tolera también
    // el socket directamente en XDG_RUNTIME_DIR.
    dirs.push(path.join(runtime, 'wezterm'), runtime);
  }
  return [...new Set(dirs)];
}

// Devuelve el gui-sock-<PID> cuyo proceso sigue vivo y con mtime más reciente.
// Los sockets de ventanas WezTerm ya cerradas quedan huérfanos y no sirven.
export function findLiveWeztermSocket(options = {}) {
  const dirs = options.dirs || weztermSocketDirs(options);
  const isAlive = options.isAlive || isProcessAlive;
  const candidates = [];
  for (const dir of dirs) {
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      const match = /^gui-sock-(\d+)$/.exec(name);
      if (!match) continue;
      const pid = Number(match[1]);
      if (!isAlive(pid)) continue;
      const socketPath = path.join(dir, name);
      let mtimeMs = 0;
      try {
        mtimeMs = statSync(socketPath).mtimeMs;
      } catch {
        // En Windows, Node no puede hacer stat() de un AF_UNIX socket
        // (EACCES); se usa el PID como proxy de antigüedad.
      }
      candidates.push({ path: socketPath, pid, mtimeMs });
    }
  }
  candidates.sort((a, b) => (b.mtimeMs - a.mtimeMs) || (b.pid - a.pid));
  return candidates[0]?.path || '';
}

export function weztermCliEnv(options = {}) {
  const platform = options.platform || process.platform;
  if (platform !== 'win32') return {};
  const socket = options.socket !== undefined ? options.socket : findLiveWeztermSocket(options);
  return socket ? { WEZTERM_UNIX_SOCKET: socket } : {};
}

const CLOSED_PANE_RE = /failed to connect to Socket|gui-sock-|mux (?:server|is not running)|no such pane|unknown pane|pane \d+ not found|pane.*does not exist/i;

export function isClosedPaneError(error) {
  return CLOSED_PANE_RE.test(String(error?.message || error || ''));
}

export function closedPaneMessage(paneId) {
  return `La terminal WezTerm del pane ${paneId} ya fue cerrada; relanza la sesión o actualiza su paneId.`;
}

// Ejecuta un programa con child_process.spawn. wait=false resuelve en cuanto
// el proceso arranca (terminales que se quedan abiertas, como wt o powershell).
export function runCommand(program, args, options = {}) {
  const {
    dryRun = false,
    input = '',
    cwd,
    env,
    timeout = DEFAULT_TIMEOUT,
    wait = true,
  } = options;
  const argv = [program, ...args];
  if (dryRun) {
    return Promise.resolve({
      code: 0, stdout: '', stderr: '', argv, program, dryRun: true, detached: !wait,
    });
  }

  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(program, args, {
        cwd,
        env: env ? { ...process.env, ...env } : process.env,
        windowsHide: true,
        shell: false,
        detached: !wait,
        stdio: wait ? ['pipe', 'pipe', 'pipe'] : 'ignore',
      });
    } catch (err) {
      reject(err);
      return;
    }

    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      fn(value);
    };
    const timer = wait
      ? setTimeout(() => {
          child.kill();
          finish(reject, new Error(`${program} no respondió a tiempo`));
        }, timeout)
      : null;

    child.once('error', (err) => finish(reject, err));

    if (!wait) {
      child.once('spawn', () => {
        try {
          child.unref();
        } catch {
          // el proceso ya terminó; no importa
        }
        finish(resolve, {
          code: 0, stdout: '', stderr: '', argv, program, dryRun: false, detached: true,
        });
      });
      return;
    }

    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.stdin?.on('error', () => {
      // El proceso pudo cerrar stdin antes de terminar; el código de salida manda.
    });
    child.once('close', (code) => {
      if (code !== 0) {
        const error = new Error(stderr.trim() || `${program} terminó con código ${code}`);
        error.exitCode = code;
        error.code = 'EXIT';
        finish(reject, error);
        return;
      }
      finish(resolve, { code, stdout, stderr, argv, program, dryRun: false });
    });

    if (child.stdin) {
      if (input) child.stdin.write(input);
      child.stdin.end();
    }
  });
}

// Ejecuta la CLI de WezTerm con child_process.spawn. En dry run no toca terminales.
// En Windows, `wezterm cli` necesita apuntar a un gui-sock vivo: si quedaron
// sockets huérfanos de ventanas cerradas, se elige el más reciente válido.
export function runWezTerm(args, options = {}) {
  const isCli = Array.isArray(args) && args[0] === 'cli';
  const socketEnv = isCli ? weztermCliEnv(options) : {};
  const env = isCli ? { ...socketEnv, ...(options.env || {}) } : options.env;
  return runCommand('wezterm', args, { ...options, env });
}

// Delay configurable por BRIDGE_ENTER_DELAY_MS (0 desactiva la pausa).
export function enterDelayMs(options = {}) {
  const raw = options.enterDelayMs ?? process.env.BRIDGE_ENTER_DELAY_MS;
  if (raw === undefined || raw === null || raw === '') return DEFAULT_ENTER_DELAY;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_ENTER_DELAY;
}

// Envía texto a un pane vivo en dos pasos: primero el texto limpio con
// --no-paste y, tras un breve delay, un `\r` explícito. Así el bracketed paste
// / Ink TUI de Claude Code registra el Enter aunque ignore el salto pegado.
export async function sendText(paneId, text, options = {}) {
  const runWez = options.runWez || ((args, opts) => runWezTerm(args, opts));
  const sleep = options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const delay = enterDelayMs(options);
  const args = ['cli', 'send-text', '--pane-id', String(paneId), '--no-paste'];
  const callOptions = { dryRun: options.dryRun, timeout: Number(options.timeout) || DEFAULT_TIMEOUT };
  const input = String(text ?? '').replace(/[\r\n]+$/, '');
  if (options.startupRetry === true) {
    const enter = await runWez(args, { ...callOptions, input: '\r' });
    return { input: '', enterInput: '\r', delayMs: 0, calls: [{ args, input: '\r' }], results: [enter] };
  }
  const typed = await runWez(args, { ...callOptions, input });
  if (delay > 0) await sleep(delay);
  const enter = await runWez(args, { ...callOptions, input: '\r' });
  return {
    input,
    enterInput: '\r',
    delayMs: delay,
    calls: [{ args, input }, { args, input: '\r' }],
    results: [typed, enter],
  };
}

function quotePowerShell(value) {
  const text = String(value ?? '');
  return `"${text.replace(/[`"$\u201C-\u201E]/g, (char) => `\`${char}`)}"`;
}

export function powershellScript(repo, command) {
  const args = Array.isArray(command) ? command.map(quotePowerShell).join(' ') : '';
  return `Set-Location -LiteralPath ${quotePowerShell(repo)}; & ${args}`;
}

// Windows CreateProcess no resuelve los shims .cmd/.ps1 de pnpm (opencode,
// claude, grok). `cmd.exe /k` los resuelve y deja el pane abierto para leer
// el error si el proceso sale con code 1.
export function windowsShellCommand(command) {
  const argv = Array.isArray(command) ? command.map(String) : [];
  return ['cmd.exe', '/k', ...argv];
}

function textOf(argv) {
  return argv.map((part) => (/[\s"]/.test(part) ? JSON.stringify(part) : part)).join(' ');
}

export function terminalLabel(backend, paneId = '') {
  if (backend === TERMINAL_BACKENDS.WEZTERM && paneId) return `wezterm:pane:${paneId}`;
  // Tras `wezterm start` el pane se descubre a posteriori; `pane:<id>` es el
  // formato que paneIdOf() entiende para message.send.
  if (backend === TERMINAL_BACKENDS.WEZTERM_START && paneId) return `pane:${paneId}`;
  if (backend === TERMINAL_BACKENDS.WT) return 'Windows Terminal';
  if (backend === TERMINAL_BACKENDS.POWERSHELL) return 'PowerShell';
  return 'wezterm';
}

// Tras `wezterm start` no hay stdout con el pane_id: se espera a que la
// ventana se registre y se busca el pane más nuevo en el mismo cwd.
async function capturePaneForCwd({
  runWez, repo, timeout, sleep, delay, attempts = 3, retryDelay = 600,
}) {
  if (delay > 0) await sleep(delay);
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const result = await runWez(['cli', 'list', '--format', 'json'], { dryRun: false, timeout });
      const paneId = latestPaneForCwd(result?.stdout, repo);
      if (paneId) return paneId;
    } catch {
      // la ventana aún no registra su mux; se reintenta
    }
    if (attempt < attempts - 1 && retryDelay > 0) await sleep(retryDelay);
  }
  return '';
}

// Abre una terminal para el comando indicado con la cadena de fallback de
// Windows: wezterm cli spawn -> wezterm start -> wt.exe -> powershell.exe.
export async function openTerminal(options = {}) {
  const repo = String(options.repo || '');
  const command = Array.isArray(options.command) ? options.command.map(String) : [];
  const shellCommand = windowsShellCommand(command);
  const timeout = Number(options.timeout) || 20000;
  const runWez = options.runWez || ((args, opts) => runWezTerm(args, opts));
  const runRaw = options.runRaw || runCommand;
  const parsePane = options.parsePane || parsePaneId;
  const sleep = options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const captureDelay = options.captureDelay != null ? Number(options.captureDelay) : PANE_CAPTURE_DELAY;
  const wezArgs = ['cli', 'spawn', '--cwd', repo, '--', ...shellCommand];

  if (options.dryRun) {
    return {
      ok: true,
      dryRun: true,
      backend: TERMINAL_BACKENDS.WEZTERM,
      paneId: 'dry-run',
      commandText: textOf(['wezterm', ...wezArgs]),
    };
  }

  const errors = [];
  try {
    const result = await runWez(wezArgs, { dryRun: false, timeout });
    const paneId = parsePane(result?.stdout);
    if (!paneId) throw new Error('WezTerm no devolvió pane_id al lanzar la sesión');
    return {
      ok: true,
      backend: TERMINAL_BACKENDS.WEZTERM,
      paneId,
      commandText: textOf(['wezterm', ...wezArgs]),
    };
  } catch (error) {
    errors.push(error);
  }

  // Sin servidor WezTerm vivo, `start` abre una ventana nueva.
  const last = errors[errors.length - 1];
  if (!isMissingBinary(last)) {
    const startArgs = ['start', '--cwd', repo, '--', ...shellCommand];
    try {
      await runRaw('wezterm', startArgs, { dryRun: false, timeout, wait: false });
      const paneId = await capturePaneForCwd({
        runWez, repo, timeout, sleep, delay: captureDelay,
      });
      return {
        ok: true,
        backend: TERMINAL_BACKENDS.WEZTERM_START,
        paneId,
        paneCaptured: Boolean(paneId),
        commandText: textOf(['wezterm', ...startArgs]),
      };
    } catch (error) {
      errors.push(error);
    }
  }

  const wtArgs = ['-d', repo, ...shellCommand];
  try {
    await runRaw('wt.exe', wtArgs, { dryRun: false, timeout, wait: false });
    return {
      ok: true,
      backend: TERMINAL_BACKENDS.WT,
      paneId: '',
      commandText: textOf(['wt.exe', ...wtArgs]),
    };
  } catch (error) {
    errors.push(error);
  }

  const psArgs = ['-NoProfile', '-NoExit', '-Command', powershellScript(repo, command)];
  try {
    await runRaw('powershell.exe', psArgs, { dryRun: false, timeout, wait: false });
    return {
      ok: true,
      backend: TERMINAL_BACKENDS.POWERSHELL,
      paneId: '',
      commandText: textOf(['powershell.exe', ...psArgs]),
    };
  } catch (error) {
    errors.push(error);
  }

  const error = errors[errors.length - 1];
  return {
    ok: false,
    backend: TERMINAL_BACKENDS.NONE,
    paneId: '',
    error: error?.message || 'No se pudo abrir ninguna terminal',
    errors: errors.map((item) => item?.message || String(item)),
  };
}

// Lee el texto visible de un pane para verificar el arranque real del CLI.
// Reutiliza la resolución de WEZTERM_UNIX_SOCKET de runWezTerm y nunca lanza.
export async function getPaneText(paneId, options = {}) {
  const { startLine = -80 } = options;
  const id = String(paneId ?? '').trim();
  if (!id) return { ok: false, text: '', error: 'paneId vacío' };
  const runWez = options.runWez || ((args, opts) => runWezTerm(args, opts));
  try {
    const result = await runWez(
      ['cli', 'get-text', '--pane-id', id, '--start-line', String(startLine)],
      { dryRun: options.dryRun, timeout: Number(options.timeout) || DEFAULT_TIMEOUT },
    );
    return { ok: true, text: String(result?.stdout || ''), error: '' };
  } catch (error) {
    return { ok: false, text: '', error: error?.message || String(error) };
  }
}
