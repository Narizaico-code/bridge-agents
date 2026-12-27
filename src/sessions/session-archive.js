'use strict';

import { parseProject, projectOfSession } from '../../helpers/project.js';

const DISCOVERED_PREFIXES = ['claude:', 'grok:', 'gemini:', 'opencode:'];
const DISCOVERED_SOURCES = new Set(['claude', 'grok', 'gemini', 'opencode', 'discovered']);

// P4-03 · Las sesiones auto-descubiertas nunca se archivan ni se inhabilitan
// desde el puente: solo se leen. Se detectan por prefijo, source o marca.
export function isDiscoveredSession(session, id = session?.id) {
  const sid = String(id || session?.id || '').toLowerCase();
  if (DISCOVERED_PREFIXES.some((prefix) => sid.startsWith(prefix))) return true;
  if (!session || typeof session !== 'object') return false;
  const source = String(session.source || '').toLowerCase();
  if (DISCOVERED_SOURCES.has(source)) return true;
  if (session.discovered === true) {
    const bridgeCreated = session.createdByBridge === true || source === 'spawn' || source === 'manual';
    if (!bridgeCreated) return true;
  }
  return false;
}

function markArchived(session, now) {
  session.archived = true;
  session.enabled = false;
  session.updatedAt = now;
}

// P4-03 · Archiva e inhabilita sesiones elegibles en el store (sin tocar
// WezTerm). sessionIds es explícito; idleExcept selecciona las idle del
// proyecto (o de todos si allProjects desde bridge-agentes).
export async function archiveSessions(store, archive, options = {}) {
  const result = { archivedIds: [], skippedIds: [], notFoundIds: [], archived: [] };
  if (!store?.update) return result;
  const project = parseProject(options.project) || '';
  const spec = archive && typeof archive === 'object' ? archive : {};
  const sessionIds = Array.isArray(spec.sessionIds) ? spec.sessionIds : [];
  const hasIdle = Array.isArray(spec.idleExcept);
  const idleExcept = new Set(hasIdle ? spec.idleExcept : []);
  const allProjects = spec.allProjects === true && project.toLowerCase() === 'bridge-agentes';
  const includeBlocked = spec.includeBlocked === true;
  const seenArchived = new Set();
  const seenSkipped = new Set();
  const seenMissing = new Set();
  const now = new Date().toISOString();

  await store.update((data) => {
    if (!Array.isArray(data.sessions)) data.sessions = [];
    const byId = new Map(data.sessions.map((session) => [session.id, session]));
    for (const rawId of sessionIds) {
      const id = typeof rawId === 'string' ? rawId.trim() : '';
      if (!id) continue;
      const session = byId.get(id) || null;
      if (isDiscoveredSession(session, id)) {
        if (!seenSkipped.has(id)) {
          seenSkipped.add(id);
          result.skippedIds.push(id);
        }
        continue;
      }
      if (!session) {
        if (!seenMissing.has(id)) {
          seenMissing.add(id);
          result.notFoundIds.push(id);
        }
        continue;
      }
      markArchived(session, now);
      if (!seenArchived.has(id)) {
        seenArchived.add(id);
        result.archivedIds.push(id);
        result.archived.push(session);
      }
    }
    if (hasIdle) {
      for (const session of data.sessions) {
        if (!session || typeof session.id !== 'string') continue;
        const id = session.id;
        if (idleExcept.has(id) || seenArchived.has(id)) continue;
        if (isDiscoveredSession(session)) continue;
        if (session.archived === true) continue;
        const state = session.state || 'idle';
        if (state !== 'idle' && !(includeBlocked && state === 'blocked_startup')) continue;
        if (!allProjects && projectOfSession(session) !== project) continue;
        markArchived(session, now);
        seenArchived.add(id);
        result.archivedIds.push(id);
        result.archived.push(session);
      }
    }
    return data;
  });
  return result;
}

// P4-03 · Un reporte normal (no urgent) hacia NEON-ORQ de una sesión efímera
// da la sesión por terminada: se archiva y se apaga, nunca se cierra el pane.
export async function autoArchiveEphemeralOnReport(deps, message) {
  if (!message || message.kind !== 'message.send') return null;
  if (message.to !== 'NEON-ORQ' || message.urgent === true) return null;
  const from = typeof message.from === 'string' ? message.from.trim() : '';
  if (!from || !deps?.sessions?.update) return null;
  let saved = null;
  await deps.sessions.update((data) => {
    const session = (data.sessions || []).find((entry) => entry.id === from);
    if (!session || session.ephemeral !== true) return data;
    if (isDiscoveredSession(session, from)) return data;
    if (session.archived === true && session.enabled === false) return data;
    session.archived = true;
    session.enabled = false;
    session.updatedAt = new Date().toISOString();
    saved = session;
    return data;
  });
  if (!saved) return null;
  deps.hub?.publish?.({ type: 'sessions.updated', data: saved });
  try {
    await deps.statusPublisher?.publish?.();
  } catch (error) {
    console.error(`Archivo | estado: ${error.message}`);
  }
  return saved;
}

// P3-08 · Desarchivado automático: si llega un message.send o un session.spawn
// para una sesión archivada, el tráfico real demuestra que sigue viva. O2
// (juez) · además se vuelve a habilitar para que reaparezca en la UI y en la
// Oficina Pixel sin intervención manual.
export async function unarchiveSessions(store, ids) {
  if (!store?.update) return null;
  const wanted = new Set((ids || []).filter(Boolean));
  if (!wanted.size) return null;
  let revived = null;
  await store.update((data) => {
    for (const session of data.sessions || []) {
      if (wanted.has(session.id) && session.archived === true) {
        session.archived = false;
        session.enabled = true;
        session.updatedAt = new Date().toISOString();
        revived = session;
      }
    }
    return data;
  });
  return revived;
}
