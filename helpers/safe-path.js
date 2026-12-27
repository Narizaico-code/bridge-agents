'use strict';

import { lstatSync, realpathSync } from 'node:fs';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

export function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function isInside(base, target, allowEqual = false) {
  const relative = path.relative(base, target);
  if (!relative) return allowEqual;
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function realOrSelf(value) {
  try {
    return realpathSync(value);
  } catch {
    return path.resolve(value);
  }
}

function entryExists(value) {
  try {
    lstatSync(value);
    return true;
  } catch {
    return false;
  }
}

// Resuelve la ruta léxica y después verifica el ancestro existente con
// realpathSync. En Windows una junction o un symlink pueden apuntar fuera del
// repo aunque la ruta relativa parezca válida.
export function resolveInside(root, rel) {
  if (typeof rel !== 'string' || !rel.trim() || path.isAbsolute(rel)) {
    throw httpError(400, 'La ruta del adjunto tiene que ser relativa');
  }
  const base = path.resolve(root);
  const target = path.resolve(base, rel);
  if (!isInside(base, target)) {
    throw httpError(400, 'La ruta del adjunto sale del repositorio');
  }

  const realBase = realOrSelf(base);
  let probe = target;
  while (!entryExists(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }

  let realProbe;
  try {
    realProbe = realpathSync(probe);
  } catch {
    throw httpError(400, 'No se pudo verificar la ruta real del adjunto');
  }
  if (!isInside(realBase, realProbe, true)) {
    throw httpError(400, 'La ruta del adjunto escapa del repositorio por un enlace');
  }

  // Si el destino ya existe (aunque sea un symlink roto), su propio realpath
  // también tiene que quedar dentro.
  if (entryExists(target)) {
    let realTarget;
    try {
      realTarget = realpathSync(target);
    } catch {
      throw httpError(400, 'La ruta del adjunto contiene un enlace roto');
    }
    if (!isInside(realBase, realTarget)) {
      throw httpError(400, 'La ruta del adjunto escapa del repositorio por un enlace');
    }
  }

  return target;
}

// Comprobación no lanzante para decidir si un cwd puede auto-aprobarse.
// Usa la ruta real del ancestro existente para que una junction/symlink no
// saque la ejecución de la raíz permitida.
export function isPathInside(base, target, allowEqual = true) {
  if (typeof base !== 'string' || !base.trim() || typeof target !== 'string' || !target.trim()) {
    return false;
  }
  const absBase = path.resolve(base);
  const absTarget = path.resolve(target);
  if (!isInside(absBase, absTarget, allowEqual)) return false;
  const realBase = realOrSelf(absBase);
  let probe = absTarget;
  while (!entryExists(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  try {
    if (!isInside(realBase, realpathSync(probe), true)) return false;
    return !entryExists(absTarget) || isInside(realBase, realpathSync(absTarget), true);
  } catch {
    return false;
  }
}

export async function isDirectory(dir) {
  try {
    const info = await stat(dir);
    return info.isDirectory();
  } catch {
    return false;
  }
}

export async function writeIncludedAttachments(repo, attachments) {
  const written = [];
  for (const attachment of attachments) {
    if (attachment.included === false) continue;
    const target = resolveInside(repo, attachment.path);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, attachment.content, 'utf8');
    written.push(target);
  }
  return written;
}
