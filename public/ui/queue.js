import { ctx } from './context.js';
import { api } from './api.js';
import {
  STATUS_TAG,
  clockOf,
  escapeHtml,
  kindOf,
  routeOf,
  showToast,
  syncTabs,
  titleOf,
} from './shared.js';
import { getFilteredMessages, queueList, state, upsertMessage } from './state.js';
import { sortNewestFirst } from './order.js';

const KIND_LABEL = { 'message.send': 'MESSAGE.SEND', 'session.spawn': 'SESSION.SPAWN', 'cmd.run': 'CMD.RUN', 'neon.relay': 'NEON.RELAY' };
const KIND_TAG = { 'message.send': 'tag-white', 'session.spawn': 'tag-black', 'cmd.run': 'tag-red', 'neon.relay': 'tag-purple' };

export function renderQueue() {
  // Siempre de más reciente a más antiguo por updatedAt (fallback createdAt).
  const items = sortNewestFirst(getFilteredMessages());
  elQueueCount(items.length);

  const search = state.searchQuery.trim();
  if (items.length === 0) {
    queueList.innerHTML = `<div class="empty-state">Sin mensajes en esta vista.${
      state.selectedSessionId ? ` (Filtro de sesión: ${escapeHtml(state.selectedSessionId)})` : ''
    }${search ? ` (Búsqueda: ${escapeHtml(search)})` : ''}</div>`;
    if (state.selectedMsgId && !items.some((message) => message.id === state.selectedMsgId)) {
      state.selectedMsgId = null;
      state.draft = null;
    }
    return;
  }

  if (!items.some((message) => message.id === state.selectedMsgId)) {
    state.selectedMsgId = items[0].id;
    state.selectedAttachIdx = 0;
    state.draft = null;
  }

  queueList.innerHTML = items
    .map((message) => {
      const active = message.id === state.selectedMsgId ? 'active' : '';
      const dirClass = message.dir === 'out' ? 'dir-out' : 'dir-in';
      const kind = kindOf(message);
      const attachments = message.attachments || [];
      const included = attachments.filter((item) => item.included !== false).length;
      return `
        <div class="queue-row ${dirClass} ${active}" data-msg-id="${escapeHtml(message.id)}">
          <div class="queue-route">
            <span>${escapeHtml(routeOf(message))}</span>
            <span>${escapeHtml(clockOf(message))}</span>
          </div>
          <div class="queue-title">${escapeHtml(titleOf(message))}</div>
          <div class="queue-tags">
            <span class="tag ${KIND_TAG[kind] || 'tag-white'}">${KIND_LABEL[kind] || 'MESSAGE.SEND'}</span>
            ${message.autoApproved ? '<span class="tag tag-red">AUTO</span>' : ''}
            <span class="tag tag-black">${escapeHtml(message.phase)}</span>
            <span class="tag ${STATUS_TAG[message.status] || 'tag-white'}">${escapeHtml(message.status)}</span>
          </div>
          <div class="queue-meta">
            <span>${escapeHtml(message.id)}</span>
            <span>${included}/${attachments.length} ADJUNTOS TXT</span>
          </div>
        </div>
      `;
    })
    .join('');
}

function elQueueCount(count) {
  const node = document.getElementById('queueCount');
  if (node) node.textContent = String(count);
}

async function simulateMessage() {
  const isOut = state.simCounter % 2 === 1;
  state.simCounter += 1;
  const local = state.sessions.find((session) => session.id !== 'NEON-ORQ' && session.enabled === true)?.id || 'LOCAL-1';
  const payload = {
    from: isOut ? local : 'NEON-ORQ',
    to: isOut ? 'NEON-ORQ' : local,
    phase: state.phaseFilter === 'ALL' ? 'P0' : state.phaseFilter,
    title: isOut ? 'Señal .done lista para revisión' : 'Tarea de prueba retenida en aduana',
    body: isOut
      ? 'Terminó el lote con pruebas en verde. Adjunto señal resumida.'
      : 'Mensaje de prueba creado desde la interfaz para verificar la aduana.',
    writeToRepoFirst: !isOut,
    attachments: [
      {
        path: isOut ? '.agents/senales/simulado.done' : 'docs/briefs/SIMULADO.md',
        content: isOut ? 'Rama: ft/P0-02\nPruebas: PASS\nSin bloqueantes.' : '# Brief simulado\nVerificar la aduana.',
        included: true,
      },
    ],
  };
  try {
    const data = await api('/api/messages', { method: 'POST', body: payload });
    upsertMessage(data.message);
    state.statusTab = 'pending';
    syncTabs('#statusTabs', 'data-status', 'pending');
    state.selectedMsgId = data.message.id;
    state.selectedAttachIdx = 0;
    state.draft = null;
    showToast(`Nuevo mensaje retenido en aduana: ${data.message.id}`);
  } catch (err) {
    showToast(err.message, true);
  }
  ctx.renderAll();
}

function applySearch(value) {
  state.searchQuery = value;
  ctx.renderQueue();
  ctx.renderInspector();
}

export function wireQueue() {
  queueList.addEventListener('click', (event) => {
    const row = event.target.closest('.queue-row');
    if (!row) return;
    const id = row.getAttribute('data-msg-id');
    if (id === state.selectedMsgId) return;
    state.selectedMsgId = id;
    state.selectedAttachIdx = 0;
    state.draft = null;
    ctx.renderQueue();
    ctx.renderInspector();
  });

  const search = document.getElementById('queueSearch');
  if (search) {
    search.addEventListener('input', (event) => applySearch(event.target.value));
  }
  const clear = document.getElementById('btnClearQueueSearch');
  if (clear) {
    clear.addEventListener('click', () => {
      if (search) {
        search.value = '';
        search.focus();
      }
      applySearch('');
    });
  }

  document.getElementById('btnSimulate').addEventListener('click', simulateMessage);
}
