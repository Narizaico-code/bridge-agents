'use strict';

import { isCloudSession, parseProject, projectFromRepo } from '../../helpers/project.js';

export const TOOLS = ['Claude Code', 'OpenCode', 'OpenCode Go', 'Grok Build', 'Antigravity CLI', 'Cursor', 'Gemini Neon', 'Gemini'];
export const ROLES = ['ORQUESTADOR', 'JEFE', 'EXTRA', 'EJECUTOR', 'JUEZ'];
export const PHASES = ['P0', 'P1', 'P2'];
export const STATES = ['idle', 'waiting', 'working', 'orchestrating', 'blocked_startup'];
export const ANIMALS = ['cat', 'fox', 'frog', 'owl', 'dog', 'bot'];

const TAG_FIELDS = ['project', 'tool', 'model', 'role', 'phase', 'repo', 'terminal', 'animal', 'state', 'activity', 'paneId'];

export function pickAnimal(id) {
  let n = 0;
  for (const char of String(id)) n = (n + char.charCodeAt(0)) % ANIMALS.length;
  return ANIMALS[n];
}

// Las sesiones auto-descubiertas nacen apagadas para no saturar el tablero.
// Solo las manuales, las etiquetadas por el humano y las lanzadas por session.spawn quedan activas.
export function isEnabledByDefault(session) {
  if (typeof session.enabled === 'boolean') return session.enabled;
  return session.source === 'manual' || session.tagged === true;
}

export function createSessionRecord(input) {
  const now = new Date().toISOString();
  const source = input.source || 'manual';
  return {
    id: input.id,
    project: isCloudSession(input) ? '' : parseProject(input.project) || projectFromRepo(input.repo),
    tool: input.tool,
    model: input.model || '',
    role: input.role || 'EJECUTOR',
    phase: input.phase || 'P0',
    repo: input.repo || '',
    terminal: input.terminal || '',
    paneId: input.paneId || '',
    animal: input.animal || pickAnimal(input.id),
    effort: input.effort || '',
    ...(input.batchId ? { batchId: input.batchId } : {}),
    state: input.state || 'idle',
    activity: input.activity || '',
    archived: input.archived === true,
    ephemeral: input.ephemeral === true,
    source,
    enabled: typeof input.enabled === 'boolean' ? input.enabled : source === 'manual',
    tagged: Boolean(input.tagged),
    seenAt: input.seenAt || now,
    updatedAt: input.updatedAt || now,
  };
}

export function normalizeStoredSession(session) {
  const copy = { ...session };
  copy.enabled = isEnabledByDefault(copy);
  copy.archived = copy.archived === true;
  copy.ephemeral = copy.ephemeral === true;
  return copy;
}

export function mergeSessions(stored, discovered) {
  const map = new Map((stored || []).map((session) => [session.id, normalizeStoredSession(session)]));
  for (const found of discovered) {
    const prev = map.get(found.id);
    if (!prev) {
      map.set(found.id, { ...found, enabled: found.enabled === true });
      continue;
    }
    prev.seenAt = found.seenAt || prev.seenAt;
    if (prev.tagged) continue;
    for (const key of TAG_FIELDS) {
      if (found[key]) prev[key] = found[key];
    }
  }
  return [...map.values()].sort((a, b) => String(b.seenAt || '').localeCompare(String(a.seenAt || '')));
}
