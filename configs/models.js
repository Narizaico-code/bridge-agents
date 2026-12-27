'use strict';

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MODELS_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'models.json');

export function loadModels(file = MODELS_FILE) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (err) {
    console.error(`Modelos | ${err.message}`);
    return {};
  }
}

export function modelIdsFor(models, tool) {
  const list = models && typeof models === 'object' ? models[tool] : null;
  return Array.isArray(list) ? list.map((item) => (typeof item === 'string' ? item : item?.id)).filter(Boolean) : [];
}

// Entrada cruda del catálogo para un (tool, model). Devuelve null si el modelo
// no está declarado: las sesiones descubiertas pueden traer IDs fuera del JSON.
export function modelEntryFor(models, tool, model) {
  const catalog = models && typeof models === 'object' ? models : {};
  const list = catalog[String(tool || '').trim()];
  const id = String(model || '').trim().replace(/#.*$/, '');
  if (!Array.isArray(list) || !id) return null;
  return list.find((item) => item && typeof item === 'object' && item.id === id) || null;
}

// Lista de efforts válidos; un modelo desconocido conserva el effort libre.
export function effortsFor(models, tool, model) {
  const entry = modelEntryFor(models, tool, model);
  if (!entry) return null;
  return Array.isArray(entry.efforts) ? entry.efforts.filter((value) => typeof value === 'string') : [''];
}

export function defaultEffortFor(models, tool, model) {
  const entry = modelEntryFor(models, tool, model);
  if (!entry || typeof entry.defaultEffort !== 'string') return '';
  return entry.defaultEffort;
}

// Resuelve el effort efectivo de un modelo del catálogo:
// - vacío u omitido -> defaultEffort del modelo.
// - no vacío fuera de `efforts` -> error legible para 400 / failed.
// - modelo desconocido (descubierto o CLI suelto) -> se respeta tal cual.
export function resolveModelEffort(models, tool, model, effort) {
  const raw = typeof effort === 'string' ? effort.trim() : '';
  const valid = effortsFor(models, tool, model);
  if (valid === null) return { effort: raw, error: null };
  if (!raw) return { effort: defaultEffortFor(models, tool, model), error: null };
  if (valid.includes(raw)) return { effort: raw, error: null };
  const choices = valid.filter(Boolean).join(', ') || 'default';
  return {
    effort: raw,
    error: `effort "${raw}" no es válido para ${String(model || '').trim()}; usa: ${choices}`,
  };
}

// Devuelve { field, message } si el par (tool, model) no está en el catálogo.
export function validateSpawnModel(models, tool, model) {
  const catalog = models && typeof models === 'object' ? models : {};
  const toolName = typeof tool === 'string' ? tool.trim() : '';
  const modelId = typeof model === 'string' ? model.trim() : '';
  if (!toolName) return { field: 'spawn.tool', message: 'spawn.tool es obligatorio' };
  if (!Object.prototype.hasOwnProperty.call(catalog, toolName)) {
    return { field: 'spawn.tool', message: `spawn.tool "${toolName}" no existe en configs/models.json` };
  }
  if (!modelId) return { field: 'spawn.model', message: 'spawn.model es obligatorio' };
  if (!modelIdsFor(catalog, toolName).includes(modelId)) {
    return {
      field: 'spawn.model',
      message: `spawn.model "${modelId}" no pertenece al catálogo de ${toolName}`,
    };
  }
  return null;
}
