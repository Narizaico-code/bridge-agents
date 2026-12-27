#!/usr/bin/env node
'use strict';

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkNodeVersion } from '../src/cli/prereqs.js';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function packageVersion() {
  try {
    const pkg = JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
    return pkg.version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export const HELP = `bridge-agents · puente Human-in-the-Loop entre Gemini (Drive + Gmail) y agentes CLI locales

Uso:
  bridge-agents init [opciones]     Asistente de 3 pasos: Gmail opcional, App Password y menú de agentes MCP
  bridge-agents start [--port <n>]  Levanta la Aduana local (index.js) en primer plano
  bridge-agents doctor [opciones]   Diagnóstico de entorno, token/ngrok, terminal y MCP
  bridge-agents mcp                 Lanza el servidor MCP por stdio (mcp/server.js)
  bridge-agents autostart <enable|disable|status>
                                    Arranque oculto automático con Windows (sin admin)
  bridge-agents --help | --version

Opciones de init:
  --yes, -y                Aplica sin preguntas (modo no interactivo)
  --dry-run                Escribe BRIDGE_DRY_RUN=true (simulación; por defecto false)
  --skip-install           No instala prerequisitos con winget
  --no-autostart           En Windows, omite el arranque automático con la PC
  --drive-dir <ruta>       Carpeta local de Google Drive donde se creará bridge/ (por defecto ~/Google-Drive/bridge)
  --projects-root <ruta>   Carpeta raíz de tus proyectos locales (por defecto ~/Proyectos)
  --slug <slug>            Proyecto opcional dentro de bridge/
  --agents <lista>         claude,opencode,cursor,grok,antigravity,codex | all | none
  --base-dir <ruta>        Base de configs MCP (por defecto: carpeta del usuario)
  --env-path <ruta>        .env destino (por defecto ~/.bridge-agents/.env; alias --dotenv)
  --email <correo>         Tu Gmail para avisos automáticos (opcional)
  --smtp-pass <clave>      Contraseña de Aplicación de Gmail (opcional)
  --remote / --no-remote   Token de acceso automático (por defecto activo)
  --token <token>          Token explícito (implica --remote)
  --ngrok                  BRIDGE_ENABLE_NGROK=true (opt-in; exige token)
  --port <n>               Puerto local de la Aduana (por defecto 4310)

Opciones de doctor:
  --json                   Salida JSON completa
  --env-path <ruta>        .env a revisar (por defecto ./.env si existe o ~/.bridge-agents/.env)
  --base-dir <ruta>        Base de configs MCP (por defecto: carpeta del usuario)

Notas:
  - Requiere Node.js >= 22.13.0; si falta, se muestra cómo actualizarlo (winget o nodejs.org).
  - init guarda .env en ~/.bridge-agents/.env (nunca en process.cwd()), con backup .bak.<ts> si ya existe.
  - El servidor, doctor y MCP buscan primero ./.env y caen a ~/.bridge-agents/.env automáticamente.
  - En terminal interactiva, el selector de agentes usa flechas, Espacio y Enter y pre-marca solo los CLIs detectados.
  - Al aplicar copia docs/gemini-skill/SKILL.md en bridge/GEMINI-SKILL.md y deja la skill lista para Gemini en el portapapeles (Ctrl+V).
  - init escribe .env con BRIDGE_DRY_RUN=false (modo real), token automático y BRIDGE_ENABLE_NGROK=false por defecto.
  - Si .env o una config MCP ya existen, se crea un backup .bak.<ts> antes de fusionar.
  - Codex CLI se registra en ~/.codex/config.toml con [mcp_servers.bridge-agents].
  - Los agentes usan el launcher estable ~/.bridge-agents/mcp-server.cjs (node <ruta>).
  - En Windows, init activa el autostart oculto (--no-autostart para omitir).
  - Usa --help con cada subcomando para ver su detalle.
`;

export async function main(argv = process.argv.slice(2)) {
  const nodeCheck = checkNodeVersion();
  if (!nodeCheck.ok) {
    process.stderr.write(`${nodeCheck.message}\n`);
    return 1;
  }
  const { loadEnv } = await import('../configs/load-env.js');
  loadEnv();
  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === '-h' || command === 'help') {
    process.stdout.write(HELP);
    return 0;
  }
  if (command === '--version' || command === '-v' || command === '-V') {
    process.stdout.write(`${packageVersion()}\n`);
    return 0;
  }
  if (command === 'init') {
    const { runInit } = await import('../src/cli/init.js');
    const result = await runInit(rest);
    if (result.cancelled) return 0;
    return result.ok === false ? 1 : 0;
  }
  if (command === 'doctor') {
    const { runDoctorCommand } = await import('../src/cli/doctor.js');
    const result = await runDoctorCommand(rest);
    return result.ok === false ? 1 : 0;
  }
  if (command === 'start') {
    const { runStart } = await import('../src/cli/start.js');
    const result = await runStart(rest);
    if (result.help) return 0;
    return typeof result.code === 'number' ? result.code : 0;
  }
  if (command === 'mcp') {
    const { runMcp } = await import('../src/cli/start.js');
    const result = await runMcp(rest);
    if (result.help) return 0;
    return typeof result.code === 'number' ? result.code : 0;
  }
  if (command === 'autostart') {
    const { runAutostartCommand } = await import('../src/cli/autostart.js');
    const result = await runAutostartCommand(rest);
    if (result.help) return 0;
    return typeof result.code === 'number' ? result.code : (result.ok === false ? 1 : 0);
  }
  process.stderr.write(`Comando desconocido: ${command}\n\n${HELP}`);
  return 1;
}

main().then((code) => {
  process.exitCode = code;
}).catch((error) => {
  process.stderr.write(`Error: ${error?.message || error}\n`);
  process.exitCode = 1;
});
