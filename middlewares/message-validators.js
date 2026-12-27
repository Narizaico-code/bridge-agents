'use strict';

import path from 'node:path';
import { loadModels, resolveModelEffort, validateSpawnModel } from '../configs/models.js';
import { parseProject } from '../helpers/project.js';
import { parseBatchSpec } from '../src/batches.js';
import { parseCmdTimeoutMs } from '../src/cmd-run.js';
import { RELAY_KIND, relayTargetError } from '../src/neon-relay.js';
import { ANIMALS, PHASES, ROLES } from '../src/sessions/session.model.js';
import {
  DIRS,
  ID_RE,
  KINDS,
  MAX_BODY,
  MAX_CMD_COMMAND,
  MAX_CMD_CWD,
  MAX_EFFORT,
  MAX_INITIAL_PROMPT,
  cleanTitle,
  pickCmd,
  pickSpawn,
  validateArchiveSpec,
} from '../src/messages/message.model.js';
import { validateBody } from './validate-body.js';

const MODELS = loadModels();
const SPAWN_LISTS = { role: ROLES, phase: PHASES, animal: ANIMALS };

function projectError(value) {
  if (value == null || value === '') return null;
  return parseProject(value) === null
    ? { field: 'project', message: 'project inválido: usa solo letras, números y guiones' }
    : null;
}

function readSpawn(body, errors, isSpawn = false) {
  if (body.spawn == null) {
    if (isSpawn) errors.push({ field: 'spawn', message: 'spawn es obligatorio para session.spawn' });
    return undefined;
  }
  if (typeof body.spawn !== 'object' || Array.isArray(body.spawn)) {
    errors.push({ field: 'spawn', message: 'spawn debe ser un objeto' });
    return undefined;
  }
  const source = body.spawn.spawn && typeof body.spawn.spawn === 'object' ? body.spawn.spawn : body.spawn;
  if (source.initialPrompt != null && typeof source.initialPrompt !== 'string') {
    errors.push({ field: 'spawn.initialPrompt', message: 'spawn.initialPrompt debe ser texto' });
  } else if (typeof source.initialPrompt === 'string' && source.initialPrompt.length > MAX_INITIAL_PROMPT) {
    errors.push({
      field: 'spawn.initialPrompt',
      message: `spawn.initialPrompt supera el límite (recibidos ${source.initialPrompt.length}, máximo ${MAX_INITIAL_PROMPT})`,
    });
  }
  if (source.effort != null && typeof source.effort !== 'string') {
    errors.push({ field: 'spawn.effort', message: 'spawn.effort debe ser texto' });
  } else if (typeof source.effort === 'string' && source.effort.length > MAX_EFFORT) {
    errors.push({ field: 'spawn.effort', message: 'spawn.effort es demasiado largo' });
  }
  if (source.ephemeral != null && typeof source.ephemeral !== 'boolean') {
    errors.push({ field: 'spawn.ephemeral', message: 'spawn.ephemeral debe ser booleano' });
  }
  const spawn = pickSpawn(body.spawn);
  for (const [field, values] of Object.entries(SPAWN_LISTS)) {
    if (spawn[field] && !values.includes(spawn[field])) {
      errors.push({ field: `spawn.${field}`, message: `spawn.${field} debe ser uno de: ${values.join(', ')}` });
    }
  }
  if (spawn.model && spawn.model.length > 120) {
    errors.push({ field: 'spawn.model', message: 'spawn.model es demasiado largo' });
  }
  if (spawn.effort && spawn.effort.length > MAX_EFFORT) {
    errors.push({ field: 'spawn.effort', message: 'spawn.effort es demasiado largo' });
  }
  if (spawn.id && !ID_RE.test(spawn.id)) {
    errors.push({ field: 'spawn.id', message: 'spawn.id inválido' });
  }
  if (isSpawn || spawn.tool || spawn.model) {
    const invalid = validateSpawnModel(MODELS, spawn.tool, spawn.model);
    if (invalid) errors.push(invalid);
    else {
      const resolved = resolveModelEffort(MODELS, spawn.tool, spawn.model, spawn.effort);
      if (resolved.error) errors.push({ field: 'spawn.effort', message: resolved.error });
      else spawn.effort = resolved.effort;
    }
  }
  return spawn;
}

function readCmd(body, errors, isCmd = false) {
  // Se acepta { cmd: { cwd, command } } y, por comodidad, cwd/command sueltos.
  const raw = body.cmd == null && (body.cwd != null || body.command != null) ? body : body.cmd;
  if (raw == null) {
    if (isCmd) errors.push({ field: 'cmd', message: 'cmd es obligatorio para cmd.run' });
    return undefined;
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    errors.push({ field: 'cmd', message: 'cmd debe ser un objeto { cwd, command }' });
    return undefined;
  }
  const cmd = pickCmd(raw);
  if (!cmd.cwd) errors.push({ field: 'cmd.cwd', message: 'cmd.cwd es obligatorio' });
  if (!cmd.command) errors.push({ field: 'cmd.command', message: 'cmd.command es obligatorio' });
  if (typeof raw.cwd === 'string' && raw.cwd.length > MAX_CMD_CWD) {
    errors.push({ field: 'cmd.cwd', message: `cmd.cwd supera ${MAX_CMD_CWD} caracteres` });
  }
  if (typeof raw.command === 'string' && raw.command.length > MAX_CMD_COMMAND) {
    errors.push({
      field: 'cmd.command',
      message: `cmd.command supera el límite (recibidos ${raw.command.length}, máximo ${MAX_CMD_COMMAND})`,
    });
  }
  if (raw.timeoutMs != null && raw.timeoutMs !== '') {
    const timeout = parseCmdTimeoutMs(raw.timeoutMs);
    if (!timeout.ok) {
      errors.push({ field: 'cmd.timeoutMs', message: timeout.error });
    } else {
      cmd.timeoutMs = timeout.value;
    }
  }
  return cmd;
}

function badRelative(rel) {
  if (typeof rel !== 'string' || !rel.trim() || path.isAbsolute(rel) || rel.includes('\0')) return true;
  return rel.split(/[\\/]/).some((part) => part === '..');
}

function readAttachments(body, errors) {
  if (body.attachments == null) return undefined;
  if (!Array.isArray(body.attachments)) {
    errors.push({ field: 'attachments', message: 'attachments debe ser una lista' });
    return undefined;
  }
  const normalized = [];
  body.attachments.forEach((item, index) => {
    const field = `attachments[${index}]`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      errors.push({ field, message: 'adjunto inválido' });
      return;
    }
    if (typeof item.path !== 'string' || badRelative(item.path)) {
      errors.push({ field: `${field}.path`, message: 'path debe ser relativo y quedarse dentro del repo' });
    }
    if (typeof item.content !== 'string') {
      errors.push({ field: `${field}.content`, message: 'content debe ser texto' });
    }
    if (typeof item.path === 'string' && !badRelative(item.path) && typeof item.content === 'string') {
      normalized.push({
        path: item.path.replaceAll('\\', '/'),
        content: item.content,
        included: item.included !== false,
      });
    }
  });
  return normalized;
}

function idError(value, field, required) {
  if (value == null || value === '') return required ? { field, message: `${field} es obligatorio` } : null;
  if (typeof value !== 'string' || !ID_RE.test(value.trim())) return { field, message: `${field} inválido` };
  return null;
}

// `batch`, `batchId` y `urgent` son opcionales: sin ellos todo funciona igual.
function readArchive(body, errors, isArchive = false) {
  if (!isArchive && body.archive == null) return undefined;
  const checked = validateArchiveSpec(body.archive, { required: isArchive });
  for (const error of checked.errors) errors.push(error);
  return checked.archive || undefined;
}

function readBatch(body, errors) {
  try {
    return parseBatchSpec(body);
  } catch (error) {
    errors.push({ field: error.field || 'batch', message: error.message });
    return { batchId: '', batch: null, urgent: false };
  }
}

export const validateCreateMessage = validateBody((body, req) => {
  const errors = [];
  const id = idError(body.id, 'id', false);
  const from = idError(body.from, 'from', true);
  const isCmd = body.kind === 'cmd.run';
  const isRelay = body.kind === RELAY_KIND;
  const isArchive = body.kind === 'session.archive';
  // En cmd.run y session.archive el destino es la aduana; se acepta omitido.
  const to = idError(body.to, 'to', !isCmd && !isArchive);
  for (const error of [id, from, to]) if (error) errors.push(error);

  if (body.phase != null && !PHASES.includes(body.phase)) {
    errors.push({ field: 'phase', message: 'phase debe ser P0, P1 o P2' });
  }
  if (body.kind != null && !KINDS.includes(body.kind)) {
    errors.push({ field: 'kind', message: `kind debe ser ${KINDS.join(', ')}` });
  }
  const isSpawn = body.kind === 'session.spawn';
  const spawn = readSpawn(body, errors, isSpawn);
  const archive = readArchive(body, errors, isArchive);
  const cmd = readCmd(body, errors, isCmd);
  const badProject = projectError(body.project);
  if (badProject) errors.push(badProject);
  if (isRelay) {
    if (typeof body.project !== 'string' || !body.project.trim()) {
      errors.push({ field: 'project', message: 'project de origen es obligatorio para neon.relay' });
    }
    const targetError = relayTargetError(body.targetProject);
    if (targetError) {
      errors.push({ field: 'targetProject', message: targetError });
    } else if (typeof body.project === 'string'
      && body.project.trim().toLowerCase() === body.targetProject.trim().toLowerCase()) {
      errors.push({
        field: 'targetProject',
        message: 'targetProject no puede ser igual a project (auto-bucle)',
      });
    }
  }
  if (body.dir != null && !DIRS.includes(body.dir)) {
    errors.push({ field: 'dir', message: 'dir debe ser in o out' });
  }
  if (body.writeToRepoFirst != null && typeof body.writeToRepoFirst !== 'boolean') {
    errors.push({ field: 'writeToRepoFirst', message: 'writeToRepoFirst debe ser booleano' });
  }
  if (body.title != null && typeof body.title !== 'string') {
    errors.push({ field: 'title', message: 'title debe ser texto' });
  }
  if (body.note != null && typeof body.note !== 'string') {
    errors.push({ field: 'note', message: 'note debe ser texto' });
  }
  if (body.body != null && typeof body.body !== 'string') {
    errors.push({ field: 'body', message: 'body debe ser texto' });
  }
  const attachments = readAttachments(body, errors);
  const batchSpec = readBatch(body, errors);
  const hasBody = typeof body.body === 'string' && body.body.trim();
  const hasTitle = typeof body.title === 'string' && body.title.trim();
  const hasFiles = Array.isArray(attachments) && attachments.length > 0;
  if (!isSpawn && !isCmd && !isArchive && !hasBody && !hasTitle && !hasFiles) {
    errors.push({ field: 'body', message: 'body es obligatorio' });
  }
  if (typeof body.body === 'string' && body.body.length > MAX_BODY) {
    errors.push({
      field: 'body',
      message: `body supera el límite (recibidos ${body.body.length}, máximo ${MAX_BODY})`,
    });
  }

  if (!errors.length) {
    const fromId = body.from.trim();
    req.record = {
      id: typeof body.id === 'string' && body.id.trim() ? body.id.trim() : undefined,
      from: fromId,
      to: typeof body.to === 'string' && body.to.trim() ? body.to.trim() : (isCmd || isArchive ? 'ADUANA' : ''),
      kind: isRelay ? RELAY_KIND : isSpawn ? 'session.spawn' : isArchive ? 'session.archive' : isCmd ? 'cmd.run' : 'message.send',
      project: body.project ? body.project.trim() : '',
      targetProject: isRelay && typeof body.targetProject === 'string' ? body.targetProject.trim() : '',
      spawn: isSpawn ? spawn || {} : null,
      archive: isArchive ? archive || {} : null,
      cmd: isCmd ? cmd || {} : null,
      body: typeof body.body === 'string' ? body.body : '',
      title: typeof body.title === 'string' ? cleanTitle(body.title) : '',
      note: typeof body.note === 'string' ? body.note : '',
      phase: body.phase || 'P0',
      dir: body.dir || (fromId === 'NEON-ORQ' ? 'in' : 'out'),
      writeToRepoFirst: body.writeToRepoFirst === true,
      attachments: attachments || [],
      batchId: batchSpec.batchId,
      batch: batchSpec.batch,
      urgent: batchSpec.urgent,
    };
  }
  return errors;
});

export const validatePatchMessage = validateBody((body, req) => {
  const errors = [];
  const changes = {};
  if (body.from != null) {
    const error = idError(body.from, 'from', true);
    if (error) errors.push(error);
    else changes.from = body.from.trim();
  }
  if (body.to != null) {
    const error = idError(body.to, 'to', true);
    if (error) errors.push(error);
    else changes.to = body.to.trim();
  }
  if (body.phase != null) {
    if (!PHASES.includes(body.phase)) errors.push({ field: 'phase', message: 'phase debe ser P0, P1 o P2' });
    else changes.phase = body.phase;
  }
  if (body.project != null) {
    const badProject = projectError(body.project);
    if (badProject) errors.push(badProject);
    else changes.project = typeof body.project === 'string' ? body.project.trim() : '';
  }
  if (body.targetProject != null) {
    const targetError = relayTargetError(body.targetProject);
    if (targetError) errors.push({ field: 'targetProject', message: targetError });
    else changes.targetProject = body.targetProject.trim();
  }
  if (body.dir != null) {
    if (!DIRS.includes(body.dir)) errors.push({ field: 'dir', message: 'dir debe ser in o out' });
    else changes.dir = body.dir;
  }
  if (body.title != null) {
    if (typeof body.title !== 'string') errors.push({ field: 'title', message: 'title debe ser texto' });
    else changes.title = cleanTitle(body.title);
  }
  if (body.body != null) {
    if (typeof body.body !== 'string') {
      errors.push({ field: 'body', message: 'body debe ser texto' });
    } else if (body.body.length > MAX_BODY) {
      errors.push({
        field: 'body',
        message: `body supera el límite (recibidos ${body.body.length}, máximo ${MAX_BODY})`,
      });
    } else changes.body = body.body;
  }
  if (body.note != null) {
    if (typeof body.note !== 'string') errors.push({ field: 'note', message: 'note debe ser texto' });
    else changes.note = body.note;
  }
  if (body.writeToRepoFirst != null) {
    if (typeof body.writeToRepoFirst !== 'boolean') {
      errors.push({ field: 'writeToRepoFirst', message: 'writeToRepoFirst debe ser booleano' });
    } else changes.writeToRepoFirst = body.writeToRepoFirst;
  }
  if (body.attachments != null) {
    const attachments = readAttachments(body, errors);
    if (attachments) changes.attachments = attachments;
  }
  if (body.spawn != null) {
    const spawn = readSpawn(body, errors);
    if (spawn) changes.spawn = spawn;
  }
  if (body.cmd != null) {
    const cmd = readCmd(body, errors, true);
    if (cmd) changes.cmd = cmd;
  }
  if (!Object.keys(changes).length && !errors.length) {
    errors.push({ field: 'body', message: 'Nada que actualizar' });
  }
  req.changes = changes;
  return errors;
});
