import { createOffice } from '../office.js';
import { ctx } from './context.js';
import { ROLE_TAG, buildLaunchCmd, el, escapeHtml, showToast } from './shared.js';
import { enabledSessions, state } from './state.js';
import { patchSession } from './sessions.js';

export const office = createOffice(el('officeCanvas'), {
  getSessions: () => enabledSessions(),
  getTelemetry: () => state.telemetry,
  getPendingCounts: () => state.pendingCounts,
  getSelectedId: () => state.officeSelectedId,
  onSelect: (id) => {
    state.officeSelectedId = id;
    renderOfficeInspector();
  },
});

function subagentEntries() {
  return [...state.telemetry.values()].filter((entry) => entry && entry.parentSessionId);
}

function officeEntity() {
  const sessions = enabledSessions();
  const id = state.officeSelectedId;
  const tele = state.telemetry.get(id) || null;
  const parentId = tele?.parentSessionId || null;
  const isSub = Boolean(parentId);
  const base = sessions.find((session) => session.id === (isSub ? parentId : id)) || null;
  if (base) return { id, isSub, base, tele };
  const first = sessions[0] || null;
  if (!first) return null;
  return { id: first.id, isSub: false, base: first, tele: state.telemetry.get(first.id) || null };
}

export function renderOfficeInspector() {
  const box = el('officeDetailBody');
  const tag = el('officeSelectedTag');
  const sessions = enabledSessions();
  const subs = subagentEntries();
  el('officeActiveCount').textContent = `${sessions.length} EN LÍNEA · ${subs.length} SUBAGENTE${
    subs.length === 1 ? '' : 'S'
  }`;

  const entity = officeEntity();
  if (!entity) {
    tag.textContent = '—';
    box.innerHTML =
      '<div class="empty-state">No hay sesiones habilitadas. Usa DESCUBIERTAS en la aduana para habilitar una.</div>';
    return;
  }

  state.officeSelectedId = entity.id;
  const { id, isSub, base, tele } = entity;
  tag.textContent = id;

  const pending = state.pendingCounts.get(base.id) || 0;
  const liveState = tele?.state || base.state || 'idle';
  const blocked = base.state === 'blocked_startup' || liveState === 'blocked_startup';
  const currentTool = tele?.currentTool || '—';
  const activityText = blocked
    ? base.activity || liveState
    : tele?.activityText || base.activity || '—';
  const role = isSub ? 'SUBAGENTE' : base.role || '—';

  box.innerHTML = `
    <div>
      <span class="tag ${isSub ? 'tag-black' : ROLE_TAG[base.role] || 'tag-black'}">${escapeHtml(role)} · ${escapeHtml(base.phase || '—')}</span>
      <span class="tag ${pending > 0 ? 'tag-red' : 'tag-green'}">${pending > 0 ? `${pending} EN ADUANA` : 'AL DÍA'}</span>
      <span class="tag ${blocked ? 'tag-red' : 'tag-white'}">${blocked ? 'ARRANQUE BLOQUEADO' : escapeHtml(liveState)}</span>
      ${isSub ? `<span class="tag tag-purple">JEFE: ${escapeHtml(base.id)}</span>` : ''}
    </div>
    ${blocked ? `<div class="startup-alert" role="alert">TERMINAL FRENADA · ${escapeHtml(activityText)}</div>` : ''}

    <table class="kv-table">
      <tr><td>ID</td><td><strong>${escapeHtml(id)}</strong></td></tr>
      <tr><td>Model ID</td><td><strong>${escapeHtml(base.model || 'SIN MODELO DETECTADO')}</strong>${isSub ? ' (hereda del jefe)' : ''}</td></tr>
      <tr><td>Effort</td><td><strong>${escapeHtml(base.effort ? String(base.effort).toUpperCase() : 'DEFAULT')}</strong></td></tr>
      <tr><td>Rol</td><td>${escapeHtml(role)}</td></tr>
      <tr><td>Fase</td><td>${escapeHtml(base.phase || '—')}</td></tr>
      <tr><td>Repo</td><td>${escapeHtml(base.repo || '—')}</td></tr>
      <tr><td>State</td><td><strong>${escapeHtml(liveState)}</strong></td></tr>
      <tr><td>currentTool</td><td>${escapeHtml(currentTool)}</td></tr>
      <tr><td>activityText</td><td>${escapeHtml(activityText)}</td></tr>
      <tr><td>En aduana</td><td><strong>${pending}</strong> pendiente${pending === 1 ? '' : 's'}</td></tr>
      <tr><td>Motor</td><td>${escapeHtml(base.tool || '—')}</td></tr>
      <tr><td>Terminal</td><td>${escapeHtml(base.terminal || '—')}</td></tr>
    </table>

    <div>
      <div class="field-label"><span>Comando exacto de arranque</span></div>
      <div class="cmd-preview">${escapeHtml(buildLaunchCmd(base.tool, base.model || 'SIN-MODELO', base.effort))}</div>
    </div>

    ${
      isSub
        ? '<div class="helper-note">Los subagentes no se inhabitilan: inhabitá a su jefe para sacarlos del tablero.</div>'
        : ''
    }
    <button type="button" class="btn-approve full-btn" data-office-action="jump">VER SUS MENSAJES EN ADUANA</button>
    <button type="button" class="btn-reject full-btn" data-office-action="disable" ${isSub ? 'disabled' : ''}>INHABILITAR</button>
  `;
}

function syncZoomButtons() {
  const mode = office.getZoom();
  document.querySelectorAll('#officeControls [data-zoom]').forEach((button) => {
    button.classList.toggle('active', button.getAttribute('data-zoom') === mode);
  });
}

export function setViewMode(mode) {
  state.viewMode = mode;
  const aduana = el('aduanaView');
  const officeView = el('officeView');
  const button = el('btnToggleOffice');
  document.body.classList.toggle('office-mode', mode === 'office');

  if (mode === 'office') {
    aduana.classList.add('hidden');
    officeView.classList.add('open');
    button.classList.add('active');
    button.textContent = 'VOLVER A ADUANA';
    office.start();
    syncZoomButtons();
    renderOfficeInspector();
  } else {
    officeView.classList.remove('open');
    aduana.classList.remove('hidden');
    button.classList.remove('active');
    button.textContent = 'OFICINA PIXEL';
    office.stop();
    ctx.renderAll();
  }
}

export function wireOffice() {
  el('btnToggleOffice').addEventListener('click', () => {
    setViewMode(state.viewMode === 'office' ? 'aduana' : 'office');
  });

  document.querySelectorAll('#officeControls [data-zoom]').forEach((button) => {
    button.addEventListener('click', () => {
      office.setZoom(button.getAttribute('data-zoom'));
      syncZoomButtons();
    });
  });
  el('btnOfficePause').addEventListener('click', () => {
    const paused = office.togglePause();
    const button = el('btnOfficePause');
    button.textContent = paused ? 'REANUDAR ANIMACIÓN' : 'PAUSAR ANIMACIÓN';
    button.classList.toggle('active', paused);
  });

  el('officeDetailBody').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-office-action]');
    if (!button) return;
    const action = button.getAttribute('data-office-action');
    const entity = officeEntity();
    if (!entity) return;
    if (action === 'jump') {
      state.selectedSessionId = entity.base.id;
      setViewMode('aduana');
      showToast(`Filtrando aduana por ${entity.base.id}`);
    } else if (action === 'disable' && !entity.isSub) {
      state.officeSelectedId = null;
      patchSession(entity.base.id, { enabled: false });
    }
  });
}
