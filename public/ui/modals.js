import { ctx } from './context.js';
import { api } from './api.js';
import {
  ANIMALS,
  OTHER,
  PHASES,
  ROLES,
  STATES,
  TOOLS,
  buildLaunchCmd,
  el,
  escapeHtml,
  fillSelect,
  showToast,
  upsert,
} from './shared.js';
import { modelOptions, state } from './state.js';
import { fillEffortSelect } from './effort.js';

function currentModalModel() {
  const select = el('newSessModel');
  if (select.value === OTHER) return el('newSessModelCustom').value.trim();
  return select.value;
}

function syncEffortSelect(reset) {
  const current = reset ? undefined : el('newSessEffort').value;
  fillEffortSelect(el('newSessEffort'), el('newSessTool').value, currentModalModel(), current);
}

export function populateModelSelect() {
  const tool = el('newSessTool').value;
  const select = el('newSessModel');
  const options = modelOptions(tool, '');
  const usable = options.filter((option) => option.value !== '');
  select.innerHTML = usable
    .map((option) => `<option value="${escapeHtml(option.value)}">${escapeHtml(option.label)}</option>`)
    .join('');
  if (usable.length === 0) select.innerHTML = `<option value="${OTHER}" selected>OTRO (ESCRIBIR MODEL ID)</option>`;
  syncEffortSelect(true);
  updateCmdPreview();
}

function updateCmdPreview() {
  const tool = el('newSessTool').value;
  const select = el('newSessModel');
  const custom = el('customModelWrap');
  custom.classList.toggle('open', select.value === OTHER);
  const model = currentModalModel();
  el('cmdPreview').textContent = buildLaunchCmd(tool, model || 'SIN-MODELO', el('newSessEffort').value);
}

async function createSession() {
  const id = el('newSessId').value.trim().toUpperCase();
  if (!id) {
    showToast('Escribe un ID para la sesión', true);
    return;
  }
  const model = currentModalModel();
  if (!model) {
    showToast('Elige o escribe un Model ID exacto de CLI', true);
    return;
  }
  const payload = {
    id,
    tool: el('newSessTool').value,
    model,
    effort: el('newSessEffort').value,
    role: el('newSessRole').value,
    phase: el('newSessPhase').value,
    repo: el('newSessRepo').value.trim(),
    terminal: el('newSessTerminal').value.trim(),
    animal: el('newSessAnimal').value,
    state: el('newSessState').value,
    activity: el('newSessActivity').value.trim() || `Arrancado con ${model}`,
  };
  if (!payload.repo) {
    showToast('Indica la ruta del repositorio', true);
    return;
  }
  try {
    const data = await api('/api/sessions', { method: 'POST', body: payload });
    upsert(state.sessions, data.session);
    state.officeSelectedId = data.session.id;
    el('newSessId').value = '';
    el('newSessActivity').value = '';
    el('sessionModal').classList.remove('open');
    showToast(`Sesión ${id} registrada (${model})`);
  } catch (err) {
    showToast(err.message, true);
  }
  ctx.renderAll();
}

export function initSessionModal() {
  fillSelect(el('newSessTool'), TOOLS, 'OpenCode Go');
  fillSelect(el('newSessRole'), ROLES, 'EJECUTOR');
  fillSelect(el('newSessAnimal'), ANIMALS, 'cat');
  fillSelect(el('newSessPhase'), PHASES, state.phaseFilter === 'ALL' ? 'P0' : state.phaseFilter);
  fillSelect(el('newSessState'), STATES, 'waiting');
  el('newSessRepo').value = '';
  populateModelSelect();
}

export function wireSessionModal() {
  el('btnNewSession').addEventListener('click', () => {
    populateModelSelect();
    el('sessionModal').classList.add('open');
  });
  el('newSessTool').addEventListener('change', populateModelSelect);
  el('newSessModel').addEventListener('change', () => {
    syncEffortSelect(true);
    updateCmdPreview();
  });
  el('newSessEffort').addEventListener('change', updateCmdPreview);
  el('newSessModelCustom').addEventListener('input', () => {
    syncEffortSelect(true);
    updateCmdPreview();
  });
  el('btnCloseModal').addEventListener('click', () => el('sessionModal').classList.remove('open'));
  el('btnCreateSession').addEventListener('click', createSession);
}
