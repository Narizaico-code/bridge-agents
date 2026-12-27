// ADUANA HITL — orquestador del frontend (API REST + WebSocket reales en :4310).
// Las vistas viven en public/ui/ y comparten estado sin duplicar la lógica.
import { ctx } from './ui/context.js';
import { api } from './ui/api.js';
import { el, showToast, syncTabs } from './ui/shared.js';
import { state } from './ui/state.js';
import { renderSessions, renderDiscovered, wireSessions } from './ui/sessions.js';
import { renderQueue, wireQueue } from './ui/queue.js';
import { renderInspector, wireInspector } from './ui/inspector.js';
import { wirePane } from './ui/pane.js';
import { initSessionModal, wireSessionModal } from './ui/modals.js';
import {
  office,
  renderOfficeInspector,
  setViewMode,
  wireOffice,
} from './ui/office-panel.js';
import { connectWs, loadAll } from './ui/data.js';
import { wireLayout } from './ui/layout.js';

function renderStatus() {
  const wsState = el('wsState');
  const wsDot = el('wsDot');
  wsState.textContent = state.ws === 'online' ? 'CONECTADO' : 'RECONECTANDO';
  wsDot.className = `dot ${state.ws === 'online' ? 'dot-green' : 'dot-red'}`;
  el('driveDir').textContent = state.config?.driveDir || '…';

  const dryRun = state.config?.dryRun !== false;
  el('terminalState').textContent = dryRun
    ? 'WEZTERM · DRY RUN (SEGURO)'
    : 'WEZTERM · DESPACHO REAL';
  el('terminalDot').className = `dot ${dryRun ? 'dot-yellow' : 'dot-green'}`;

  const active = state.triggerActive !== false;
  el('triggerState').textContent = active ? 'ACTIVO' : 'PAUSADO';
  el('triggerDot').className = `dot ${active ? 'dot-green' : 'dot-red'}`;
  const button = el('btnTrigger');
  if (button) button.textContent = active ? 'PAUSAR TRIGGER' : 'ACTIVAR TRIGGER';

  const modeButton = el('btnAutoMode');
  if (modeButton) {
    const auto = state.autoMode === true;
    modeButton.textContent = auto ? 'MODO: AUTO' : 'MODO: MANUAL';
    modeButton.classList.toggle('auto', auto);
    modeButton.title = auto
      ? 'AUTO: el backend aprueba solo los paquetes seguros'
      : 'MANUAL: todo espera aprobación humana';
  }

  const ngrokButton = el('btnNgrokUrl');
  if (ngrokButton) {
    const ngrokUrl = state.config?.ngrokUrl || '';
    ngrokButton.hidden = !ngrokUrl;
    const label = el('ngrokUrlText');
    if (label) label.textContent = ngrokUrl || '—';
    ngrokButton.title = ngrokUrl ? `Copiar enlace remoto: ${ngrokUrl}` : '';
  }
}

function renderAll() {
  renderStatus();
  renderSessions();
  renderQueue();
  renderInspector();
  renderDiscovered();
  if (state.viewMode === 'office') {
    office.sync();
    office.draw();
    renderOfficeInspector();
  }
}

function wireTopbar() {
  el('btnReload').addEventListener('click', async () => {
    try {
      await loadAll();
      showToast('Datos recargados desde la API');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  el('btnTrigger').addEventListener('click', async () => {
    try {
      const data = await api('/api/trigger/toggle', { method: 'POST', body: {} });
      state.triggerActive = data.active !== false;
      renderStatus();
      showToast(state.triggerActive ? 'Trigger Gmail ACTIVADO' : 'Trigger Gmail PAUSADO');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  el('btnAutoMode').addEventListener('click', async () => {
    try {
      const data = await api('/api/auto-mode/toggle', { method: 'POST', body: {} });
      state.autoMode = data.active === true;
      renderStatus();
      showToast(state.autoMode
        ? 'MODO AUTO: el backend aprueba y despacha sin navegador'
        : 'MODO MANUAL: todo pasa por la aduana humana');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  el('btnNgrokUrl')?.addEventListener('click', async () => {
    const url = state.config?.ngrokUrl;
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      showToast(`Enlace ngrok copiado: ${url}`);
    } catch {
      showToast(`Enlace ngrok: ${url}`);
    }
  });

  document.querySelectorAll('#statusTabs .tab-btn').forEach((button) => {
    button.addEventListener('click', () => {
      syncTabs('#statusTabs', 'data-status', button.getAttribute('data-status'));
      state.statusTab = button.getAttribute('data-status');
      ctx.renderAll();
    });
  });
  document.querySelectorAll('#dirFilters .tab-btn').forEach((button) => {
    button.addEventListener('click', () => {
      syncTabs('#dirFilters', 'data-dir', button.getAttribute('data-dir'));
      state.dirFilter = button.getAttribute('data-dir');
      ctx.renderAll();
    });
  });
  document.querySelectorAll('#kindFilters .tab-btn').forEach((button) => {
    button.addEventListener('click', () => {
      syncTabs('#kindFilters', 'data-kind', button.getAttribute('data-kind'));
      state.kindFilter = button.getAttribute('data-kind');
      ctx.renderAll();
    });
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    el('sessionModal').classList.remove('open');
    el('attachModal').classList.remove('open');
    el('discoveredModal').classList.remove('open');
    el('paneModal').classList.remove('open');
  });
}

Object.assign(ctx, {
  office,
  renderAll,
  renderStatus,
  renderSessions,
  renderQueue,
  renderInspector,
  renderOfficeInspector,
  setViewMode,
});

wireTopbar();
wireLayout();
wireSessions();
wireQueue();
wireInspector();
wirePane();
wireSessionModal();
wireOffice();
initSessionModal();
renderAll();

loadAll()
  .then(() => connectWs())
  .catch((err) => {
    showToast(`No se pudo cargar la aduana: ${err.message}`, true);
    connectWs();
  });

// PWA: el service worker no cachea, solo permite instalar la app independiente.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
