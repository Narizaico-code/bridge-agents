// Conmutación de vista para media pantalla (≤1200px) y pestañas (≤820px).
// El CSS decide qué se ve según el ancho; aquí solo se cambia data-view.
import { ctx } from './context.js';
import { el } from './shared.js';
import { state } from './state.js';

const SPLIT_QUERY = '(max-width: 1200px)';
const TABS_QUERY = '(max-width: 820px)';

let view = 'split';

function queries() {
  return {
    split: window.matchMedia(SPLIT_QUERY).matches,
    tabs: window.matchMedia(TABS_QUERY).matches,
  };
}

function applyView(next) {
  view = next;
  const workspace = el('aduanaView');
  if (workspace) workspace.setAttribute('data-view', next);
  document.querySelectorAll('.viewbar [data-view]').forEach((button) => {
    button.classList.toggle('active', button.getAttribute('data-view') === next);
  });
}

// Al cambiar de ancho se normaliza: en pestañas siempre hay una sola columna,
// en media pantalla mandan los 2 paneles y en ancho completo las 3 columnas.
function normalize() {
  const { split, tabs } = queries();
  if (tabs) {
    if (view === 'split') applyView('queue');
    return;
  }
  if (!split || view === 'queue' || view === 'inspector') applyView('split');
}

export function setSessionsBadge(count) {
  document.querySelectorAll('[data-sessions-badge]').forEach((node) => {
    node.textContent = `SESIONES (${count})`;
  });
}

function wireViewbar() {
  document.querySelectorAll('.viewbar [data-view]').forEach((button) => {
    button.addEventListener('click', () => {
      const next = button.getAttribute('data-view');
      const { tabs } = queries();
      // En media pantalla el drawer de sesiones se cierra al volver a tocarlo.
      if (!tabs && next === view && next === 'sessions') applyView('split');
      else applyView(next);
    });
  });

  const close = () => applyView('split');
  el('sessionsBackdrop')?.addEventListener('click', close);
  el('btnCloseSessions')?.addEventListener('click', close);

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    const { tabs } = queries();
    if (!tabs && view === 'sessions') applyView('split');
  });

  for (const query of [SPLIT_QUERY, TABS_QUERY]) {
    window.matchMedia(query).addEventListener('change', normalize);
  }
}

// En pestañas, tocar una fila lleva a la columna siguiente útil.
function wireTabFollow() {
  el('queueList')?.addEventListener('click', (event) => {
    if (!queries().tabs || !event.target.closest('.queue-row')) return;
    applyView('inspector');
  });
  el('sessionsList')?.addEventListener('click', (event) => {
    if (!queries().tabs || !event.target.closest('.session-row')) return;
    applyView('queue');
  });
}

function wirePhaseFilter() {
  const select = el('phaseSelect');
  const buttons = [...document.querySelectorAll('.top-btn[data-phase]')];
  const setPhase = (value) => {
    state.phaseFilter = value;
    buttons.forEach((button) => {
      button.classList.toggle('active', button.getAttribute('data-phase') === value);
    });
    if (select) select.value = value;
    ctx.renderAll();
  };
  buttons.forEach((button) => {
    button.addEventListener('click', () => setPhase(button.getAttribute('data-phase')));
  });
  select?.addEventListener('change', () => setPhase(select.value));
}

export function wireLayout() {
  wireViewbar();
  wireTabFollow();
  wirePhaseFilter();
  normalize();
}
