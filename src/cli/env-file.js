'use strict';

import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Genera un token seguro para BRIDGE_ACCESS_TOKEN (256 bits en base64url).
export function generateAccessToken() {
  return randomBytes(32).toString('base64url');
}

// Parser mínimo de .env (sin dependencias): KEY=VALUE, comillas simples/dobles
// y comentarios de línea completa o inline en valores sin comillas.
export function parseEnvText(text) {
  const vars = {};
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1];
    let value = match[2].trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1).replace(/\\n/g, '\n').replace(/\\r/g, '\r');
    } else if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, '').trim();
    }
    vars[key] = value;
  }
  return vars;
}

export function formatEnvValue(value) {
  const text = value == null ? '' : String(value);
  if (!text) return '';
  if (/[#\r\n]/.test(text) || /^\s|\s$/.test(text) || text.startsWith('"') || text.startsWith("'")) {
    const escaped = text
      .replace(/\r/g, '\\r')
      .replace(/\n/g, '\\n')
      .replace(/"/g, '\\"');
    return `"${escaped}"`;
  }
  return text;
}

export function readEnvFile(envFile) {
  const absolute = path.resolve(envFile);
  if (!existsSync(absolute)) return { exists: false, envFile: absolute, text: '', vars: {} };
  const text = readFileSync(absolute, 'utf8');
  return { exists: true, envFile: absolute, text, vars: parseEnvText(text) };
}

export function backupFile(file) {
  const absolute = path.resolve(file);
  if (!existsSync(absolute)) return null;
  let stamp = Date.now();
  let backup = `${absolute}.bak.${stamp}`;
  while (existsSync(backup)) {
    stamp += 1;
    backup = `${absolute}.bak.${stamp}`;
  }
  copyFileSync(absolute, backup);
  return backup;
}

// Fusiona `updates` sobre el texto existente sin borrar variables ajenas ni
// comentarios; reemplaza claves gestionadas y añade las que falten.
export function mergeEnvText(existingText, updates, header = '') {
  const entries = Object.entries(updates || {});
  const written = new Set();
  const out = [];
  const lines = String(existingText || '').split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  for (const line of lines) {
    const match = /^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)(\s*=\s*)(.*)$/.exec(line);
    if (match && Object.prototype.hasOwnProperty.call(updates, match[2])) {
      const key = match[2];
      out.push(`${match[1]}${key}=${formatEnvValue(updates[key])}`);
      written.add(key);
    } else {
      out.push(line);
    }
  }
  if (!String(existingText || '').trim() && header) {
    out.unshift(...String(header).split(/\r?\n/).filter(Boolean));
  }
  const missing = entries.filter(([key]) => !written.has(key));
  if (missing.length) {
    if (out.length && out[out.length - 1] !== '') out.push('');
    for (const [key, value] of missing) out.push(`${key}=${formatEnvValue(value)}`);
  }
  return `${out.join('\n')}\n`;
}

export function writeEnvFile(envFile, updates, options = {}) {
  const absolute = path.resolve(envFile);
  const existed = existsSync(absolute);
  const existingText = existed ? readFileSync(absolute, 'utf8') : '';
  const backup = existed ? backupFile(absolute) : null;
  const content = mergeEnvText(existingText, updates, options.header || '');
  mkdirSync(path.dirname(absolute), { recursive: true });
  writeFileSync(absolute, content, 'utf8');
  return { envFile: absolute, backup, existed, content };
}
