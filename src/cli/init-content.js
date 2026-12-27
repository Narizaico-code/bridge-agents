'use strict';

import { AGENTS } from './mcp-installer.js';

export const GEMINI_SKILL_SOURCE = 'docs/gemini-skill/SKILL.md';
export const GEMINI_SKILL_URL = 'https://raw.githubusercontent.com/Narizaico-code/bridge-agents/main/docs/gemini-skill/SKILL.md';
export const GMAIL_APP_PASSWORD_URL = 'https://myaccount.google.com/apppasswords';
export const GEMINI_FILTER = 'subject:"[BRIDGE-NEON] <slug-proyecto>/"';

export const INIT_HELP = `Uso: bridge-agents init [opciones]

Asistente ultra-corto de 3 pasos, sin preguntas innecesarias:
  1) Correo de Gmail (opcional; Enter para omitir si solo pruebas en local)
  2) Contraseña de Aplicación de 16 letras (solo si indicas correo)
  3) Menú interactivo con flechas ↑/↓, Espacio y Enter para elegir agentes MCP
Al confirmar el menú se aplica todo de una vez: crea bridge/ (por defecto
~/Google-Drive/bridge), escribe el .env en ~/.bridge-agents/.env (con backup
.bak.<ts> si ya existe), genera BRIDGE_ACCESS_TOKEN si falta, registra el MCP
"bridge-agents" (incluido Codex en ~/.codex/config.toml) y copia al portapapeles
la skill bridge-agentes lista para pegar en Gemini (Ctrl+V). El puerto local
es 4310 por defecto.

Opciones avanzadas:
  --yes, -y                Modo no interactivo (sin preguntas)
  --dry-run                Escribe BRIDGE_DRY_RUN=true (simulación; por defecto false)
  --skip-install           No pregunta ni instala prerequisitos con winget
  --no-autostart           En Windows, no activa el arranque automático con la PC
  --drive-dir <ruta>       Carpeta local de Google Drive donde se creará bridge/
  --projects-root <ruta>   Carpeta raíz de tus proyectos locales (por defecto ~/Proyectos)
  --slug <slug>            Proyecto opcional dentro de bridge/ (no se pregunta)
  --agents <lista>         claude,opencode,cursor,grok,antigravity,codex | all | none
  --base-dir <ruta>        Base de configs MCP (por defecto: carpeta del usuario)
  --env-path <ruta>        .env destino (por defecto: ~/.bridge-agents/.env; alias --dotenv)
  --email <correo>         Tu Gmail para avisos automáticos (opcional)
  --smtp-pass <clave>      Contraseña de Aplicación de Gmail (opcional)
  --remote / --no-remote   Token de acceso automático (por defecto activo)
  --token <token>          Token explícito (implica --remote)
  --ngrok                  BRIDGE_ENABLE_NGROK=true (opt-in; exige token)
  --port <n>               Puerto local de la Aduana (por defecto 4310)
  --help, -h               Muestra esta ayuda

En Windows, init activa automáticamente el arranque oculto con Windows
(~/.bridge-agents/start-hidden.vbs + carpeta Startup) salvo --no-autostart.
Para quitarlo después: bridge-agents autostart disable
`;

export class InitCancelledError extends Error {
  constructor() {
    super('Configuración cancelada por la persona usuaria');
    this.name = 'InitCancelledError';
    this.code = 'INIT_CANCELLED';
  }
}

export function yesAnswer(value) {
  return /^(s|y|si|sí|yes)$/i.test(String(value ?? '').trim());
}

export function isCancellation(error) {
  return error instanceof InitCancelledError
    || error?.code === 'INIT_CANCELLED'
    || error?.name === 'AbortError';
}

export function buildGeminiBlock(info) {
  const skillText = String(info.skillText || '').trim()
    || `No se encontró ${info.skillSource}; descarga la guía desde ${GEMINI_SKILL_URL}`;
  return [
    'Crea o guarda en Gemini una skill llamada "bridge-agentes" con el contenido completo de abajo.',
    'Create/save a Gemini skill named "bridge-agentes" with the full content below.',
    '',
    '--- INICIO SKILL bridge-agentes (docs/gemini-skill/SKILL.md) ---',
    skillText,
    '--- FIN SKILL bridge-agentes ---',
    '',
    `Carpeta bridge/ en Google Drive (bridge folder in Google Drive): ${info.driveDir}`,
    `Filtro de Gmail / Gmail filter: ${GEMINI_FILTER}`,
    `Guía original / raw guide: ${GEMINI_SKILL_URL}`,
  ].join('\n');
}

export function buildClosingLines(info) {
  const lines = [
    `Listo: bridge/ en ${info.driveDir} y .env en ~/.bridge-agents/.env (${info.envFile})`,
  ];
  if (info.selectedAgents.length) {
    const names = info.selectedAgents.map((agent) => AGENTS[agent]?.label || agent).join(', ');
    lines.push(`MCP "bridge-agents" registrado en: ${names}`);
  } else {
    lines.push('MCP "bridge-agents": sin agentes seleccionados (puedes repetir init cuando quieras)');
  }
  lines.push('Sincroniza ~/Google-Drive/bridge en Google Drive para escritorio con la MISMA cuenta de Google que usas en Gemini.');
  lines.push('La skill bridge-agentes y la configuración de Gemini ya están copiadas en el portapapeles: abre Gemini y presiona Ctrl+V.');
  lines.push('Arranca la Aduana con: npx github:Narizaico-code/bridge-agents start');
  return lines;
}

export function writeClosing(output, info) {
  output.write(`\n${buildClosingLines(info).join('\n')}\n`);
}
