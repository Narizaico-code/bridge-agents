'use strict';

import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { open, readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { createSessionRecord } from '../src/sessions/session.model.js';

const MODEL_RE = /"modelId":"([^"]+)"/;
const CWD_RE = /"cwd":"((?:\\.|[^"\\])*)"/;
const ENTRY_RE = /"entrypoint":"([^"]+)"/;

async function exists(file) {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

function unescapeJson(raw) {
  try {
    return JSON.parse(`"${raw}"`);
  } catch {
    return raw;
  }
}

// ponytail: lee a trozos hasta ver cwd y modelId, tope 4MB. No parsea el jsonl entero.
async function readClaudeHead(file) {
  const fh = await open(file, 'r');
  const chunk = Buffer.alloc(64 * 1024);
  let pending = '';
  let offset = 0;
  let model = '';
  let repo = '';
  let entrypoint = '';
  try {
    while (offset < 4 * 1024 * 1024 && (!model || !repo)) {
      const { bytesRead } = await fh.read(chunk, 0, chunk.length, offset);
      if (!bytesRead) break;
      offset += bytesRead;
      const text = pending + chunk.subarray(0, bytesRead).toString('utf8');
      if (!model) model = text.match(MODEL_RE)?.[1] || '';
      if (!repo) {
        const cwd = text.match(CWD_RE)?.[1];
        if (cwd) repo = unescapeJson(cwd);
      }
      if (!entrypoint) entrypoint = text.match(ENTRY_RE)?.[1] || '';
      pending = text.slice(-1024);
    }
  } finally {
    await fh.close();
  }
  return { model, repo, entrypoint };
}

async function discoverClaude(root, limit) {
  if (!root || !(await exists(root))) return [];
  const projects = await readdir(root, { withFileTypes: true });
  const files = [];
  for (const project of projects) {
    if (!project.isDirectory()) continue;
    const dir = path.join(root, project.name);
    let entries = [];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
      const full = path.join(dir, entry.name);
      const info = await stat(full);
      files.push({
        full,
        dir,
        id: entry.name.slice(0, -6),
        mtime: info.mtimeMs,
      });
    }
  }
  files.sort((a, b) => b.mtime - a.mtime);
  const sessions = [];
  for (const file of files.slice(0, limit)) {
    const head = await readClaudeHead(file.full);
    let activity = 'sesión Claude Code';
    const titleFile = path.join(file.dir, file.id, 'custom-title.json');
    try {
      const title = JSON.parse(await readFile(titleFile, 'utf8'));
      if (typeof title.customTitle === 'string' && title.customTitle.trim()) {
        activity = title.customTitle.trim().slice(0, 180);
      }
    } catch {
      // sin título custom
    }
    const recent = Date.now() - file.mtime < 2 * 60 * 60 * 1000;
    sessions.push(createSessionRecord({
      id: `claude:${file.id}`,
      tool: 'Claude Code',
      model: head.model,
      role: 'EJECUTOR',
      phase: 'P0',
      repo: head.repo,
      terminal: head.entrypoint ? `claude:${head.entrypoint}` : 'claude-code',
      state: recent ? 'waiting' : 'idle',
      activity,
      source: 'claude',
      seenAt: new Date(file.mtime).toISOString(),
    }));
  }
  return sessions;
}

function modelId(value) {
  if (!value) return '';
  if (typeof value === 'object') return value.id || '';
  try {
    const parsed = JSON.parse(value);
    return parsed.id || String(value);
  } catch {
    return String(value);
  }
}

function discoverOpenCode(dbPath, limit) {
  if (!dbPath || !existsSync(dbPath)) return [];
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    return [];
  }
  try {
    const rows = db.prepare(`
      SELECT id, directory, title, model, time_updated
      FROM session
      WHERE parent_id IS NULL
      ORDER BY time_updated DESC
      LIMIT ?
    `).all(limit);
    return rows.map((row) => createSessionRecord({
      id: `opencode:${row.id}`,
      tool: 'OpenCode',
      model: modelId(row.model),
      role: 'EJECUTOR',
      phase: 'P0',
      repo: row.directory || '',
      terminal: 'opencode',
      state: 'idle',
      activity: (row.title || 'sesión OpenCode').slice(0, 180),
      source: 'opencode',
      seenAt: new Date(Number(row.time_updated) || Date.now()).toISOString(),
    }));
  } catch (err) {
    console.error(`OpenCode | ${err.message}`);
    return [];
  } finally {
    db.close();
  }
}

async function discoverGrok(root, limit) {
  if (!root || !(await exists(root))) return [];
  const projects = await readdir(root, { withFileTypes: true });
  const found = [];
  for (const project of projects) {
    if (!project.isDirectory()) continue;
    const transcripts = path.join(root, project.name, 'agent-transcripts');
    let entries = [];
    try {
      entries = await readdir(transcripts, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const nested = entry.isDirectory()
        ? path.join(transcripts, entry.name, `${entry.name}.jsonl`)
        : entry.name.endsWith('.jsonl')
          ? path.join(transcripts, entry.name)
          : '';
      if (!nested) continue;
      try {
        const info = await stat(nested);
        if (!info.isFile()) continue;
        const id = entry.isDirectory() ? entry.name : entry.name.slice(0, -6);
        found.push({ id, project: project.name, mtime: info.mtimeMs });
      } catch {
        // transcript a medias
      }
    }
  }
  found.sort((a, b) => b.mtime - a.mtime);
  return found.slice(0, limit).map((item) => createSessionRecord({
    id: `grok:${item.id}`,
    tool: 'Grok Build',
    model: '',
    role: 'EJECUTOR',
    phase: 'P0',
    repo: '',
    terminal: item.project,
    state: Date.now() - item.mtime < 2 * 60 * 60 * 1000 ? 'waiting' : 'idle',
    activity: 'sesión Grok Build',
    source: 'grok',
    seenAt: new Date(item.mtime).toISOString(),
  }));
}

async function discoverGemini(root, limit) {
  if (!root || !(await exists(root))) return [];
  const entries = await readdir(root, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.db')) continue;
    const info = await stat(path.join(root, entry.name));
    files.push({ id: entry.name.slice(0, -3), mtime: info.mtimeMs });
  }
  files.sort((a, b) => b.mtime - a.mtime);
  return files.slice(0, limit).map((file) => createSessionRecord({
    id: `gemini:${file.id}`,
    tool: 'Gemini',
    model: '',
    role: 'EJECUTOR',
    phase: 'P0',
    repo: '',
    terminal: 'antigravity',
    state: 'idle',
    activity: 'conversación Gemini local',
    source: 'gemini',
    seenAt: new Date(file.mtime).toISOString(),
  }));
}

async function safe(label, fn) {
  try {
    return await fn();
  } catch (err) {
    console.error(`${label} | ${err.message}`);
    return [];
  }
}

export async function discoverSessions(bridge) {
  const limit = bridge.recentLimit || 8;
  const batches = await Promise.all([
    safe('Claude', () => discoverClaude(bridge.claudeProjectsDir, limit)),
    safe('OpenCode', () => discoverOpenCode(bridge.opencodeDb, limit)),
    safe('Grok', () => discoverGrok(bridge.grokProjectsDir, limit)),
    safe('Gemini', () => discoverGemini(bridge.geminiConversationsDir, limit)),
  ]);
  return batches.flat();
}
