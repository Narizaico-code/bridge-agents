'use strict';

import { mkdirSync, readdirSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const RESERVED_BRIDGE_DIRS = ['outbox', 'inbox', 'ingested', 'failed'];
export const PROJECT_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;

function isDirectory(target) {
  try {
    return statSync(target).isDirectory();
  } catch {
    return false;
  }
}

export function validateProjectSlug(slug) {
  const value = String(slug ?? '').trim();
  if (!value) return { ok: false, error: 'slug vacío' };
  if (!PROJECT_SLUG_RE.test(value)) {
    return { ok: false, error: 'slug inválido: usa letras, números y guiones (máx. 64)' };
  }
  if (RESERVED_BRIDGE_DIRS.includes(value.toLowerCase())) {
    return { ok: false, error: `slug reservado: ${value}` };
  }
  return { ok: true, value };
}

// Rutas típicas donde Google Drive para escritorio monta la raíz local
// (Windows, Linux y macOS). No comprueba existencia aquí.
export function driveCandidates(options = {}) {
  const home = options.home || os.homedir();
  const platform = options.platform || process.platform;
  const candidates = [];
  const add = (candidate) => {
    if (candidate && !candidates.includes(candidate)) candidates.push(candidate);
  };

  add(path.join(home, 'Google Drive'));
  add(path.join(home, 'GoogleDrive'));
  add(path.join(home, 'Google-Drive'));

  if (platform === 'win32') {
    for (const drive of ['G:', 'H:', 'F:', 'I:']) {
      for (const label of ['Mi unidad', 'My Drive']) {
        add(path.win32.join(`${drive}\\`, label));
      }
    }
  }

  if (platform === 'darwin') {
    const cloud = path.join(home, 'Library', 'CloudStorage');
    try {
      const entries = readdirSync(cloud, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && /^GoogleDrive/i.test(entry.name))
        .sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        const base = path.join(cloud, entry.name);
        const myDrive = path.join(base, 'My Drive');
        add(isDirectory(myDrive) ? myDrive : base);
      }
    } catch {
      // Sin CloudStorage montado: se queda con las rutas de home.
    }
  }

  return candidates;
}

export function detectDriveRoots(options = {}) {
  const extra = Array.isArray(options.extra) ? options.extra : [];
  const list = [...extra.map((item) => path.resolve(item)), ...driveCandidates(options)];
  const insensitive = (options.platform || process.platform) === 'win32';
  const seen = new Set();
  const found = [];
  for (const candidate of list) {
    const key = insensitive ? candidate.toLowerCase() : candidate;
    if (seen.has(key)) continue;
    seen.add(key);
    if (isDirectory(candidate)) found.push(candidate);
  }
  return found;
}

// Si detecta una raíz existente sugiere <detectada>/bridge; si no,
// ~/Google-Drive/bridge.
export function suggestBridgeDir(options = {}) {
  const home = options.home || os.homedir();
  const detected = detectDriveRoots(options);
  const root = detected[0] || path.join(home, 'Google-Drive');
  return { root, bridgeDir: path.join(root, 'bridge'), detected };
}

// Crea bridge/{outbox,inbox,ingested,failed} y, si se indica, el primer slug
// de proyecto con su misma estructura.
export function ensureBridgeStructure(bridgeDir, options = {}) {
  const root = path.resolve(bridgeDir);
  let slug = null;
  if (options.projectSlug != null && String(options.projectSlug).trim() !== '') {
    const check = validateProjectSlug(options.projectSlug);
    if (!check.ok) throw new Error(check.error);
    slug = check.value;
  }
  const created = [];
  const ensure = (dir) => {
    if (isDirectory(dir)) return;
    mkdirSync(dir, { recursive: true });
    created.push(dir);
  };
  ensure(root);
  for (const name of RESERVED_BRIDGE_DIRS) ensure(path.join(root, name));
  let projectDir = null;
  if (slug) {
    projectDir = path.join(root, slug);
    ensure(projectDir);
    for (const name of RESERVED_BRIDGE_DIRS) ensure(path.join(projectDir, name));
  }
  return { bridgeDir: root, projectDir, projectSlug: slug, created };
}
