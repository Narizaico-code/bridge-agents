'use strict';

import { mkdir } from 'node:fs/promises';
import path from 'node:path';

// Carpetas reservadas de la aduana: nunca se tratan como proyectos.
export const RESERVED_DIRS = ['outbox', 'inbox', 'ingested', 'failed'];
const RESERVED = new Set(RESERVED_DIRS);
export const PROJECT_MAX = 64;
export const PROJECT_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;

export function isReservedDir(name) {
  return RESERVED.has(String(name || '').toLowerCase());
}

// Devuelve el slug válido o null. No sanea: un project inválido se rechaza.
export function parseProject(value) {
  if (value == null || value === '') return '';
  if (typeof value !== 'string') return null;
  const slug = value.trim();
  if (!PROJECT_RE.test(slug) || isReservedDir(slug)) return null;
  return slug;
}

// Deriva un slug del nombre del repositorio (para la sesión origen).
export function projectFromRepo(repo) {
  if (typeof repo !== 'string' || !repo.trim()) return '';
  const base = path.basename(repo.trim().replace(/[\\/]+$/, ''));
  const slug = base
    .replace(/[^A-Za-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, PROJECT_MAX);
  return parseProject(slug) || '';
}

// Las sesiones nube viven en Drive, no en un repo local: no tienen proyecto.
export function isCloudSession(session) {
  if (!session || typeof session !== 'object') return false;
  return /gemini\s*neon/i.test(String(session.tool || ''))
    || /neon-orq/i.test(String(session.id || ''));
}

export function projectOfSession(session) {
  if (!session || typeof session !== 'object' || isCloudSession(session)) return '';
  const explicit = parseProject(session.project);
  return explicit || projectFromRepo(session.repo);
}

export function projectBase(driveDir, project) {
  const slug = parseProject(project);
  return slug ? path.join(driveDir, slug) : driveDir;
}

export function projectBuckets(driveDir, project) {
  const base = projectBase(driveDir, project);
  return {
    base,
    outbox: path.join(base, 'outbox'),
    inbox: path.join(base, 'inbox'),
    ingested: path.join(base, 'ingested'),
    failed: path.join(base, 'failed'),
  };
}

export async function ensureProjectDirs(driveDir, project) {
  const slug = parseProject(project);
  if (!slug) return null;
  const buckets = projectBuckets(driveDir, slug);
  await Promise.all([
    mkdir(buckets.outbox, { recursive: true }),
    mkdir(buckets.inbox, { recursive: true }),
    mkdir(buckets.ingested, { recursive: true }),
    mkdir(buckets.failed, { recursive: true }),
  ]);
  return buckets;
}
