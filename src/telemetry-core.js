'use strict';

import { open, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

// P1-01/P1-04: helpers de solo lectura sobre los .jsonl de Claude.
export const TELEMETRY_STATES = [
  'idle',
  'typing',
  'reading',
  'running_cmd',
  'waiting_aduana',
  'orchestrating',
];

export const DEFAULTS = {
  pollMs: 1500,
  idleMs: 90000,
  recentMs: 30 * 60 * 1000,
  indexMs: 30000,
  approvalMs: 60000,
  tailBytes: 256 * 1024,
  maxReadBytes: 2 * 1024 * 1024,
};

const MAX_CARRY = 1024 * 1024;
const MAX_TEXT = 180;

const WRITE_RE = /(write|edit|multiedit|notebookedit|notebook_edit|create_file|apply_patch|replace|patch|insert|append|save)/i;
const READ_RE = /(read_file|readfile|read|glob|grep|search|list_dir|listdir|view|fetch|websearch|webfetch|docs|find|look)/i;
const CMD_RE = /(bash|shell|powershell|exec|exec_command|run_command|run_tests?|terminal|command|kill)/i;
const AGENT_RE = /(^|__)(task|agent|subagent)($|[_.])/i;
const NEON_RE = /gemini\s*neon/i;

export function isAgentTool(name) {
  return AGENT_RE.test(String(name || ''));
}

export function classifyTool(name) {
  const tool = String(name || '');
  if (!tool) return '';
  if (CMD_RE.test(tool)) return 'running_cmd';
  if (isAgentTool(tool)) return 'typing';
  if (WRITE_RE.test(tool)) return 'typing';
  if (READ_RE.test(tool)) return 'reading';
  // Herramientas MCP desconocidas: el agente está trabajando, no idle.
  return 'typing';
}

export function clip(value, max = MAX_TEXT) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function timestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function inputTarget(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return '';
  const keys = [
    'file_path',
    'path',
    'notebook_path',
    'command',
    'pattern',
    'query',
    'url',
    'description',
    'subagent_type',
    'title',
    'id',
  ];
  for (const key of keys) {
    const value = input[key];
    if (typeof value === 'string' && value.trim()) return clip(value);
  }
  if (typeof input.prompt === 'string' && input.prompt.trim()) {
    return clip(input.prompt.split(/\r?\n/)[0]);
  }
  return '';
}

export function describeActivity(state, tool, input) {
  const name = String(tool || '');
  const target = inputTarget(input);
  if (isAgentTool(name)) {
    return target ? `Delegando a subagente: ${target}` : 'Delegando a subagente';
  }
  if (state === 'typing') {
    const writing = /(write|create|save|append|insert|patch|replace)/i.test(name);
    if (writing) return target ? `Escribiendo ${target}` : `Escribiendo con ${name}`;
    if (target) return `Editando ${target}`;
    return `Trabajando con ${name}`;
  }
  if (state === 'reading') {
    const searching = /(grep|glob|search|find|look)/i.test(name);
    return target ? `${searching ? 'Buscando' : 'Leyendo'} ${target}` : `Leyendo con ${name}`;
  }
  if (state === 'running_cmd') {
    return target ? `Ejecutando ${target}` : 'Ejecutando comando';
  }
  return '';
}

export function makeFileState(file) {
  return {
    path: file,
    offset: 0,
    carry: '',
    decoder: new StringDecoder('utf8'),
    needsInit: true,
    initial: false,
    lastTool: '',
    lastState: '',
    lastInput: null,
    lastActivityAt: 0,
    subagents: new Map(),
  };
}

function applyToolUse(state, block, at) {
  const name = typeof block.name === 'string' ? block.name : '';
  const kind = classifyTool(name);
  state.lastTool = name;
  if (kind) state.lastState = kind;
  state.lastInput = block.input || null;
  state.lastActivityAt = Math.max(state.lastActivityAt, at || Date.now());

  if (isAgentTool(name)) {
    const key = typeof block.id === 'string' && block.id.trim()
      ? block.id.trim()
      : `agent-${state.subagents.size}-${at}`;
    state.subagents.set(key, {
      key,
      tool: name,
      input: block.input || null,
      startedAt: at || Date.now(),
    });
  }
}

function applyLine(state, line) {
  let record;
  try {
    record = JSON.parse(line);
  } catch {
    return;
  }
  if (!record || typeof record !== 'object' || Array.isArray(record)) return;

  const at = timestampMs(record.timestamp);
  const content = Array.isArray(record.message?.content) ? record.message.content : [];
  const sidechain = record.isSidechain === true;

  if (record.type === 'assistant') {
    // Los tool_use de una cadena lateral son del subagente, no del jefe.
    if (!sidechain) {
      for (const block of content) {
        if (block && block.type === 'tool_use') applyToolUse(state, block, at);
      }
    }
  }

  for (const block of content) {
    if (block && block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
      state.subagents.delete(block.tool_use_id);
      state.lastActivityAt = Math.max(state.lastActivityAt, at || Date.now());
    }
  }
}

export async function readDelta(state, settings) {
  let info;
  try {
    info = await stat(state.path);
  } catch {
    return;
  }
  if (!info.isFile()) return;

  if (state.needsInit || info.size < state.offset) {
    state.offset = Math.max(0, info.size - settings.tailBytes);
    state.initial = state.offset > 0;
    state.carry = '';
    state.decoder = new StringDecoder('utf8');
    state.needsInit = false;
  }

  const available = info.size - state.offset;
  if (available <= 0) return;
  const size = Math.min(available, settings.maxReadBytes);

  let chunk;
  const fh = await open(state.path, 'r');
  try {
    const buffer = Buffer.alloc(size);
    const { bytesRead } = await fh.read(buffer, 0, size, state.offset);
    if (!bytesRead) return;
    chunk = state.decoder.write(buffer.subarray(0, bytesRead));
    state.offset += bytesRead;
  } finally {
    await fh.close();
  }

  let text = state.carry + chunk;
  if (state.initial) {
    const newline = text.indexOf('\n');
    text = newline >= 0 ? text.slice(newline + 1) : '';
    state.initial = false;
  }

  const lines = text.split('\n');
  state.carry = lines.pop() || '';
  if (state.carry.length > MAX_CARRY) state.carry = '';
  for (const line of lines) {
    if (line.trim()) applyLine(state, line);
  }
}

export function pendingCounts(messages) {
  const counts = new Map();
  for (const message of messages) {
    if (!message || message.status !== 'pending') continue;
    const ids = new Set([message.from, message.to].filter((value) => typeof value === 'string' && value));
    for (const id of ids) counts.set(id, (counts.get(id) || 0) + 1);
  }
  return counts;
}

export function recentApprovals(messages) {
  const hits = new Map();
  for (const message of messages) {
    if (!message || message.status !== 'approved') continue;
    const at = timestampMs(message.updatedAt) || timestampMs(message.createdAt);
    if (!at) continue;
    for (const id of new Set([message.from, message.to].filter((value) => typeof value === 'string' && value))) {
      const prev = hits.get(id);
      if (!prev || at > prev.at) {
        hits.set(id, { at, title: clip(message.title || message.id || 'mensaje aprobado') });
      }
    }
  }
  return hits;
}

export function sticky(session) {
  const seen = Math.max(timestampMs(session.seenAt), timestampMs(session.updatedAt));
  return seen;
}

export function subagentText(sub) {
  const input = sub.input || {};
  const description = [
    input.description,
    input.subagent_type,
    typeof input.prompt === 'string' ? input.prompt.split(/\r?\n/)[0] : '',
  ].find((value) => typeof value === 'string' && value.trim());
  return description ? `Subagente: ${clip(description)}` : 'Subagente activo';
}

export function isClaudeSession(session) {
  return String(session.id || '').startsWith('claude:');
}

export function isNeon(session) {
  return NEON_RE.test(String(session.tool || '')) || NEON_RE.test(String(session.id || ''));
}
