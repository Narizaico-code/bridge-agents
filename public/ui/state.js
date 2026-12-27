import { OTHER, involves, kindOf } from './shared.js';
import { sortNewestFirst } from './order.js';

export const state = {
  viewMode: 'aduana',
  phaseFilter: 'ALL',
  statusTab: 'pending',
  dirFilter: 'ALL',
  kindFilter: 'ALL',
  searchQuery: '',
  selectedSessionId: null,
  selectedMsgId: null,
  selectedAttachIdx: 0,
  officeSelectedId: null,
  modelEditId: null,
  customModel: '',
  sessions: [],
  messages: [],
  pendingCounts: new Map(),
  telemetry: new Map(),
  config: null,
  ws: 'offline',
  triggerActive: true,
  autoMode: false,
  discoveredFilter: '',
  showArchived: false,
  draft: null,
  // Acción en vuelo sobre un mensaje: { id, action } mientras corre el POST.
  pendingAction: null,
  simCounter: 0,
};

export const sessionsList = document.getElementById('sessionsList');
export const queueList = document.getElementById('queueList');
export const inspectorBody = document.getElementById('inspectorBody');

export function refreshPendingCounts() {
  const counts = new Map();
  for (const message of state.messages) {
    if (!message || message.status !== 'pending') continue;
    for (const id of new Set([message.from, message.to])) {
      if (typeof id !== 'string' || !id) continue;
      counts.set(id, (counts.get(id) || 0) + 1);
    }
  }
  state.pendingCounts = counts;
}

export function upsertMessage(item) {
  const index = state.messages.findIndex((entry) => entry.id === item.id);
  const next = index >= 0
    ? state.messages.map((entry, position) => (position === index ? item : entry))
    : [...state.messages, item];
  // Reordenar en cada inserción o actualización: aprobar/devolver/rechazar
  // cambia updatedAt y el mensaje tiene que subir al tope sin recargar.
  state.messages = sortNewestFirst(next);
  refreshPendingCounts();
}

export function enabledSessions() {
  return state.sessions.filter((session) => session.enabled === true && session.archived !== true);
}

export function disabledSessions() {
  return state.sessions.filter((session) => session.enabled !== true && session.archived !== true);
}

export function archivedSessions() {
  return state.sessions.filter((session) => session.archived === true);
}

export function getFilteredSessions() {
  return state.sessions.filter((session) => {
    if (session.archived === true) {
      if (!state.showArchived) return false;
    } else if (session.enabled !== true) {
      return false;
    }
    return (
      state.phaseFilter === 'ALL' ||
      session.phase === state.phaseFilter ||
      session.role === 'ORQUESTADOR'
    );
  });
}

function haystack(message) {
  const parts = [];
  for (const field of ['id', 'title', 'body', 'from', 'to', 'note', 'project', 'targetProject']) {
    if (typeof message[field] === 'string') parts.push(message[field]);
  }
  for (const attachment of message.attachments || []) {
    if (attachment && typeof attachment.path === 'string') parts.push(attachment.path);
  }
  return parts.join('\n').toLowerCase();
}

export function getFilteredMessages() {
  const needle = state.searchQuery.trim().toLowerCase();
  const filtered = state.messages.filter((message) => {
    // Con búsqueda activa se consulta todo el historial (pendientes, enviados,
    // devueltos y rechazados); sin búsqueda manda la pestaña de estado.
    if (!needle && message.status !== state.statusTab) return false;
    if (state.phaseFilter !== 'ALL' && message.phase !== state.phaseFilter) return false;
    if (state.dirFilter !== 'ALL' && message.dir !== state.dirFilter) return false;
    if (state.kindFilter !== 'ALL' && kindOf(message) !== state.kindFilter) return false;
    if (state.selectedSessionId && !involves(message, state.selectedSessionId)) return false;
    if (needle && !haystack(message).includes(needle)) return false;
    return true;
  });
  return sortNewestFirst(filtered);
}

export function selectedMessage() {
  return state.messages.find((message) => message.id === state.selectedMsgId) || null;
}

export function ensureDraft(message) {
  if (!state.draft || state.draft.id !== message.id) {
    state.draft = {
      id: message.id,
      body: message.body || '',
      note: message.note || '',
      writeToRepoFirst: message.writeToRepoFirst === true,
      attachments: (message.attachments || []).map((item) => ({
        path: item.path,
        content: item.content,
        included: item.included !== false,
      })),
      cmd: message.kind === 'cmd.run'
        ? { cwd: message.cmd?.cwd || '', command: message.cmd?.command || '' }
        : null,
      spawn: message.kind === 'session.spawn' ? { ...(message.spawn || {}) } : null,
      targetProject: message.kind === 'neon.relay' ? message.targetProject || '' : '',
      dirty: false,
    };
  }
  return state.draft;
}

export function modelOptions(tool, current) {
  const catalog = (state.config?.models || {})[tool] || [];
  const options = catalog.map((item) => ({ value: item.id, label: item.label }));
  if (current && !options.some((item) => item.value === current)) {
    options.unshift({ value: current, label: `${current} (detectado)` });
  }
  if (!current) options.unshift({ value: '', label: '— SIN MODELO DETECTADO —' });
  options.push({ value: OTHER, label: 'OTRO (ESCRIBIR MODEL ID)' });
  return options;
}
