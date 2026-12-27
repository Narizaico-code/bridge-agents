'use strict';

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRootDefault = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const MCP_LAUNCHER_FILE = 'mcp-server.cjs';
export const MCP_FALLBACK_PACKAGE = 'github:Narizaico-code/bridge-agents';

export function getMcpLauncherPath(baseDir = os.homedir()) {
  return path.join(path.resolve(baseDir), '.bridge-agents', MCP_LAUNCHER_FILE);
}

export function buildMcpLauncherSource(options = {}) {
  const repoRoot = path.resolve(options.repoRoot || repoRootDefault);
  const serverPath = options.serverPath
    ? path.resolve(options.serverPath)
    : path.join(repoRoot, 'mcp', 'server.js');
  const fallbackPackage = options.fallbackPackage || MCP_FALLBACK_PACKAGE;
  const fallbackCommand = `npx -y ${fallbackPackage} mcp`;
  return `#!/usr/bin/env node
'use strict';
// Launcher estable de bridge-agents MCP.
// Intenta usar la copia instalada y, si desaparece (por ejemplo al limpiar la
// caché _npx), cae automáticamente a: ${fallbackCommand}
const { spawn } = require('node:child_process');
const fs = require('node:fs');

const INSTALLED_SERVER = ${JSON.stringify(serverPath)};
const FALLBACK_PACKAGE = ${JSON.stringify(fallbackPackage)};
const FALLBACK_ARGS = ['-y', FALLBACK_PACKAGE, 'mcp'];
const REST = process.argv.slice(2);

function findInstalled() {
  const candidates = [process.env.BRIDGE_MCP_SERVER, INSTALLED_SERVER].filter(Boolean);
  for (const candidate of candidates) {
    try {
      const resolved = require.resolve(candidate);
      if (resolved) return resolved;
    } catch {
      // sigue con existsSync por si el archivo existe pero no es resoluble
    }
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // candidato inválido
    }
  }
  return null;
}

function run(command, args, shell) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, {
        stdio: 'inherit',
        windowsHide: true,
        shell: Boolean(shell),
      });
    } catch (error) {
      resolve({ failedToSpawn: true, error });
      return;
    }
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    for (const signal of ['SIGINT', 'SIGTERM']) {
      process.on(signal, () => {
        try { child.kill(signal); } catch { /* ya terminó */ }
      });
    }
    child.once('error', (error) => finish({ failedToSpawn: true, error }));
    child.once('exit', (code, signal) => finish({ code: code ?? (signal ? 1 : 0), signal: signal || null }));
  });
}

async function main() {
  const installed = findInstalled();
  if (installed) {
    const result = await run(process.execPath, [installed, ...REST], false);
    if (!result.failedToSpawn) {
      process.exitCode = result.code || 0;
      return;
    }
  }
  const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const result = await run(npx, [...FALLBACK_ARGS, ...REST], process.platform === 'win32');
  process.exitCode = result.failedToSpawn ? 1 : (result.code || 0);
}

main();
`;
}

export function writeMcpLauncher(options = {}) {
  const baseDir = path.resolve(options.baseDir || options.home || os.homedir());
  const file = getMcpLauncherPath(baseDir);
  const content = buildMcpLauncherSource(options);
  const existed = existsSync(file);
  let previous = null;
  if (existed) {
    try {
      previous = readFileSync(file, 'utf8');
    } catch {
      previous = null;
    }
  }
  if (previous === content) {
    return { path: file, file, status: 'unchanged', created: false, updated: false };
  }
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content, 'utf8');
  return {
    path: file,
    file,
    status: existed ? 'updated' : 'created',
    created: !existed,
    updated: existed,
  };
}
