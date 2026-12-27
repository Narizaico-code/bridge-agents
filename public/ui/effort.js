// Esfuerzo por modelo: el catálogo vive en configs/models.json y llega por
// GET /api/config. Un valor "" representa el modo por defecto sin flag.
import { escapeHtml } from './shared.js';
import { state } from './state.js';

export function effortEntry(tool, model) {
  const catalog = (state.config?.models || {})[tool] || [];
  const id = String(model || '').trim().replace(/#.*$/, '');
  return catalog.find((item) => item && item.id === id) || null;
}

function effortList(tool, model, current) {
  const entry = effortEntry(tool, model);
  const list = Array.isArray(entry?.efforts) && entry.efforts.length
    ? entry.efforts.filter((value) => typeof value === 'string')
    : [''];
  const value = typeof current === 'string' ? current.trim() : '';
  if (value && !list.includes(value)) list.push(value);
  return { entry, list, value };
}

export function defaultEffortForModel(tool, model) {
  const entry = effortEntry(tool, model);
  return entry && typeof entry.defaultEffort === 'string' ? entry.defaultEffort : '';
}

export function effortLabel(value) {
  return String(value || '').trim() ? String(value).trim().toUpperCase() : 'DEFAULT';
}

export function fillEffortSelect(select, tool, model, current) {
  if (!select) return '';
  const { list, value } = effortList(tool, model, current);
  let selected = value;
  if (!selected || !list.includes(selected)) selected = defaultEffortForModel(tool, model);
  if (!list.includes(selected)) selected = list[0] || '';
  select.innerHTML = list
    .map((item) => `<option value="${escapeHtml(item)}" ${item === selected ? 'selected' : ''}>EFFORT: ${escapeHtml(effortLabel(item))}</option>`)
    .join('');
  select.value = selected;
  return selected;
}

export function effortOptionsHtml(tool, model, current) {
  const { list, value } = effortList(tool, model, current);
  let selected = value;
  if (!selected || !list.includes(selected)) selected = defaultEffortForModel(tool, model);
  if (!list.includes(selected)) selected = list[0] || '';
  return list
    .map((item) => `<option value="${escapeHtml(item)}" ${item === selected ? 'selected' : ''}>EFFORT: ${escapeHtml(effortLabel(item))}</option>`)
    .join('');
}
