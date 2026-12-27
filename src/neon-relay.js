'use strict';

import { mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseProject, projectBase } from '../helpers/project.js';

// P3-09 · Paquete visible Neon <-> Neon entre proyectos. El archivo viaja por
// Drive (outbox de origen) y la entrega deja MSG-RELAY-<id>.json en el inbox
// del proyecto destino. Este módulo es hoja: no importa dispatcher ni cola.
export const RELAY_KIND = 'neon.relay';
export const RELAY_TARGET_RE = /^[a-z0-9-]+$/;
export const RELAY_PREFIX = 'MSG-RELAY-';
export const RELAY_SUBJECT_TAG = '[BRIDGE-NEON]';

export function relayIdOf(message) {
  return String(message?.id || '').replace(/^relay-/i, '');
}

// Slug estricto del brief: minúsculas, números y guiones; además tiene que ser
// un proyecto real del puente (ni carpetas reservadas ni rutas con traversal).
export function relayTargetError(targetProject) {
  const raw = typeof targetProject === 'string' ? targetProject.trim() : '';
  if (!raw) return 'neon.relay requiere targetProject';
  if (!RELAY_TARGET_RE.test(raw)) {
    return 'targetProject inválido: usa solo minúsculas, números y guiones';
  }
  if (parseProject(raw) === null) {
    return 'targetProject inválido: no puede ser una carpeta reservada del puente';
  }
  return '';
}

export function relayPackageError(project, targetProject) {
  const origin = typeof project === 'string' ? project.trim() : '';
  if (!origin) return 'neon.relay requiere project de origen';
  const target = relayTargetError(targetProject);
  if (target) return target;
  // Windows no distingue mayúsculas en las carpetas: comparamos en minúsculas
  // para que un slug con otra caja no abra un auto-bucle real.
  if (origin.toLowerCase() === String(targetProject).trim().toLowerCase()) {
    return 'neon.relay no puede apuntar al mismo proyecto de origen (auto-bucle)';
  }
  return '';
}

export function relayInboxDir(driveDir, targetProject) {
  if (!driveDir || relayTargetError(targetProject)) return '';
  return path.join(projectBase(driveDir, targetProject), 'inbox');
}

// Comprobación completa para la API y el watcher: slug válido, sin auto-bucle
// y con bridge/<targetProject>/inbox/ ya existente en disco.
export async function validateRelayOnDisk({ driveDir, project, targetProject }) {
  const problem = relayPackageError(project, targetProject);
  if (problem) return { ok: false, error: problem, inbox: '' };
  if (!driveDir) return { ok: false, error: 'neon.relay sin driveDir configurado', inbox: '' };
  const inbox = relayInboxDir(driveDir, targetProject);
  try {
    const info = await stat(inbox);
    if (!info.isDirectory()) {
      return { ok: false, error: `inbox inexistente: bridge/${targetProject}/inbox`, inbox: '' };
    }
  } catch {
    return { ok: false, error: `inbox inexistente: bridge/${targetProject}/inbox`, inbox: '' };
  }
  return { ok: true, error: '', inbox };
}

export function relayMessageId(message) {
  return `${RELAY_PREFIX}${relayIdOf(message)}`;
}

export function relaySubject(message) {
  const target = String(message?.targetProject || '').trim();
  return `${RELAY_SUBJECT_TAG} ${target}/${relayMessageId(message)}`;
}

// Los ids admiten ':' (válido en ID_RE) pero Windows no lo admite en nombres
// de archivo. El id del paquete se conserva; solo se sanea el nombre físico.
function safeRelayFile(name) {
  const clean = String(name).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim();
  return clean || 'MSG-RELAY-SIN-ID';
}

// Formato estándar de inbox/ para que la sesión Neon destino lo lea desde
// Drive exactamente igual que cualquier otro paquete aprobado.
export function relayInboxPack(message) {
  const attachments = (Array.isArray(message?.attachments) ? message.attachments : [])
    .filter((item) => item && typeof item.path === 'string' && item.included !== false)
    .map(({ path: filePath, content }) => ({ path: filePath, content }));
  return {
    id: relayMessageId(message),
    originalId: String(message?.id || ''),
    kind: RELAY_KIND,
    project: String(message?.targetProject || '').trim(),
    fromProject: String(message?.project || '').trim(),
    dir: 'in',
    from: message?.from || '',
    to: message?.to || '',
    phase: message?.phase || 'P0',
    title: message?.title || '',
    body: message?.body || '',
    note: message?.note || '',
    urgent: message?.urgent === true,
    attachments,
    approvedAt: new Date().toISOString(),
  };
}

// Entrega al aprobar: escribe el paquete en el inbox destino y dispara el
// ping de Gmail con el asunto exacto [BRIDGE-NEON] <target>/MSG-RELAY-<id>.
// El ping hereda triggerActive/dryRun de sendPing (gmail-dispatch).
export async function deliverRelay({ driveDir, message, sendPing }) {
  const targetProject = String(message?.targetProject || '').trim();
  const subject = relaySubject(message);
  const base = {
    channel: 'neon-relay',
    backend: 'neon-relay',
    delivered: false,
    target: targetProject,
    subject,
    error: '',
  };
  const check = await validateRelayOnDisk({
    driveDir,
    project: message?.project,
    targetProject,
  });
  if (!check.ok) return { ...base, error: check.error, reason: check.error };

  const pack = relayInboxPack(message);
  const file = path.join(check.inbox, `${safeRelayFile(pack.id)}.json`);
  try {
    await mkdir(check.inbox, { recursive: true });
    await writeFile(file, JSON.stringify(pack, null, 2), 'utf8');
  } catch (error) {
    return {
      ...base,
      error: error.message,
      reason: `No se pudo escribir en el inbox destino: ${error.message}`,
    };
  }

  let ping = null;
  if (typeof sendPing === 'function') {
    try {
      ping = await sendPing({
        subject,
        text: `${pack.fromProject} → ${pack.project} · ${pack.title || pack.body || pack.id}`,
      });
    } catch (error) {
      ping = { delivered: false, error: error.message };
    }
  }

  return {
    ...base,
    delivered: true,
    inboxFile: file,
    relayId: pack.id,
    reason: `Paquete neon.relay entregado en ${pack.project}/inbox/${pack.id}.json`,
    ping,
    error: ping?.error || '',
  };
}
