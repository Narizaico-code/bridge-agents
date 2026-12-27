'use strict';

import { appendFile, mkdir, rename, stat } from 'node:fs/promises';
import path from 'node:path';

// P3-10: la aduana corre oculta y su stdout/stderr se acumulan en data/. Para
// que el archivo no crezca sin fin, al arrancar se rota si pasa de 2 MB.
export const DEFAULT_MAX_LOG_BYTES = 2 * 1024 * 1024;

export async function fileSize(file) {
  try {
    const info = await stat(file);
    return info.isFile() ? info.size : 0;
  } catch (error) {
    if (error && error.code === 'ENOENT') return 0;
    throw error;
  }
}

// Devuelve { rotated, size, backup }: si el log supera maxBytes lo mueve a
// backup (sobrescribiendo el respaldo anterior) y deja el log vacío.
export async function rotateLogFile({ file, backup, maxBytes = DEFAULT_MAX_LOG_BYTES } = {}) {
  if (!file) throw new TypeError('rotateLogFile necesita la ruta del log');
  const size = await fileSize(file);
  if (size <= maxBytes) return { rotated: false, size };
  const destino = backup || `${file}.1`;
  await mkdir(path.dirname(destino), { recursive: true });
  await rename(file, destino);
  return { rotated: true, size, backup: destino };
}

export function startupLine({ at = new Date(), port, pid, note } = {}) {
  const iso = (at instanceof Date ? at : new Date(at)).toISOString();
  const partes = [`[${iso}] arranque aduana`];
  if (port) partes.push(`puerto ${port}`);
  if (pid) partes.push(`pid ${pid}`);
  if (note) partes.push(`(${note})`);
  return `${partes.join(' ')}\n`;
}

export async function appendStartupLine(file, meta = {}) {
  const line = startupLine(meta);
  await mkdir(path.dirname(file), { recursive: true });
  await appendFile(file, line, 'utf8');
  return line;
}
