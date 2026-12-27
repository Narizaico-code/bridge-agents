// Utilidades compartidas de la Aduana 90°.
export const TOOLS = ['OpenCode Go', 'Grok Build', 'Claude Code', 'Antigravity CLI', 'Cursor', 'Gemini Neon', 'OpenCode', 'Gemini'];
export const ROLES = ['ORQUESTADOR', 'JEFE', 'EXTRA', 'EJECUTOR', 'JUEZ'];
export const PHASES = ['P0', 'P1', 'P2'];
export const STATES = ['idle', 'waiting', 'working', 'orchestrating'];
export const ANIMALS = ['cat', 'fox', 'frog', 'owl', 'dog', 'bot'];
export const ROLE_TAG = {
  ORQUESTADOR: 'tag-blue',
  JEFE: 'tag-purple',
  EXTRA: 'tag-red',
  EJECUTOR: 'tag-green',
  JUEZ: 'tag-yellow',
};
export const STATUS_TAG = {
  pending: 'tag-yellow',
  approved: 'tag-green',
  returned: 'tag-blue',
  rejected: 'tag-red',
};
export const OTHER = '__OTRO__';

export const el = (id) => document.getElementById(id);

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function showToast(text, isError = false) {
  const node = el('toast');
  node.textContent = text;
  node.classList.toggle('error', isError);
  node.style.display = 'block';
  clearTimeout(node._timer);
  node._timer = setTimeout(() => {
    node.style.display = 'none';
  }, 3600);
}

export function upsert(list, item) {
  const index = list.findIndex((entry) => entry.id === item.id);
  if (index >= 0) list[index] = item;
  else list.push(item);
  return list;
}

export function kindOf(message) {
  if (message.kind === 'session.spawn' || message.kind === 'cmd.run' || message.kind === 'neon.relay') {
    return message.kind;
  }
  return 'message.send';
}

export function involves(message, sessionId) {
  return message.from === sessionId || message.to === sessionId;
}

export function clockOf(message) {
  if (message.time) return message.time;
  if (!message.createdAt) return '--:--';
  const date = new Date(message.createdAt);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function titleOf(message) {
  if (message.title && message.title.trim()) return message.title;
  if (kindOf(message) === 'session.spawn') {
    const spawn = message.spawn || {};
    return `ORDEN DE SESIÓN · ${spawn.model || spawn.tool || 'SIN MODELO'}`;
  }
  if (kindOf(message) === 'cmd.run') {
    const cmd = message.cmd || {};
    return `TERMINAL · ${cmd.command || '(sin comando)'}`;
  }
  if (kindOf(message) === 'neon.relay') {
    return `RELAY · ${message.project || '?'} → ${message.targetProject || '?'}`;
  }
  return '(sin título)';
}

export function routeOf(message) {
  if (kindOf(message) === 'neon.relay') {
    return `${message.project || '—'} → ${message.targetProject || '—'}`;
  }
  const to = message.to && message.to.trim() ? message.to : '(NUEVA SESIÓN)';
  return `${message.from || '—'} → ${to}`;
}

export function buildLaunchCmd(tool, modelId, effort, initialPrompt = '') {
  const cleanModel = String(modelId || '').trim();
  const cleanEffort = String(effort || '').trim();
  // Claude Code recibe el prompt como posicional interactivo, igual que en
  // buildLaunchCommand() del backend (sin -p).
  const prompt = String(initialPrompt || '').replace(/[\r\n]+/g, ' ').trim();
  const effortFlag = cleanEffort ? ` --effort ${cleanEffort}` : '';
  if (tool === 'OpenCode Go' || tool === 'OpenCode') {
    const modelArg = cleanEffort ? `${cleanModel}#${cleanEffort}` : cleanModel;
    return `opencode mini --model ${modelArg}`;
  }
  if (tool === 'Grok Build') return `grok --model ${cleanModel}${effortFlag}`;
  if (tool === 'Claude Code') return `claude --model ${cleanModel}${effortFlag}${prompt ? ` ${prompt}` : ''}`;
  if (tool === 'Antigravity CLI') {
    return `agy --model ${cleanModel}${effortFlag} --dangerously-skip-permissions${prompt ? ` -i "${prompt}"` : ''}`;
  }
  if (tool === 'Cursor') {
    return `cursor-agent --model ${cleanModel} --force${prompt ? ` "${prompt}"` : ''}`;
  }
  if (tool === 'Gemini Neon' || tool === 'Gemini') return '# Sesión nube Gemini Neon (Drive + Gmail, no abre WezTerm)';
  return `# Sesión ${tool} (${cleanModel}) enlazada por Drive + Gmail`;
}

export function focusInside(node) {
  return Boolean(node) && node.contains(document.activeElement);
}

export function fillSelect(node, values, selected) {
  node.innerHTML = values
    .map((value) => `<option value="${escapeHtml(value)}" ${value === selected ? 'selected' : ''}>${escapeHtml(value)}</option>`)
    .join('');
}

export function syncTabs(selector, attribute, value) {
  document.querySelectorAll(`${selector} .tab-btn`).forEach((button) => {
    button.classList.toggle('active', button.getAttribute(attribute) === value);
  });
}
