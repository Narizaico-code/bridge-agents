import { ctx } from './context.js';
import { api } from './api.js';
import { showToast, upsert } from './shared.js';
import {
  refreshPendingCounts,
  state,
  upsertMessage,
} from './state.js';
import { renderSessions, renderDiscovered } from './sessions.js';
import { renderQueue } from './queue.js';
import { renderInspectorChrome, shouldPreserveInspectorFocus } from './inspector.js';
import { office, renderOfficeInspector } from './office-panel.js';
import { populateModelSelect } from './modals.js';
import { settleDraftAfterReconnect } from './reconnect.js';
import { sortNewestFirst } from './order.js';

let loadedOnce = false;
let opened = false;

export async function loadAll() {
  const [config, sessions, messages] = await Promise.all([
    api('/api/config'),
    api('/api/sessions?includeDisabled=true&includeArchived=1'),
    api('/api/messages'),
  ]);
  state.config = config;
  state.triggerActive = config.triggerActive !== false;
  state.autoMode = config.autoMode === true;
  state.sessions = sessions.sessions || [];
  state.messages = sortNewestFirst(messages.messages);
  refreshPendingCounts();
  const enabled = state.sessions.filter((session) => session.enabled === true && !session.archived);
  if (!enabled.some((session) => session.id === state.officeSelectedId)) {
    state.officeSelectedId = enabled[0]?.id || null;
  }
  state.draft = null;
  populateModelSelect();
  await loadTelemetry();
  loadedOnce = true;
  ctx.renderAll();
}

export function applyTelemetry(entries) {
  const next = new Map();
  for (const entry of entries || []) {
    if (entry && typeof entry.sessionId === 'string') next.set(entry.sessionId, entry);
  }
  state.telemetry = next;
  office.sync();
  if (state.viewMode === 'office') renderOfficeInspector();
}

export async function loadTelemetry() {
  try {
    const data = await api('/api/telemetry');
    applyTelemetry(data.sessions || []);
  } catch {
    // La telemetría es best-effort: la oficina cae al estado guardado de cada sesión.
  }
}

async function refreshAfterReconnect() {
  try {
    const [sessions, messages, telemetry] = await Promise.all([
      api('/api/sessions?includeDisabled=true&includeArchived=1'),
      api('/api/messages'),
      api('/api/telemetry').catch(() => null),
    ]);
    state.sessions = sessions.sessions || [];
    state.messages = sortNewestFirst(messages.messages);
    refreshPendingCounts();
    if (telemetry) applyTelemetry(telemetry.sessions || []);
    const enabled = state.sessions.filter((session) => session.enabled === true && !session.archived);
    if (!enabled.some((session) => session.id === state.officeSelectedId)) {
      state.officeSelectedId = enabled[0]?.id || null;
    }
    const current = state.messages.find((message) => message.id === state.selectedMsgId) || null;
    if (!current) {
      state.selectedMsgId = null;
      state.selectedAttachIdx = 0;
    }
    // Conserva el borrador humano mientras el mensaje siga pendiente; si ya
    // fue aprobado/eliminado, la lista nueva manda y el borrador se limpia.
    settleDraftAfterReconnect(state, current);
    ctx.renderAll();
    showToast('Reconectado: sesiones, historial y telemetría recargados');
  } catch (err) {
    showToast(`No se pudo refrescar tras reconectar: ${err.message}`, true);
  }
}

export function connectWs() {
  const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
  const socket = new WebSocket(`${protocol}://${location.host}/ws`);

  socket.addEventListener('open', () => {
    const needsRefresh = opened || !loadedOnce;
    opened = true;
    state.ws = 'online';
    ctx.renderStatus();
    if (needsRefresh) refreshAfterReconnect();
  });
  socket.addEventListener('message', (event) => {
    let payload;
    try {
      payload = JSON.parse(event.data);
    } catch {
      return;
    }
    handleEvent(payload);
  });
  socket.addEventListener('close', () => {
    state.ws = 'offline';
    ctx.renderStatus();
    setTimeout(connectWs, 2000);
  });
  socket.addEventListener('error', () => socket.close());
}

export function handleEvent(payload) {
  if (!payload || typeof payload.type !== 'string') return;
  if (payload.type === 'message.queued' || payload.type === 'message.updated') {
    onMessageEvent(payload.data);
  } else if (payload.type === 'sessions.updated') {
    upsert(state.sessions, payload.data);
    renderSessions();
    renderDiscovered();
    if (state.viewMode === 'office') {
      office.sync();
      office.draw();
      renderOfficeInspector();
    }
    loadTelemetry();
  } else if (payload.type === 'telemetry:update') {
    applyTelemetry(payload.data?.sessions || []);
  } else if (payload.type === 'trigger.updated') {
    state.triggerActive = payload.data?.active !== false;
    ctx.renderStatus();
  } else if (payload.type === 'automode.updated') {
    state.autoMode = payload.data?.active === true;
    ctx.renderStatus();
  }
}

function onMessageEvent(item) {
  if (!item || !item.id) return;
  const before = state.messages.find((message) => message.id === item.id);
  const statusChanged = !before || before.status !== item.status;
  upsertMessage(item);
  // Si el estado del mensaje cambió (por ejemplo otra pestaña ya lo aprobó),
  // el candado del frontend deja de aplicar: la acción en vuelo ya no manda.
  if (statusChanged && state.pendingAction && state.pendingAction.id === item.id) {
    state.pendingAction = null;
  }

  if (item.id === state.selectedMsgId) {
    if (statusChanged) {
      state.draft = null;
      ctx.renderAll();
      return;
    }
    if (shouldPreserveInspectorFocus()) {
      renderQueue();
      renderInspectorChrome();
      return;
    }
    state.draft = null;
  }
  ctx.renderAll();
}
