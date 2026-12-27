'use strict';

import { loadModels, resolveModelEffort, validateSpawnModel } from '../../configs/models.js';
import { parseProject } from '../../helpers/project.js';
import { parseBatchSpec } from '../batches.js';
import { parseCmdTimeoutMs } from '../cmd-run.js';
import { RELAY_KIND, relayPackageError } from '../neon-relay.js';

const MODELS = loadModels();

export const DIRS = ['in', 'out'];
export const STATUSES = ['pending', 'approved', 'returned', 'rejected'];
export const KINDS = ['message.send', 'session.spawn', 'cmd.run', RELAY_KIND, 'session.archive'];
export const SPAWN_FIELDS = ['id', 'tool', 'model', 'role', 'phase', 'repo', 'animal', 'effort', 'initialPrompt'];
export const MAX_INITIAL_PROMPT = 32000;
export const MAX_EFFORT = 32;
export const MAX_CMD_CWD = 500;
export const MAX_CMD_COMMAND = 32000;
export const MAX_BODY = 500_000;
export const MAX_TITLE = 250;
export const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,120}$/;

// El título nunca debe romper cabeceras ni el JSON de Drive: una línea, 250.
export function cleanTitle(value) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, MAX_TITLE);
}

// Los datos de una orden session.spawn pueden venir sueltos o dentro de raw.spawn.
export function pickSpawn(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const source = raw.spawn && typeof raw.spawn === 'object' && !Array.isArray(raw.spawn) ? raw.spawn : raw;
  const spawn = {};
  for (const field of SPAWN_FIELDS) {
    const value = source[field];
    if (typeof value !== 'string' || !value.trim()) continue;
    // initialPrompt no se recorta aquí: si excede el límite debe fallar
    // explícitamente (API 400 / failed) en lugar de perderse en silencio.
    const max = field === 'initialPrompt' ? Infinity : field === 'effort' ? MAX_EFFORT : 500;
    const clean = value.trim();
    spawn[field] = Number.isFinite(max) ? clean.slice(0, max) : clean;
  }
  spawn.ephemeral = source.ephemeral === true;
  return spawn;
}

// Datos de un paquete session.archive: { sessionIds?, idleExcept?, flags? }.
// Exige sessionIds no vacío o idleExcept (aunque sea []), todo en strings.
export function validateArchiveSpec(input, { required = false } = {}) {
  const errors = [];
  if (input == null) {
    if (required) errors.push({ field: 'archive', message: 'archive es obligatorio para session.archive' });
    return { archive: null, errors };
  }
  if (typeof input !== 'object' || Array.isArray(input)) {
    return { archive: null, errors: [{ field: 'archive', message: 'archive debe ser un objeto' }] };
  }
  const listError = (value, field) => {
    if (!Array.isArray(value)) return `${field} debe ser una lista de strings`;
    if (value.some((item) => typeof item !== 'string' || !item.trim())) {
      return `${field} debe contener solo strings no vacíos`;
    }
    return '';
  };
  let sessionIds;
  let idleExcept;
  if (input.sessionIds != null) {
    const problem = listError(input.sessionIds, 'archive.sessionIds');
    if (problem) errors.push({ field: 'archive.sessionIds', message: problem });
    else sessionIds = input.sessionIds.map((id) => id.trim());
  }
  if (input.idleExcept != null) {
    const problem = listError(input.idleExcept, 'archive.idleExcept');
    if (problem) errors.push({ field: 'archive.idleExcept', message: problem });
    else idleExcept = input.idleExcept.map((id) => id.trim());
  }
  for (const flag of ['allProjects', 'silent', 'includeBlocked']) {
    if (input[flag] != null && typeof input[flag] !== 'boolean') {
      errors.push({ field: `archive.${flag}`, message: `archive.${flag} debe ser booleano` });
    }
  }
  const validIds = Array.isArray(sessionIds) && sessionIds.length > 0;
  const validIdle = Array.isArray(idleExcept);
  if (!errors.length && !validIds && !validIdle) {
    errors.push({
      field: 'archive',
      message: 'session.archive requiere archive.sessionIds no vacío o archive.idleExcept',
    });
  }
  if (errors.length) return { archive: null, errors };
  return {
    archive: {
      ...(Array.isArray(sessionIds) ? { sessionIds } : {}),
      ...(Array.isArray(idleExcept) ? { idleExcept } : {}),
      allProjects: input.allProjects === true,
      silent: input.silent === true,
      includeBlocked: input.includeBlocked === true,
    },
    errors: [],
  };
}

// Datos de una orden cmd.run: { cwd, command } sueltos o dentro de raw.cmd.
export function pickCmd(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const source = raw.cmd && typeof raw.cmd === 'object' && !Array.isArray(raw.cmd) ? raw.cmd : raw;
  const cmd = {};
  if (typeof source.cwd === 'string' && source.cwd.trim()) {
    cmd.cwd = source.cwd.trim().slice(0, MAX_CMD_CWD);
  }
  if (typeof source.command === 'string' && source.command.trim()) {
    // Sin .slice(): el rechazo por tamaño es explícito y conserva lo recibido.
    cmd.command = source.command.trim();
  }
  if (source.timeoutMs != null && source.timeoutMs !== '') {
    cmd.timeoutMs = source.timeoutMs;
  }
  return cmd;
}

export function kindOf(raw, filename = '') {
  if (raw && typeof raw === 'object' && KINDS.includes(raw.kind)) return raw.kind;
  if (/^relay-/i.test(filename)) return RELAY_KIND;
  if (/^cmd-run-/i.test(filename)) return 'cmd.run';
  if (/^archive-/i.test(filename)) return 'session.archive';
  return /^cmd-session-/i.test(filename) ? 'session.spawn' : 'message.send';
}

export function clock(date = new Date()) {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function createMessageRecord(input) {
  const now = new Date();
  const batchSpec = parseBatchSpec(input);
  const kind = KINDS.includes(input.kind) ? input.kind : 'message.send';
  const spawn = kind === 'session.spawn' ? { ...(input.spawn || pickSpawn(input) || {}) } : null;
  if (spawn) {
    if (spawn.ephemeral != null && typeof spawn.ephemeral !== 'boolean') {
      const err = new Error('spawn.ephemeral debe ser booleano');
      err.status = 400;
      err.field = 'spawn.ephemeral';
      throw err;
    }
    spawn.ephemeral = spawn.ephemeral === true;
  }
  let archive = null;
  if (kind === 'session.archive') {
    const checked = validateArchiveSpec(input.archive, { required: true });
    if (checked.errors.length) {
      const err = new Error(checked.errors[0].message);
      err.status = 400;
      err.field = checked.errors[0].field;
      throw err;
    }
    archive = checked.archive;
  }
  const cmd = kind === 'cmd.run' ? input.cmd || pickCmd(input) : null;
  if (kind === 'cmd.run' && (!cmd.cwd || !cmd.command)) {
    const err = new Error('cmd.run requiere cwd y command');
    err.status = 400;
    err.field = 'cmd';
    throw err;
  }
  if (kind === 'cmd.run' && typeof cmd.command === 'string' && cmd.command.length > MAX_CMD_COMMAND) {
    const err = new Error(
      `cmd.command supera el límite (recibidos ${cmd.command.length}, máximo ${MAX_CMD_COMMAND})`,
    );
    err.status = 400;
    err.field = 'cmd.command';
    throw err;
  }
  if (typeof input.body === 'string' && input.body.length > MAX_BODY) {
    const err = new Error(
      `body supera el límite (recibidos ${input.body.length}, máximo ${MAX_BODY})`,
    );
    err.status = 400;
    err.field = 'body';
    throw err;
  }
  if (kind === 'cmd.run' && cmd.timeoutMs != null && cmd.timeoutMs !== '') {
    const timeout = parseCmdTimeoutMs(cmd.timeoutMs);
    if (!timeout.ok) {
      const err = new Error(timeout.error);
      err.status = 400;
      err.field = 'cmd.timeoutMs';
      throw err;
    }
    cmd.timeoutMs = timeout.value;
  }
  const project = parseProject(input.project);
  if (project === null) {
    const err = new Error('project inválido: usa solo letras, números y guiones');
    err.status = 400;
    err.field = 'project';
    throw err;
  }
  const targetProject = kind === RELAY_KIND && typeof input.targetProject === 'string'
    ? input.targetProject.trim()
    : '';
  if (kind === RELAY_KIND) {
    if (!project) {
      const err = new Error('neon.relay requiere project de origen');
      err.status = 400;
      err.field = 'project';
      throw err;
    }
    const problem = relayPackageError(project, targetProject);
    if (problem) {
      const err = new Error(problem);
      err.status = 400;
      err.field = 'targetProject';
      throw err;
    }
  }
  if (kind === 'session.spawn') {
    const invalid = validateSpawnModel(MODELS, spawn.tool, spawn.model);
    if (invalid) {
      const err = new Error(invalid.message);
      err.status = 400;
      err.field = invalid.field;
      throw err;
    }
    const resolved = resolveModelEffort(MODELS, spawn.tool, spawn.model, spawn.effort);
    if (resolved.error) {
      const err = new Error(resolved.error);
      err.status = 400;
      err.field = 'spawn.effort';
      throw err;
    }
    spawn.effort = resolved.effort;
  }
  return {
    id: input.id,
    kind,
    project,
    phase: input.phase || 'P0',
    dir: input.dir,
    status: 'pending',
    time: clock(now),
    from: input.from,
    to: input.to || (kind === 'session.archive' ? 'ADUANA' : ''),
    title: cleanTitle(input.title),
    body: input.body || '',
    writeToRepoFirst: input.writeToRepoFirst === true,
    note: input.note || '',
    attachments: input.attachments || [],
    spawn,
    archive,
    cmd,
    ...(kind === RELAY_KIND ? { targetProject } : {}),
    ...(batchSpec.batchId ? { batchId: batchSpec.batchId } : {}),
    ...(batchSpec.batch ? { batch: batchSpec.batch } : {}),
    ...(input.batchInherited === true ? { batchInherited: true } : {}),
    ...(batchSpec.urgent ? { urgent: true } : {}),
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
}

export function messageFromOutbox(raw, filename, project = '') {
  const fallbackId = filename.replace(/\.json$/i, '');
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : fallbackId;
  if (!ID_RE.test(id)) {
    const err = new Error('id inválido');
    err.status = 400;
    throw err;
  }
  const resolvedProject = parseProject(project || raw.project);
  if (resolvedProject === null) {
    const err = new Error('project inválido');
    err.status = 400;
    err.field = 'project';
    throw err;
  }
  const spawnSource = raw.spawn && typeof raw.spawn === 'object' && !Array.isArray(raw.spawn) ? raw.spawn : raw;
  if (
    typeof spawnSource.initialPrompt === 'string'
    && spawnSource.initialPrompt.length > MAX_INITIAL_PROMPT
  ) {
    const err = new Error(
      `spawn.initialPrompt supera el límite (recibidos ${spawnSource.initialPrompt.length}, máximo ${MAX_INITIAL_PROMPT})`,
    );
    err.status = 400;
    err.field = 'spawn.initialPrompt';
    throw err;
  }
  if (spawnSource.ephemeral != null && typeof spawnSource.ephemeral !== 'boolean') {
    const err = new Error('spawn.ephemeral debe ser booleano');
    err.status = 400;
    err.field = 'spawn.ephemeral';
    throw err;
  }
  const attachments = Array.isArray(raw.attachments)
    ? raw.attachments.flatMap((item) => {
        if (!item || typeof item.path !== 'string' || typeof item.content !== 'string') return [];
        return [{
          path: item.path.replaceAll('\\', '/'),
          content: item.content,
          included: item.included !== false,
        }];
      })
    : [];

  const kind = kindOf(raw, filename);
  return createMessageRecord({
    id,
    kind,
    project: resolvedProject,
    phase: typeof raw.phase === 'string' && raw.phase.trim() ? raw.phase.trim() : 'P0',
    dir: kind === RELAY_KIND ? 'out' : raw.dir === 'out' ? 'out' : 'in',
    from: typeof raw.from === 'string' && raw.from.trim() ? raw.from.trim() : 'NEON-ORQ',
    to: typeof raw.to === 'string' ? raw.to.trim() : '',
    title: typeof raw.title === 'string' ? raw.title : fallbackId,
    body: typeof raw.body === 'string' ? raw.body : '',
    writeToRepoFirst: raw.writeToRepoFirst === true,
    note: typeof raw.note === 'string' ? raw.note : '',
    targetProject: typeof raw.targetProject === 'string' ? raw.targetProject : '',
    attachments,
    spawn: pickSpawn(raw),
    archive: raw.archive,
    cmd: pickCmd(raw),
    batch: raw.batch,
    batchId: raw.batchId,
    urgent: raw.urgent,
  });
}

export function safeFileName(id) {
  const clean = String(id).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim();
  if (!clean || clean === '.' || clean === '..') {
    const err = new Error('Id de mensaje inválido para el archivo de inbox');
    err.status = 400;
    throw err;
  }
  return clean;
}
