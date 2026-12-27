'use strict';

import { loadModels, resolveModelEffort } from '../configs/models.js';
import { ANIMALS, PHASES, ROLES, STATES, TOOLS } from '../src/sessions/session.model.js';
import { parseProject } from '../helpers/project.js';
import { ID_RE, MAX_EFFORT } from '../src/messages/message.model.js';
import { validateBody } from './validate-body.js';

const MODELS = loadModels();

function effortError(body) {
  if (body.effort != null && typeof body.effort !== 'string') {
    return { field: 'effort', message: 'effort debe ser texto' };
  }
  if (typeof body.effort === 'string' && body.effort.trim().length > MAX_EFFORT) {
    return { field: 'effort', message: 'effort es demasiado largo' };
  }
  return null;
}

function requiredText(body, field, max) {
  const value = body[field];
  if (typeof value !== 'string' || !value.trim()) return { field, message: `${field} es obligatorio` };
  if (value.trim().length > max) return { field, message: `${field} es demasiado largo` };
  return null;
}

function oneOf(body, field, values, required) {
  if (body[field] == null || body[field] === '') {
    return required ? { field, message: `${field} es obligatorio` } : null;
  }
  if (!values.includes(body[field])) {
    return { field, message: `${field} debe ser uno de: ${values.join(', ')}` };
  }
  return null;
}

export const validateCreateSession = validateBody((body, req) => {
  const errors = [
    requiredText(body, 'id', 121),
    oneOf(body, 'tool', TOOLS, true),
    requiredText(body, 'model', 120),
    oneOf(body, 'role', ROLES, true),
    oneOf(body, 'phase', PHASES, true),
    requiredText(body, 'repo', 500),
    requiredText(body, 'terminal', 120),
    oneOf(body, 'animal', ANIMALS, true),
    oneOf(body, 'state', STATES, true),
    requiredText(body, 'activity', 240),
    effortError(body),
  ].filter(Boolean);

  const resolved = resolveModelEffort(MODELS, body.tool, body.model, body.effort);
  if (resolved.error) errors.push({ field: 'effort', message: resolved.error });

  if (body.project != null && parseProject(body.project) === null) {
    errors.push({ field: 'project', message: 'project inválido' });
  }

  if (typeof body.id === 'string' && body.id.trim() && !ID_RE.test(body.id.trim())) {
    errors.push({ field: 'id', message: 'id inválido' });
  }

  if (!errors.length) {
    req.record = {
      id: body.id.trim(),
      project: body.project ? body.project.trim() : '',
      tool: body.tool,
      model: body.model.trim(),
      role: body.role,
      phase: body.phase,
      repo: body.repo.trim(),
      terminal: body.terminal.trim(),
      animal: body.animal,
      effort: resolved.effort,
      state: body.state,
      activity: body.activity.trim(),
      source: 'manual',
      tagged: true,
    };
  }
  return errors;
});

const PATCH = {
  tool: (value) => TOOLS.includes(value),
  enabled: (value) => typeof value === 'boolean',
  archived: (value) => typeof value === 'boolean',
  project: (value) => parseProject(value) !== null,
  role: (value) => ROLES.includes(value),
  phase: (value) => PHASES.includes(value),
  animal: (value) => ANIMALS.includes(value),
  state: (value) => STATES.includes(value),
  model: (value) => typeof value === 'string' && value.trim() && value.trim().length <= 120,
  effort: (value) => typeof value === 'string' && value.trim().length <= MAX_EFFORT,
  repo: (value) => typeof value === 'string' && value.trim() && value.trim().length <= 500,
  terminal: (value) => typeof value === 'string' && value.trim() && value.trim().length <= 120,
  activity: (value) => typeof value === 'string' && value.trim() && value.trim().length <= 240,
};

export const validatePatchSession = validateBody((body, req) => {
  const errors = [];
  const changes = {};
  for (const [field, ok] of Object.entries(PATCH)) {
    if (body[field] == null) continue;
    if (!ok(body[field])) errors.push({ field, message: `${field} no es válido` });
    else changes[field] = typeof body[field] === 'string' ? body[field].trim() : body[field];
  }
  if (!Object.keys(changes).length && !errors.length) {
    errors.push({ field: 'body', message: 'Nada que actualizar' });
  }
  req.changes = changes;
  return errors;
});
