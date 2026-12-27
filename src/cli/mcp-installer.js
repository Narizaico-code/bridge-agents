'use strict';

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { emitKeypressEvents } from 'node:readline';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { backupFile } from './env-file.js';
import { getMcpLauncherPath, writeMcpLauncher } from './mcp-launcher.js';

export const MCP_SERVER_NAME = 'bridge-agents';
export const AGENT_NAMES = ['claude', 'opencode', 'cursor', 'grok', 'antigravity', 'codex'];

// Comando CLI que delata que cada agente está instalado en el sistema.
export const AGENT_CLIS = {
  claude: 'claude',
  opencode: 'opencode',
  cursor: 'cursor-agent',
  grok: 'grok',
  antigravity: 'agy',
  codex: 'codex',
};

const repoRootDefault = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// Rutas globales reales relativas al directorio base (por defecto la carpeta
// del usuario; tests pueden pasar --base-dir temporal). Claude Code lee
// ~/.claude.json, OpenCode ~/.config/opencode/opencode.json, Grok Build usa su
// propio archivo (~/.grok/mcp.json) para no pisar la configuración de Cursor.
export const AGENTS = {
  claude: { label: 'Claude Code', file: ['.claude.json'], format: 'mcpServers' },
  opencode: { label: 'OpenCode', file: ['.config', 'opencode', 'opencode.json'], format: 'opencode' },
  cursor: { label: 'Cursor', file: ['.cursor', 'mcp.json'], format: 'mcpServers' },
  grok: { label: 'Grok Build', file: ['.grok', 'mcp.json'], format: 'mcpServers' },
  antigravity: { label: 'Antigravity CLI', file: ['.gemini', 'config', 'mcp_config.json'], format: 'antigravity' },
  codex: { label: 'Codex CLI', file: ['.codex', 'config.toml'], format: 'toml' },
};

export const CURSOR_AGENT_ENABLE_ARGS = ['mcp', 'enable', MCP_SERVER_NAME];

const AGENT_ALIASES = {
  claude: 'claude',
  'claude-code': 'claude',
  claudecode: 'claude',
  opencode: 'opencode',
  'opencode-go': 'opencode',
  cursor: 'cursor',
  grok: 'grok',
  'grok-build': 'grok',
  grokbuild: 'grok',
  antigravity: 'antigravity',
  'antigravity-cli': 'antigravity',
  antigravitycli: 'antigravity',
  codex: 'codex',
  'codex-cli': 'codex',
  codexcli: 'codex',
};

export function getAgentConfigPath(agent, baseDir = os.homedir()) {
  const meta = AGENTS[agent];
  if (!meta) throw new Error(`Agente MCP desconocido: ${agent}`);
  return path.join(path.resolve(baseDir), ...meta.file);
}

export function agentConfigPaths(baseDir = os.homedir()) {
  const out = {};
  for (const agent of AGENT_NAMES) out[agent] = getAgentConfigPath(agent, baseDir);
  return out;
}

export function parseAgents(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (!text) return [];
  const picked = [];
  const push = (agent) => {
    if (!picked.includes(agent)) picked.push(agent);
  };
  for (const token of text.split(/[,\s;]+/).filter(Boolean)) {
    if (token === 'all' || token === 'todos') {
      for (const agent of AGENT_NAMES) push(agent);
      continue;
    }
    if (token === 'none' || token === 'ninguno') {
      picked.length = 0;
      continue;
    }
    const agent = AGENT_ALIASES[token];
    if (!agent) {
      throw new Error(`Agente desconocido: ${token} (válidos: ${AGENT_NAMES.join(', ')}, all, none)`);
    }
    push(agent);
  }
  return picked;
}

function defaultCommandRunner(command, args = []) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000,
  });
  return {
    ok: !result.error && result.status === 0,
    status: typeof result.status === 'number' ? result.status : -1,
    stdout: String(result.stdout || ''),
    stderr: String(result.stderr || ''),
    error: result.error || null,
  };
}

// Detección inyectable/mockeable: recibe runner(command, args) o
// commandExists(nombre) y devuelve el estado de los 5 CLIs de agentes.
export function detectInstalledAgents(options = {}) {
  const platform = options.platform || process.platform;
  const command = platform === 'win32' ? 'where' : 'which';
  const runner = options.runner || defaultCommandRunner;
  const commandExists = typeof options.commandExists === 'function' ? options.commandExists : null;
  const result = {};
  for (const agent of AGENT_NAMES) {
    const cli = AGENT_CLIS[agent];
    let installed = false;
    let executablePath = null;
    try {
      if (commandExists) {
        const found = commandExists(cli);
        if (typeof found === 'string') {
          installed = found.length > 0;
          executablePath = found;
        } else {
          installed = Boolean(found);
        }
      } else {
        const res = runner(command, [cli]);
        const lines = String(res?.stdout || '')
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean);
        installed = Boolean(res?.ok && lines.length);
        executablePath = lines[0] || null;
      }
    } catch {
      installed = false;
    }
    result[agent] = { agent, cli, installed, path: executablePath };
  }
  return result;
}

function isDetected(detected, agent) {
  if (!detected) return false;
  if (Array.isArray(detected)) return detected.includes(agent);
  const entry = detected[agent];
  if (typeof entry === 'boolean') return entry;
  if (entry && typeof entry === 'object') return Boolean(entry.installed);
  return Boolean(entry);
}

function displayConfigPath(agent) {
  return path.join('~', ...AGENTS[agent].file);
}

export function mcpEntryFor(agent, options = {}) {
  if (!AGENTS[agent]) throw new Error(`Agente MCP desconocido: ${agent}`);
  const repoRoot = path.resolve(options.repoRoot || repoRootDefault);
  const apiUrl = options.apiUrl || 'http://127.0.0.1:4310';
  const baseDir = path.resolve(options.baseDir || options.home || os.homedir());
  const serverPath = options.useLauncher === false
    ? path.join(repoRoot, 'mcp', 'server.js')
    : path.resolve(options.launcherPath || getMcpLauncherPath(baseDir));
  if (agent === 'opencode') {
    return {
      type: 'local',
      command: ['node', serverPath],
      environment: { BRIDGE_API_URL: apiUrl },
      protocol: 'legacy',
      codemode: false,
    };
  }
  if (agent === 'antigravity') {
    return { command: 'node', args: [serverPath], env: { BRIDGE_API_URL: apiUrl } };
  }
  if (agent === 'codex') {
    return { command: 'node', args: [serverPath] };
  }
  return {
    type: 'stdio',
    command: 'node',
    args: [serverPath],
    env: { BRIDGE_API_URL: apiUrl },
  };
}

// Ejecuta `cursor-agent mcp enable bridge-agents` best-effort si cursor-agent
// está disponible en PATH. Inyectable mediante options.runner/commandExists.
export function enableCursorAgentMcp(options = {}) {
  const platform = options.platform || process.platform;
  const runner = options.runner || defaultCommandRunner;
  const command = platform === 'win32' ? 'where' : 'which';
  let available = false;
  try {
    if (typeof options.commandExists === 'function') {
      const found = options.commandExists('cursor-agent');
      available = typeof found === 'string' ? found.length > 0 : Boolean(found);
    } else {
      const probe = runner(command, ['cursor-agent']);
      available = Boolean(probe?.ok);
    }
  } catch {
    available = false;
  }
  if (!available) {
    return {
      agent: 'cursor',
      command: 'cursor-agent',
      args: [...CURSOR_AGENT_ENABLE_ARGS],
      ok: false,
      skipped: true,
      enabled: false,
      status: 'pending',
      reason: 'cursor-agent no está en PATH',
    };
  }
  try {
    const result = runner('cursor-agent', [...CURSOR_AGENT_ENABLE_ARGS]);
    const ok = result?.ok !== false;
    return {
      agent: 'cursor',
      command: 'cursor-agent',
      args: [...CURSOR_AGENT_ENABLE_ARGS],
      ok,
      skipped: false,
      enabled: ok,
      status: ok ? 'ready' : 'pending',
      stdout: String(result?.stdout || ''),
      stderr: String(result?.stderr || ''),
      error: ok ? null : (result?.error?.message || String(result?.stderr || 'cursor-agent falló')),
    };
  } catch (error) {
    return {
      agent: 'cursor',
      command: 'cursor-agent',
      args: [...CURSOR_AGENT_ENABLE_ARGS],
      ok: false,
      skipped: false,
      enabled: false,
      status: 'pending',
      error: error?.message || String(error),
    };
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

// Inserta/actualiza solo la entrada bridge-agents sin borrar otros MCPs ni
// claves ajenas del archivo.
export function mergeMcpConfig(agent, existing, entry) {
  const meta = AGENTS[agent];
  if (!meta) throw new Error(`Agente MCP desconocido: ${agent}`);
  const config = isPlainObject(existing) ? structuredClone(existing) : {};
  if (meta.format === 'opencode') {
    if (!config.$schema) config.$schema = 'https://opencode.ai/config.json';
    if (!isPlainObject(config.mcp)) config.mcp = {};
    if (!isPlainObject(config.mcp.servers)) config.mcp.servers = {};
    config.mcp.servers[MCP_SERVER_NAME] = entry;
    return config;
  }
  if (!isPlainObject(config.mcpServers)) config.mcpServers = {};
  config.mcpServers[MCP_SERVER_NAME] = entry;
  return config;
}

const CODEX_SECTION_RE = /^\s*\[mcp_servers\.bridge-agents\]\s*$/m;

export function buildCodexTomlSection(options = {}) {
  const entry = mcpEntryFor('codex', options);
  const command = Array.isArray(entry.command) ? entry.command[0] : entry.command;
  const args = Array.isArray(entry.args) ? entry.args : [entry.args];
  return [
    `[mcp_servers.${MCP_SERVER_NAME}]`,
    `command = ${JSON.stringify(String(command))}`,
    `args = [${args.map((item) => JSON.stringify(String(item))).join(', ')}]`,
  ].join('\n');
}

function installCodex(file, existed, options) {
  let text = '';
  if (existed) {
    try {
      text = readFileSync(file, 'utf8');
    } catch (error) {
      return { agent: 'codex', file, status: 'error', error: `no se pudo leer: ${error.message}` };
    }
    if (CODEX_SECTION_RE.test(text)) {
      return { agent: 'codex', file, status: 'unchanged' };
    }
  }
  const section = buildCodexTomlSection(options);
  let base = text;
  if (base && !base.endsWith('\n')) base += '\n';
  if (base.trim()) base += '\n';
  const merged = `${base}${section}\n`;
  mkdirSync(path.dirname(file), { recursive: true });
  const backup = existed ? backupFile(file) : null;
  writeFileSync(file, merged, 'utf8');
  return { agent: 'codex', file, status: existed ? 'updated' : 'created', backup };
}

function installOne(agent, options) {
  const baseDir = path.resolve(options.baseDir || os.homedir());
  const file = getAgentConfigPath(agent, baseDir);
  const meta = AGENTS[agent];
  const existed = existsSync(file);
  if (meta.format === 'toml') {
    return installCodex(file, existed, options);
  }
  const entry = mcpEntryFor(agent, options);
  let existing = null;

  if (existed) {
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch (error) {
      return { agent, file, status: 'error', error: `no se pudo leer: ${error.message}` };
    }
    if (text.trim()) {
      try {
        existing = JSON.parse(text);
      } catch (error) {
        return { agent, file, status: 'error', error: `JSON inválido: ${error.message}` };
      }
      if (!isPlainObject(existing)) {
        return { agent, file, status: 'error', error: 'la raíz del JSON no es un objeto' };
      }
    }
  }

  const merged = mergeMcpConfig(agent, existing, entry);
  if (existed && isPlainObject(existing) && isDeepStrictEqual(merged, existing)) {
    return { agent, file, status: 'unchanged' };
  }

  mkdirSync(path.dirname(file), { recursive: true });
  const backup = existed ? backupFile(file) : null;
  writeFileSync(file, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
  return { agent, file, status: existed ? 'updated' : 'created', backup };
}

export function installMcp(options = {}) {
  const baseDir = path.resolve(options.baseDir || options.home || os.homedir());
  const agents = Array.isArray(options.agents)
    ? parseAgents(options.agents.join(','))
    : parseAgents(options.agents ?? AGENT_NAMES.join(','));
  let launcher = null;
  if (options.useLauncher !== false && !options.launcherPath) {
    try {
      launcher = writeMcpLauncher({
        baseDir,
        repoRoot: options.repoRoot,
        serverPath: options.serverPath,
      });
    } catch (error) {
      launcher = { error: error.message };
    }
  }
  const installOptions = {
    ...options,
    baseDir,
    launcherPath: options.launcherPath || launcher?.path || getMcpLauncherPath(baseDir),
  };
  const results = [];
  for (const agent of agents) {
    try {
      const result = installOne(agent, installOptions);
      if (agent === 'cursor' && result.status !== 'error') {
        const wantsCursorEnable = options.enableCursor === true
          || typeof options.runner === 'function'
          || typeof options.commandExists === 'function'
          || options.enableCursorMcp === true;
        if (wantsCursorEnable) {
          const cursorResult = enableCursorAgentMcp({
            platform: options.platform,
            runner: options.runner,
            commandExists: options.commandExists,
          });
          result.cursorAgent = cursorResult;
          if (!cursorResult.enabled) result.cursorStatus = 'pending';
          else result.cursorStatus = 'ready';
        }
      }
      results.push(result);
    } catch (error) {
      results.push({
        agent,
        file: AGENTS[agent] ? getAgentConfigPath(agent, baseDir) : null,
        status: 'error',
        error: error.message,
      });
    }
  }
  return results;
}

export function inspectMcpConfigs(baseDir = os.homedir()) {
  return AGENT_NAMES.map((agent) => {
    const meta = AGENTS[agent];
    const file = getAgentConfigPath(agent, baseDir);
    const out = { agent, label: meta.label, file, exists: existsSync(file), configured: false };
    if (!out.exists) return out;
    try {
      const text = readFileSync(file, 'utf8');
      if (meta.format === 'toml') {
        out.configured = CODEX_SECTION_RE.test(text);
      } else {
        const config = JSON.parse(text);
        out.configured = meta.format === 'opencode'
          ? Boolean(config?.mcp?.servers?.[MCP_SERVER_NAME])
          : Boolean(config?.mcpServers?.[MCP_SERVER_NAME]);
      }
    } catch (error) {
      out.error = `archivo inválido: ${error.message}`;
    }
    return out;
  });
}

function selectionLines(detected, selected, index) {
  const anyDetected = AGENT_NAMES.some((agent) => isDetected(detected, agent));
  const lines = ['Elige en qué agentes instalar el conector MCP "bridge-agents":'];
  if (!anyDetected) {
    lines.push('No se detectó ningún agente instalado; marca los que planees instalar después o déjalo vacío y pulsa Enter para seguir.');
  }
  AGENT_NAMES.forEach((agent, position) => {
    const meta = AGENTS[agent];
    const cursor = position === index ? '>' : ' ';
    const mark = selected.has(agent) ? '[x]' : '[ ]';
    const status = isDetected(detected, agent) ? '(detectado)' : '(no instalado)';
    lines.push(`${cursor} ${mark} ${meta.label} (${agent}) ${status} -> ${displayConfigPath(agent)}`);
  });
  lines.push('Flechas ↑/↓ para moverte · Espacio para marcar/desmarcar · Enter para continuar');
  return lines;
}

function selectAgentsRaw(options, detected) {
  const input = options.input || process.stdin;
  const output = options.output || process.stdout;
  return new Promise((resolve, reject) => {
    let index = 0;
    let firstRender = true;
    let lineCount = 0;
    const selected = new Set(AGENT_NAMES.filter((agent) => isDetected(detected, agent)));

    const render = () => {
      const lines = selectionLines(detected, selected, index);
      if (firstRender) {
        output.write(`${lines.join('\n')}\n`);
        firstRender = false;
      } else {
        output.write(`\x1b[${lineCount}A`);
        for (const line of lines) output.write(`\x1b[2K${line}\n`);
      }
      lineCount = lines.length;
    };

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      input.removeListener('keypress', onKeypress);
      try { input.setRawMode(false); } catch { /* stream sin raw mode */ }
      try { input.pause(); } catch { /* stream sin pause */ }
      output.write('\x1b[?25h');
    };
    const finish = (value) => {
      cleanup();
      resolve(value);
    };
    const fail = (error) => {
      cleanup();
      reject(error);
    };
    const onKeypress = (str, key = {}) => {
      const name = key?.name;
      if (key?.ctrl && name === 'c') {
        const error = new Error('Selección cancelada');
        error.code = 'INIT_CANCELLED';
        fail(error);
        return;
      }
      if (name === 'up' || name === 'k') {
        index = (index - 1 + AGENT_NAMES.length) % AGENT_NAMES.length;
        render();
      } else if (name === 'down' || name === 'j') {
        index = (index + 1) % AGENT_NAMES.length;
        render();
      } else if (name === 'space' || str === ' ') {
        const agent = AGENT_NAMES[index];
        if (selected.has(agent)) selected.delete(agent);
        else selected.add(agent);
        render();
      } else if (name === 'return' || name === 'enter') {
        finish(AGENT_NAMES.filter((agent) => selected.has(agent)));
      }
    };

    try {
      emitKeypressEvents(input);
      if (typeof input.setRawMode === 'function') input.setRawMode(true);
      if (typeof input.resume === 'function') input.resume();
      output.write('\x1b[?25l');
      input.on('keypress', onKeypress);
      render();
    } catch (error) {
      fail(error);
    }
  });
}

async function selectAgentsText(options, detected) {
  const output = options.output || process.stdout;
  const detectedList = AGENT_NAMES.filter((agent) => isDetected(detected, agent));
  output.write('\nElige en qué agentes instalar el conector MCP "bridge-agents":\n');
  AGENT_NAMES.forEach((agent, index) => {
    const meta = AGENTS[agent];
    const status = isDetected(detected, agent) ? '(detectado)' : '(no instalado)';
    const mark = detectedList.includes(agent) ? '[x]' : '[ ]';
    output.write(`  ${index + 1}. ${mark} ${meta.label} (${agent}) ${status} -> ${displayConfigPath(agent)}\n`);
  });
  if (!detectedList.length) {
    output.write('No se detectó ningún agente instalado; puedes marcar los que planees instalar después o dejar vacío y seguir.\n');
  }
  const prompt = `Selecciona números o nombres separados por coma (all, none; Enter = ${detectedList.length ? detectedList.join(', ') : 'ninguno'}): `;
  let answer;
  if (typeof options.question === 'function') {
    answer = await options.question(prompt);
  } else if (options.rl) {
    answer = await options.rl.question(prompt);
  } else {
    const rl = createInterface({ input: options.input || process.stdin, output });
    try {
      answer = await rl.question(prompt);
    } finally {
      rl.close();
    }
  }
  const text = String(answer ?? '').trim();
  if (!text) return detectedList;
  const picked = [];
  const push = (agent) => {
    if (!picked.includes(agent)) picked.push(agent);
  };
  for (const token of text.toLowerCase().split(/[,\s;]+/).filter(Boolean)) {
    if (token === 'all' || token === 'todos') {
      for (const agent of AGENT_NAMES) push(agent);
    } else if (token === 'none' || token === 'ninguno') {
      picked.length = 0;
    } else if (/^\d+$/.test(token)) {
      const index = Number(token) - 1;
      if (index < 0 || index >= AGENT_NAMES.length) throw new Error(`Opción fuera de rango: ${token}`);
      push(AGENT_NAMES[index]);
    } else {
      push(...parseAgents(token));
    }
  }
  return picked;
}

export async function selectAgentsInteractive(options = {}) {
  const input = options.input || process.stdin;
  const output = options.output || process.stdout;
  const detected = options.detected || detectInstalledAgents(options);
  const isTTY = options.isTTY !== undefined
    ? Boolean(options.isTTY)
    : Boolean(input.isTTY);
  if (isTTY && typeof input.setRawMode === 'function') {
    return selectAgentsRaw({ ...options, input, output }, detected);
  }
  return selectAgentsText({ ...options, input, output }, detected);
}
