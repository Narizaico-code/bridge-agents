'use strict';

import { loadModels, resolveModelEffort } from '../../configs/models.js';
import { discoverSessions } from '../../helpers/discover-sessions.js';
import { httpError } from '../../helpers/safe-path.js';
import { createSessionRecord, mergeSessions } from './session.model.js';

const MODELS = loadModels();

function truthyFlag(value) {
  const text = String(value || '').trim().toLowerCase();
  return text === '1' || text === 'true' || text === 'yes';
}

export async function listSessions(deps, req, res) {
  const discovered = await discoverSessions(deps.config.bridge);
  const saved = await deps.sessions.update((data) => {
    if (!Array.isArray(data.sessions)) data.sessions = [];
    data.sessions = mergeSessions(data.sessions, discovered);
    return data;
  });

  const includeDisabled = String(req.query.includeDisabled || '') === 'true';
  const includeArchived = truthyFlag(req.query.includeArchived);
  const repo = typeof req.query.repo === 'string' ? req.query.repo.trim().toLowerCase() : '';
  const sessions = saved.sessions.filter((session) => {
    if (!includeArchived && session.archived === true) return false;
    if (!includeDisabled && session.enabled !== true) return false;
    if (repo && !String(session.repo || '').toLowerCase().includes(repo)) return false;
    return true;
  });

  res.json({ success: true, message: 'Sesiones', data: { sessions } });
}

export async function createSession(deps, req, res) {
  const record = createSessionRecord(req.record);
  const saved = await deps.sessions.update((data) => {
    if (!Array.isArray(data.sessions)) data.sessions = [];
    if (data.sessions.some((session) => session.id === record.id)) {
      throw httpError(409, 'La sesión ya existe');
    }
    data.sessions.push(record);
    return data;
  });
  const session = saved.sessions.find((item) => item.id === record.id);
  deps.hub.publish({ type: 'sessions.updated', data: session });
  res.status(201).json({ success: true, message: 'Sesión registrada', data: { session } });
}

// P3-08 · Archivar apaga la sesión; restaurar solo limpia la marca. El
// frontend decide si además la vuelve a habilitar al restaurar.
function applyArchive(session, archived) {
  session.archived = archived === true;
  if (session.archived) session.enabled = false;
  session.tagged = true;
  session.updatedAt = new Date().toISOString();
}

export async function patchSession(deps, req, res) {
  const id = req.params.id;
  const saved = await deps.sessions.update((data) => {
    const session = data.sessions.find((item) => item.id === id);
    if (!session) throw httpError(404, 'Sesión no encontrada');
    const changes = { ...req.changes };
    if ('effort' in changes || 'tool' in changes || 'model' in changes) {
      const tool = changes.tool !== undefined ? changes.tool : session.tool;
      const model = changes.model !== undefined ? changes.model : session.model;
      const requested = changes.effort !== undefined ? changes.effort : '';
      const resolved = resolveModelEffort(MODELS, tool, model, requested);
      if (resolved.error) throw httpError(400, resolved.error);
      changes.effort = resolved.effort;
    }
    Object.assign(session, changes, { tagged: true, updatedAt: new Date().toISOString() });
    if (changes.archived === true) session.enabled = false;
    return data;
  });
  const session = saved.sessions.find((item) => item.id === id);
  deps.hub.publish({ type: 'sessions.updated', data: session });
  res.json({ success: true, message: 'Sesión actualizada', data: { session } });
}

// Alternativa explícita a PATCH: POST /api/sessions/:id/archive { archived }.
export async function archiveSession(deps, req, res) {
  const id = req.params.id;
  if (typeof req.body?.archived !== 'boolean') {
    throw httpError(400, 'archived debe ser booleano');
  }
  const archived = req.body.archived;
  const saved = await deps.sessions.update((data) => {
    const session = data.sessions.find((item) => item.id === id);
    if (!session) throw httpError(404, 'Sesión no encontrada');
    applyArchive(session, archived);
    return data;
  });
  const session = saved.sessions.find((item) => item.id === id);
  deps.hub.publish({ type: 'sessions.updated', data: session });
  res.json({
    success: true,
    message: archived ? 'Sesión archivada' : 'Sesión restaurada',
    data: { session },
  });
}
