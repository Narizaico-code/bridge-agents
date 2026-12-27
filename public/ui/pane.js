// P3-08 · Inspector de pane WezTerm en vivo desde la aduana.
// Panel monocromático brutalista: texto plano, sin adornos ni radios.
import { api } from './api.js';
import { el, showToast } from './shared.js';

let currentId = null;
let arrowRefreshTimer = null;
const ARROW_ACTIONS = ['up', 'down', 'left', 'right', 'esc'];

export async function refreshPane() {
  if (!currentId) return;
  const box = el('paneText');
  box.textContent = 'Leyendo pane…';
  try {
    const data = await api(`/api/sessions/${encodeURIComponent(currentId)}/pane?lines=35`);
    box.textContent = data.ok ? data.text || '(pane sin texto)' : `ERROR: ${data.error}`;
    el('paneStatus').textContent = data.ok
      ? `PANE ${data.paneId} · ${data.lines} líneas · ${data.fetchedAt}`
      : `SIN PANE · ${data.error}`;
  } catch (err) {
    box.textContent = `ERROR: ${err.message}`;
    el('paneStatus').textContent = 'ERROR AL LEER EL PANE';
  }
}

export async function sendPaneInput(payload) {
  if (!currentId) return;
  try {
    const data = await api(`/api/sessions/${encodeURIComponent(currentId)}/pane/input`, {
      method: 'POST',
      body: payload,
    });
    showToast(data.ok ? `PANE ${data.action} enviado` : data.error, data.ok !== true);
  } catch (err) {
    showToast(err.message, true);
  }
  refreshPane();
  if (ARROW_ACTIONS.includes(payload.action)) {
    if (arrowRefreshTimer) clearTimeout(arrowRefreshTimer);
    arrowRefreshTimer = setTimeout(() => {
      arrowRefreshTimer = null;
      refreshPane();
    }, 350);
  }
}

export function openPane(sessionId) {
  currentId = sessionId;
  el('paneSessionId').textContent = sessionId;
  el('paneInput').value = '';
  el('paneModal').classList.add('open');
  refreshPane();
}

export function wirePane() {
  el('btnClosePane').addEventListener('click', () => el('paneModal').classList.remove('open'));
  el('btnPaneRefresh').addEventListener('click', () => refreshPane());
  document.querySelectorAll('#paneModal [data-pane-action]').forEach((button) => {
    button.addEventListener('click', () =>
      sendPaneInput({ action: button.getAttribute('data-pane-action') }),
    );
  });
  el('btnPaneSend').addEventListener('click', () => {
    const text = el('paneInput').value;
    if (!text.trim()) {
      showToast('Escribe texto corto para el pane', true);
      return;
    }
    el('paneInput').value = '';
    sendPaneInput({ text, submit: true });
  });
  el('paneInput').addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    el('btnPaneSend').click();
  });
}
