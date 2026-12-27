'use strict';

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const SERVER_ENTRY = path.join(repoRoot, 'index.js');
export const MCP_SERVER_PATH = path.join(repoRoot, 'mcp', 'server.js');

export const START_HELP = `Uso: bridge-agents start [--port <n>]

Levanta el servidor local (Aduana) ejecutando index.js en primer plano.
  --port <n>   Puerto HTTP local (1-65535; por defecto el de .env o 4310)
  --help, -h   Muestra esta ayuda
`;

export const MCP_HELP = `Uso: bridge-agents mcp

Lanza el servidor MCP por stdio (mcp/server.js). Respeta BRIDGE_API_URL
(por defecto http://127.0.0.1:4310) y no imprime nada en stdout fuera del
protocolo JSON-RPC.
`;

export function parseStartArgs(argv = []) {
  const options = { port: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
      continue;
    }
    let value;
    if (arg === '--port') {
      i += 1;
      value = argv[i];
    } else if (arg.startsWith('--port=')) {
      value = arg.slice('--port='.length);
    } else {
      throw new Error(`Opción desconocida: ${arg}`);
    }
    if (value === undefined || value === '') throw new Error('Falta el valor para --port');
    const port = Number(value);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`Puerto inválido: ${value} (usa un entero entre 1 y 65535)`);
    }
    options.port = port;
  }
  return options;
}

function runChild(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, windowsHide: true });
    const forward = (signal) => {
      try {
        child.kill(signal);
      } catch {
        // el hijo ya terminó
      }
    };
    const onSigint = () => forward('SIGINT');
    const onSigterm = () => forward('SIGTERM');
    process.once('SIGINT', onSigint);
    process.once('SIGTERM', onSigterm);
    const cleanup = () => {
      process.removeListener('SIGINT', onSigint);
      process.removeListener('SIGTERM', onSigterm);
    };
    child.once('error', (error) => {
      cleanup();
      reject(error);
    });
    child.once('exit', (code, signal) => {
      cleanup();
      resolve({ code: code ?? (signal ? 1 : 0), signal: signal || null });
    });
  });
}

export async function runStart(argv = [], context = {}) {
  const output = context.output || process.stdout;
  const options = parseStartArgs(argv);
  if (options.help) {
    output.write(START_HELP);
    return { help: true, ok: true };
  }
  const env = { ...(context.env || process.env) };
  if (options.port) env.PORT = String(options.port);
  const result = await runChild(
    context.nodePath || process.execPath,
    [SERVER_ENTRY],
    { cwd: context.cwd || process.cwd(), env, stdio: 'inherit' },
  );
  return { help: false, ok: result.code === 0, ...result };
}

export async function runMcp(argv = [], context = {}) {
  const output = context.output || process.stdout;
  if (argv.includes('--help') || argv.includes('-h')) {
    output.write(MCP_HELP);
    return { help: true, ok: true };
  }
  if (argv.length) throw new Error(`Argumento desconocido para mcp: ${argv[0]}`);
  const env = { ...(context.env || process.env) };
  const result = await runChild(
    context.nodePath || process.execPath,
    [MCP_SERVER_PATH],
    { cwd: context.cwd || process.cwd(), env, stdio: 'inherit' },
  );
  return { help: false, ok: result.code === 0, ...result };
}
