import { ctx } from './context.js';
import { api } from './api.js';
import {
  OTHER,
  PHASES,
  ROLES,
  ROLE_TAG,
  el,
  escapeHtml,
  showToast,
  upsert,
} from './shared.js';
import {
  disabledSessions,
  getFilteredSessions,
  modelOptions,
  sessionsList,
  state,
} from './state.js';
import { effortLabel, effortOptionsHtml } from './effort.js';
import { setSessionsBadge } from './layout.js';
import { openPane } from './pane.js';

function renderDiscoveredButton() {
  const button = el('btnDiscovered');
  if (!button) return;
  const count = disabledSessions().length;
  button.textContent = `DESCUBIERTAS (${count})`;
}

function renderArchivedToggle() {
  const button = el('btnArchived');
  if (!button) return;
  button.textContent = state.showArchived ? 'OCULTAR ARCHIVADAS' : 'VER ARCHIVADAS';
  button.classList.toggle('active', state.showArchived);
}

export function renderSessions() {
  const items = getFilteredSessions();
  el('sessionCount').textContent = String(items.length);
  setSessionsBadge(items.length);
  renderDiscoveredButton();
  renderArchivedToggle();

  if (items.length === 0) {
    sessionsList.innerHTML =
      '<div class="empty-state">Sin sesiones habilitadas para este filtro. Usa DESCUBIERTAS para habilitar solo los chats de este lote.</div>';
    return;
  }

  sessionsList.innerHTML = items
    .map((session) => {
      const selected = state.selectedSessionId === session.id ? 'selected' : '';
      const tag = ROLE_TAG[session.role] || 'tag-black';
      const editingModel = state.modelEditId === session.id;
      const options = modelOptions(session.tool, session.model);
      const blocked = session.state === 'blocked_startup';
      const archived = session.archived === true;
      const paneId = String(session.paneId || '').trim();
      const hasPane = /^\d+$/.test(paneId) || /(?:^|:)pane:\d+$/i.test(String(session.terminal || ''));
      return `
        <div class="session-row ${selected} ${blocked ? 'blocked' : ''} ${archived ? 'archived' : ''}" data-sess-id="${escapeHtml(session.id)}">
          <div class="session-top">
            <span class="session-id">${escapeHtml(session.id)}</span>
            <span class="tag ${archived ? 'tag-black' : tag}">${archived ? 'ARCHIVADA' : `${escapeHtml(session.role)} · ${escapeHtml(session.phase)}`}</span>
          </div>
          ${blocked ? `<div class="startup-alert" role="alert">ARRANQUE BLOQUEADO · ${escapeHtml(session.activity || 'confirma la terminal')}</div>` : ''}
          <div class="session-meta">
            <strong>${escapeHtml(session.model || 'SIN MODELO DETECTADO')}</strong>
            ${session.effort ? `<span class="tag tag-yellow">EFFORT: ${escapeHtml(effortLabel(session.effort))}</span>` : ''}
          </div>
          <div class="session-meta">${escapeHtml(session.tool || '—')} · ${escapeHtml(session.terminal || '—')}</div>
          <div class="session-meta">${escapeHtml(session.repo || '—')}</div>
          <div class="session-role-edit">
            <select data-sess-field="role" data-sess-id="${escapeHtml(session.id)}" aria-label="Rol de ${escapeHtml(session.id)}">
              ${ROLES.map((role) => `<option value="${role}" ${session.role === role ? 'selected' : ''}>ROL: ${role}</option>`).join('')}
            </select>
            <select data-sess-field="phase" data-sess-id="${escapeHtml(session.id)}" aria-label="Fase de ${escapeHtml(session.id)}">
              ${PHASES.map((phase) => `<option value="${phase}" ${session.phase === phase ? 'selected' : ''}>FASE: ${phase}</option>`).join('')}
            </select>
            ${
              editingModel
                ? `<input type="text" class="full-row" id="customModelInput" value="${escapeHtml(state.customModel)}" placeholder="Model ID exacto de CLI" />
                   <button type="button" class="btn-small" data-model-save="${escapeHtml(session.id)}">GUARDAR MODELO</button>
                   <button type="button" class="btn-small" data-model-cancel="${escapeHtml(session.id)}">CANCELAR</button>`
                : `<select class="full-row" data-sess-field="model" data-sess-id="${escapeHtml(session.id)}" aria-label="Model ID de ${escapeHtml(session.id)}">
                     ${options
                       .map(
                         (option) =>
                           `<option value="${escapeHtml(option.value)}" ${option.value === (session.model || '') ? 'selected' : ''}>${escapeHtml(option.label)}</option>`,
                       )
                       .join('')}
                   </select>`
            }
            <select data-sess-field="effort" data-sess-id="${escapeHtml(session.id)}" aria-label="Effort de ${escapeHtml(session.id)}">
              ${effortOptionsHtml(session.tool, session.model, session.effort)}
            </select>
            ${hasPane ? `<button type="button" class="btn-small btn-pane ${blocked ? 'btn-pane-hot' : ''}" data-pane-id="${escapeHtml(session.id)}" title="Ver el pane WezTerm en vivo">PANE</button>` : ''}
            <button type="button" class="btn-small ${archived ? 'btn-enable' : 'btn-disable'}" data-archive-id="${escapeHtml(session.id)}" data-archive-to="${archived ? '0' : '1'}">${archived ? 'RESTAURAR' : 'ARCHIVAR'}</button>
            ${archived ? '' : `<button type="button" class="btn-small btn-disable" data-disable-id="${escapeHtml(session.id)}">INHABILITAR</button>`}
          </div>
        </div>
      `;
    })
    .join('');
}

export function renderDiscovered() {
  const list = el('discoveredList');
  if (!list) return;
  const needle = state.discoveredFilter.trim().toLowerCase();
  const items = disabledSessions().filter((session) => {
    if (!needle) return true;
    return [session.repo, session.id, session.tool, session.role, session.phase, session.terminal, session.activity]
      .map((value) => String(value || '').toLowerCase())
      .some((value) => value.includes(needle));
  });

  if (items.length === 0) {
    list.innerHTML = '<div class="empty-state">No hay sesiones descubiertas que coincidan con el filtro.</div>';
    return;
  }

  list.innerHTML = items
    .map(
      (session) => `
        <div class="disc-row">
          <div class="disc-main">
            <div class="disc-repo">${escapeHtml(session.repo || 'SIN REPO / PROYECTO')}</div>
            <div class="disc-meta">${escapeHtml(session.id)}</div>
            <div class="disc-meta">${escapeHtml(session.tool || '—')} · ${escapeHtml(session.model || 'SIN MODELO')} · ${escapeHtml(session.role)} · ${escapeHtml(session.phase)}</div>
            <div class="disc-meta">${escapeHtml(session.activity || 'sin actividad')} · ${escapeHtml(session.seenAt || '')}</div>
          </div>
          <button type="button" class="btn-small btn-enable" data-enable-id="${escapeHtml(session.id)}">HABILITAR</button>
        </div>
      `,
    )
    .join('');
}

export async function patchSession(id, changes) {
  try {
    const data = await api(`/api/sessions/${encodeURIComponent(id)}`, { method: 'PATCH', body: changes });
    upsert(state.sessions, data.session);
    showToast(`Sesión ${id} actualizada: ${Object.keys(changes).join(', ')}`);
  } catch (err) {
    showToast(err.message, true);
  }
  ctx.renderAll();
  renderDiscovered();
}

export function wireSessions() {
  el('btnArchived').addEventListener('click', () => {
    state.showArchived = !state.showArchived;
    renderSessions();
  });
  el('btnDiscovered').addEventListener('click', () => {
    state.discoveredFilter = '';
    el('discoveredFilter').value = '';
    renderDiscovered();
    el('discoveredModal').classList.add('open');
  });
  el('btnCloseDiscovered').addEventListener('click', () => el('discoveredModal').classList.remove('open'));
  el('discoveredFilter').addEventListener('input', (event) => {
    state.discoveredFilter = event.target.value;
    renderDiscovered();
  });
  el('discoveredList').addEventListener('click', (event) => {
    const enable = event.target.closest('[data-enable-id]');
    if (!enable) return;
    patchSession(enable.getAttribute('data-enable-id'), { enabled: true });
  });

  sessionsList.addEventListener('click', (event) => {
    const pane = event.target.closest('[data-pane-id]');
    if (pane) {
      openPane(pane.getAttribute('data-pane-id'));
      return;
    }
    const archive = event.target.closest('[data-archive-id]');
    if (archive) {
      const id = archive.getAttribute('data-archive-id');
      const toArchived = archive.getAttribute('data-archive-to') === '1';
      patchSession(id, toArchived ? { archived: true } : { archived: false, enabled: true });
      return;
    }
    const disable = event.target.closest('[data-disable-id]');
    if (disable) {
      patchSession(disable.getAttribute('data-disable-id'), { enabled: false });
      return;
    }
    const save = event.target.closest('[data-model-save]');
    if (save) {
      const id = save.getAttribute('data-model-save');
      const value = el('customModelInput')?.value.trim() || '';
      if (!value) {
        showToast('Escribe el Model ID exacto de CLI', true);
        return;
      }
      state.modelEditId = null;
      state.customModel = '';
      patchSession(id, { model: value });
      return;
    }
    const cancel = event.target.closest('[data-model-cancel]');
    if (cancel) {
      state.modelEditId = null;
      state.customModel = '';
      renderSessions();
      return;
    }
    if (event.target.closest('select, input, button, option')) return;
    const row = event.target.closest('.session-row');
    if (!row) return;
    const id = row.getAttribute('data-sess-id');
    state.selectedSessionId = state.selectedSessionId === id ? null : id;
    ctx.renderAll();
  });

  sessionsList.addEventListener('input', (event) => {
    if (event.target.id === 'customModelInput') state.customModel = event.target.value;
  });

  sessionsList.addEventListener('change', (event) => {
    const select = event.target.closest('select[data-sess-field]');
    if (!select) return;
    const id = select.getAttribute('data-sess-id');
    const field = select.getAttribute('data-sess-field');
    const value = select.value;
    if (field === 'model' && value === OTHER) {
      state.modelEditId = id;
      state.customModel = '';
      renderSessions();
      return;
    }
    if (field === 'model' && !value) {
      showToast('Elige un Model ID del catálogo o usa OTRO para escribirlo', true);
      renderSessions();
      return;
    }
    patchSession(id, { [field]: value });
  });
}
