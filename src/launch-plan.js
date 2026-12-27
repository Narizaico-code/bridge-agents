'use strict';

import { mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const DEFAULT_SPAWN_DELAY = 1200;
export const BRIEF_DIR = path.join('docs', 'briefs');
const OPENCODE_TOOLS = new Set(['OpenCode', 'OpenCode Go']);
// Un prompt de una sola línea cabe seguro en el arranque; si es multilínea o
// muy largo se guarda en docs/briefs y el CLI recibe una instrucción corta.
export const INITIAL_PROMPT_FILE_LIMIT = 1200;
export const CLOUD_TERMINAL = 'Nube + Trigger Gmail';
export const CLOUD_COMMAND = '# Sesión nube Gemini Neon (Drive + Gmail, no abre WezTerm)';

export function buildPrompt(message) {
  const body = String(message.body || '');
  return message.note ? `${body}\n\nNota humana: ${message.note}` : body;
}

// OpenCode v2.4.4 movió `--model` a `opencode mini`; la raíz ya no lo acepta.
// El effort viaja como sufijo `#variant` del Model ID y se guarda como metadato.
export function openCodeModelId(model, effort) {
  const cleanModel = String(model || '').trim();
  const cleanEffort = String(effort || '').trim();
  if (!cleanModel) return '';
  return cleanEffort ? `${cleanModel}#${cleanEffort}` : cleanModel;
}

export function isOpenCodeTool(tool) {
  return OPENCODE_TOOLS.has(String(tool || '').trim());
}

export function isClaudeCodeTool(tool) {
  return String(tool || '').trim() === 'Claude Code';
}

export function isCursorTool(tool) {
  return String(tool || '').trim() === 'Cursor';
}

// Herramientas que reciben el prompt inicial dentro del propio comando de
// arranque: OpenCode usa `--prompt`, Claude Code y Cursor posicional, agy `-i`.
export function supportsLaunchPrompt(tool) {
  return isOpenCodeTool(tool) || isClaudeCodeTool(tool) || isCursorTool(tool)
    || String(tool || '').trim() === 'Antigravity CLI';
}

export function promptNeedsBrief(prompt) {
  const text = String(prompt ?? '').trim();
  // En Windows el prompt pasa por cmd.exe: comillas dobles y % pueden romper
  // o expandir el argumento, así que también se derivan al brief.
  return text.length > INITIAL_PROMPT_FILE_LIMIT || /[\r\n"%]/.test(text);
}

function briefFileName(sessionId) {
  const safe = String(sessionId || '')
    .replace(/[^A-Za-z0-9_.-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'brief';
  return `${safe}-${Date.now()}.md`;
}

// El prompt inicial viaja en el propio comando (`opencode mini --prompt` y el
// posicional de `claude`). Si es multilínea o enorme se escribe en docs/briefs
// para no romper la línea de comandos de Windows y se pasa una instrucción corta
// que apunta al archivo.
export async function prepareLaunchPrompt({ prompt, repo, sessionId, dryRun = false }) {
  const text = String(prompt ?? '').trim();
  if (!text) return null;
  if (!promptNeedsBrief(text)) return { text, mode: 'inline' };
  if (!dryRun) {
    try {
      const info = await stat(repo);
      if (info.isDirectory()) {
        const relative = path.join(BRIEF_DIR, briefFileName(sessionId));
        await mkdir(path.dirname(path.join(repo, relative)), { recursive: true });
        await writeFile(path.join(repo, relative), `${text}\n`, 'utf8');
        const briefPath = relative.split(path.sep).join('/');
        return {
          text: `Lee el brief completo en ${briefPath} y ejecútalo.`,
          mode: 'file',
          briefPath,
        };
      }
    } catch {
      // repo inexistente o sin permisos: cae a una sola línea
    }
  }
  return { text: singleLine(text), mode: dryRun ? 'inline' : 'inline-fallback' };
}

export function buildLaunchCommand(tool, model, effort, initialPrompt = '') {
  const cleanModel = String(model || '').trim();
  const name = String(tool || '');
  let program = 'opencode';
  if (name === 'Grok Build') program = 'grok';
  else if (name === 'Claude Code') program = 'claude';
  else if (name === 'Antigravity CLI') program = 'agy';
  else if (name === 'Cursor') program = 'cursor-agent';
  else if (name === 'Gemini Neon' || name === 'Gemini') program = 'gemini';

  const isOpenCode = program === 'opencode';
  const cleanEffort = String(effort || '').trim();
  const argv = [program];
  if (isOpenCode) argv.push('mini');
  const modelArg = isOpenCode ? openCodeModelId(cleanModel, effort) : cleanModel;
  if (modelArg) argv.push('--model', modelArg);
  // `claude --help` documenta --effort <low|medium|high|xhigh|max>.
  // `grok --help` documenta --reasoning-effort con alias --effort.
  // OpenCode ya viaja como sufijo `#effort` del Model ID.
  if (cleanEffort && (program === 'claude' || program === 'grok' || program === 'agy')) {
    argv.push('--effort', cleanEffort);
  }
  if (program === 'agy') argv.push('--dangerously-skip-permissions');
  // `cursor-agent --help`: --model <model> (sin alias -m), permisos con
  // --force/--yolo y prompt inicial posicional en la TUI (sin -p/--print).
  if (program === 'cursor-agent') argv.push('--force');
  const promptText = singleLine(initialPrompt);
  if (isOpenCode && promptText) argv.push('--prompt', promptText);
  // Claude Code arranca la TUI ya trabajando con el prompt posicional (sin -p,
  // que lo dejaría en modo no interactivo).
  else if (program === 'claude' && promptText) argv.push(promptText);
  else if (program === 'cursor-agent' && promptText) argv.push(promptText);
  else if (program === 'agy' && promptText) argv.push('-i', promptText);
  return argv;
}

// `wezterm cli spawn` imprime el pane_id en la salida estándar.
export function parsePaneId(output) {
  const matches = String(output || '').match(/\d+/g);
  return matches ? matches[matches.length - 1] : '';
}

export function paneIdOf(session) {
  if (!session) return '';
  if (session.paneId != null && String(session.paneId).trim()) return String(session.paneId).trim();
  const terminal = String(session.terminal || '');
  const match = terminal.match(/^(?:wezterm:)?pane:(\d+)$/i) || terminal.match(/^wezterm:(\d+)$/i);
  return match ? match[1] : '';
}

export function singleLine(value) {
  return String(value || '').replace(/[\r\n]+/g, ' ').trim();
}
