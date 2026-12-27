import { ctx } from './context.js';
import { api } from './api.js';
import {
  el,
  escapeHtml,
  focusInside,
  kindOf,
  showToast,
} from './shared.js';
import {
  ensureDraft,
  inspectorBody,
  selectedMessage,
  state,
  upsertMessage,
} from './state.js';
import { effortLabel, effortOptionsHtml } from './effort.js';
import { relayPanelHtml } from './relay.js';

function markDirty() {
  const draft = state.draft;
  if (!draft) return;
  draft.dirty = true;
  const flag = el('draftFlag');
  if (flag) flag.style.display = 'inline-block';
  const save = el('btnSaveDraft');
  if (save) save.disabled = false;
}

function spawnTable(spawn, editable = false) {
  const effort = String(spawn.effort || '').trim();
  const effortCell = editable
    ? `<select id="spawnEffortSelect" aria-label="Effort de la orden">${effortOptionsHtml(spawn.tool, spawn.model, effort)}</select>`
    : escapeHtml(effortLabel(effort));
  const rows = [
    ['Motor', spawn.tool || '—'],
    ['Model ID', spawn.model || 'SIN MODELO'],
    ['Rol', spawn.role || '—'],
    ['Fase', spawn.phase || '—'],
    ['Repo', spawn.repo || '—'],
    ['Animal', spawn.animal || '—'],
    ['Prompt inicial', spawn.initialPrompt || '—'],
  ];
  const [motor, model, ...rest] = rows;
  const generic = (row) => `<tr><td>${row[0]}</td><td>${escapeHtml(row[1])}</td></tr>`;
  return `<table class="kv-table">${generic(motor)}${generic(model)}
    <tr><td>Effort</td><td>${effortCell}</td></tr>${rest.map(generic).join('')}</table>`;
}

export function renderInspectorChrome() {
  const message = selectedMessage();
  el('inspectorId').textContent = message ? `${message.id} · ${String(message.status).toUpperCase()}` : '—';
  const count = el('bodyCount');
  const draftBody = state.draft && message && state.draft.id === message.id ? state.draft.body : null;
  if (count) count.textContent = `${(draftBody ?? message?.body ?? '').length} chars`;
}

export function renderInspector() {
  const message = selectedMessage();
  if (!message) {
    el('inspectorId').textContent = '—';
    inspectorBody.innerHTML =
      '<div class="empty-state">Selecciona un mensaje de la cola para revisar texto, adjuntos y destino.</div>';
    return;
  }

  const editable = message.status === 'pending';
  const draft = editable ? ensureDraft(message) : null;
  const attachments = editable ? draft.attachments : message.attachments || [];
  const body = editable ? draft.body : message.body || '';
  const note = editable ? draft.note : message.note || '';
  const writeToRepoFirst = editable ? draft.writeToRepoFirst : message.writeToRepoFirst === true;
  if (state.selectedAttachIdx > attachments.length - 1) state.selectedAttachIdx = Math.max(0, attachments.length - 1);
  const activeAttachment = attachments[state.selectedAttachIdx] || null;
  const kind = kindOf(message);
  const kindLabel = { 'message.send': 'MESSAGE.SEND', 'session.spawn': 'SESSION.SPAWN', 'cmd.run': 'TERMINAL', 'neon.relay': 'NEON.RELAY' }[kind];
  const kindTag = { 'message.send': 'tag-white', 'session.spawn': 'tag-black', 'cmd.run': 'tag-red', 'neon.relay': 'tag-purple' }[kind];
  const cmd = editable ? draft.cmd : message.cmd;
  const spawn = editable ? draft.spawn : message.spawn;
  const busyAction =
    state.pendingAction && state.pendingAction.id === message.id ? state.pendingAction.action : '';
  const busyDisabled = busyAction ? 'disabled' : '';
  const busyLabel = (action, label) => (busyAction === action ? 'PROCESANDO...' : label);
  const retryable = message.status === 'approved' && message.dispatch?.ok === false;
  const dirTag =
    message.dir === 'out'
      ? '<span class="tag tag-purple">AGENTE LOCAL → NEON</span>'
      : '<span class="tag tag-blue">NEON → AGENTE LOCAL</span>';
  const disabled = editable ? '' : 'disabled';

  const delivery = message.delivery
    ? `<div class="helper-note"><strong>Despacho:</strong> canal ${escapeHtml(message.delivery.channel)} ·
       entregado: ${message.delivery.delivered ? 'SÍ' : 'NO'} ·
       ${escapeHtml(message.delivery.reason || '')} ·
       archivos escritos: ${message.delivery.filesWritten ?? 0}</div>`
    : '';
  const cmdDelivery = message.delivery?.cmd
    ? `<div class="cmd-result">
         <div class="field-label"><span>SALIDA DE TERMINAL</span><span>EXIT ${escapeHtml(message.delivery.cmd.exitCode)}</span></div>
         <pre class="cmd-output">${escapeHtml(message.delivery.cmd.stdout || message.delivery.cmd.stderr || '(sin salida)')}</pre>
       </div>`
    : '';

  inspectorBody.innerHTML = `
    <div class="route-banner">
      <div>
        ${dirTag}
        <span class="tag tag-black">${escapeHtml(message.phase)}</span>
        <span class="tag ${kindTag}">${kindLabel}</span>
        ${message.autoApproved ? '<span class="tag tag-red">AUTO</span>' : ''}
      </div>
      <div><strong>${escapeHtml(message.from || '—')}</strong> → <strong>${escapeHtml(message.to || '(NUEVA SESIÓN)')}</strong></div>
    </div>

    ${
      editable
        ? ''
        : `<div class="status-banner ${escapeHtml(message.status)}">ESTADO: ${escapeHtml(message.status)}${
            message.note ? ` · NOTA: ${escapeHtml(message.note)}` : ''
          }</div>`
    }
    ${
      retryable
        ? `<div class="retry-box">
             <div class="helper-note"><strong>Último despacho falló:</strong> ${escapeHtml(
               message.dispatch.error || message.dispatch.reason || 'sin detalle',
             )}</div>
             <button type="button" class="btn-retry" data-action="retry" ${busyDisabled}>${busyLabel('retry', 'REINTENTAR')}</button>
           </div>`
        : ''
    }
    ${delivery}
    ${cmdDelivery}

    ${
      kind === 'cmd.run'
        ? `<div>
             <div class="field-label"><span>Orden de terminal (cmd.run)</span><span class="tag tag-red">TERMINAL</span></div>
             <label class="field-label" for="cmdCwdInput">CWD (carpeta de trabajo)</label>
             <input type="text" class="note-input" id="cmdCwdInput" value="${escapeHtml(cmd?.cwd || '')}" ${disabled}
               placeholder="C:\\Users\\<usuario>\\Proyectos\\mi-repo" />
             <label class="field-label" for="cmdCommandInput">COMANDO POWERSHELL</label>
             <textarea class="attach-preview" id="cmdCommandInput" ${disabled}
               placeholder="git status --short">${escapeHtml(cmd?.command || '')}</textarea>
             <div class="helper-note">Al aprobar se ejecuta <strong>powershell.exe -NoProfile -Command &lt;comando&gt;</strong> en el cwd. Sin elevación de administrador.</div>
           </div>`
        : ''
    }

    ${
      kind === 'session.spawn'
        ? `<div>
             <div class="field-label"><span>Orden de crear sesión (session.spawn)</span><span>${editable ? 'EDITABLE · EFFORT' : 'SOLO LECTURA'}</span></div>
             ${spawnTable(spawn || {}, editable)}
             <div class="helper-note">Al aprobar, el puente ejecuta <strong>wezterm cli spawn --cwd &lt;repo&gt; -- &lt;cmd&gt;</strong>, registra la sesión habilitada y envía el prompt inicial.</div>
           </div>`
        : ''
    }

    ${kind === 'neon.relay' ? relayPanelHtml(message, editable) : ''}

    <div>
      <div class="field-label">
        <span>Cuerpo del mensaje (editable antes de despachar)</span>
        <span id="bodyCount">${body.length} chars</span>
      </div>
      <textarea class="msg-editor" id="msgBodyInput" ${disabled}>${escapeHtml(body)}</textarea>
    </div>

    <div>
      <div class="field-label">
        <span>Adjuntos de texto en el paquete JSON</span>
        ${editable ? '<button type="button" class="btn-small" data-action="add-attach">+ AGREGAR ADJUNTO</button>' : ''}
      </div>
      <table class="attach-table">
        <thead>
          <tr>
            <th style="width:64px;">ENVIAR</th>
            <th>RUTA DEL DOCUMENTO</th>
            <th style="width:90px;">ACCIÓN</th>
          </tr>
        </thead>
        <tbody>
          ${
            attachments.length === 0
              ? '<tr><td colspan="3">Sin adjuntos.</td></tr>'
              : attachments
                  .map(
                    (item, index) => `
                  <tr class="${index === state.selectedAttachIdx ? 'selected-row' : ''}">
                    <td><input type="checkbox" data-att-check="${index}" ${item.included !== false ? 'checked' : ''} ${disabled} /></td>
                    <td><strong>${escapeHtml(item.path)}</strong></td>
                    <td><button type="button" class="btn-small" data-action="view-attach" data-idx="${index}">VER/EDITAR</button></td>
                  </tr>`,
                  )
                  .join('')
          }
        </tbody>
      </table>
    </div>

    ${
      activeAttachment
        ? `<div>
             <div class="field-label">
               <span>Contenido de: ${escapeHtml(activeAttachment.path)}</span>
               <span>${activeAttachment.included !== false ? 'INCLUIDO EN ENVÍO' : 'EXCLUIDO'}</span>
             </div>
             <textarea class="attach-preview" id="attachContentInput" data-attach-idx="${state.selectedAttachIdx}" ${disabled}>${escapeHtml(activeAttachment.content)}</textarea>
           </div>`
        : ''
    }

    <label class="check-row">
      <input type="checkbox" id="chkWriteRepo" ${writeToRepoFirst ? 'checked' : ''} ${disabled} />
      <span><strong>Escribir adjuntos en el repo</strong> y mandar solo el prompt corto a la terminal viva (regla anti-bloating).</span>
    </label>

    <div>
      <div class="field-label">
        <span>Nota humana (se adjunta si devolvés el mensaje o agregás instrucción)</span>
        <span class="draft-flag" id="draftFlag" style="display:${draft?.dirty ? 'inline-block' : 'none'};">CAMBIOS SIN GUARDAR</span>
      </div>
      <input type="text" class="note-input" id="msgNoteInput" value="${escapeHtml(note)}" ${disabled}
        placeholder="Ej. Falta adjuntar el .done o cambia el objetivo al módulo de auth..." />
    </div>

    ${
      editable
        ? `<div class="field-label">
             <span>Guardar en la aduana (PATCH)</span>
             <button type="button" class="btn-small" id="btnSaveDraft" data-action="save" ${draft?.dirty ? '' : 'disabled'}>${kind === 'neon.relay' ? 'EDITAR / GUARDAR CAMBIOS' : 'GUARDAR CAMBIOS'}</button>
           </div>
           <div class="action-bar">
             <button type="button" class="btn-approve" data-action="approve" ${busyDisabled}>${busyLabel('approve', 'APROBAR Y ENVIAR')}</button>
             <button type="button" class="btn-return" data-action="return" ${busyDisabled}>${busyLabel('return', 'DEVOLVER CON NOTA')}</button>
             <button type="button" class="btn-reject" data-action="reject" ${busyDisabled}>${busyLabel('reject', 'RECHAZAR')}</button>
           </div>`
        : ''
    }
  `;

  renderInspectorChrome();
}

export async function saveDraft() {
  const draft = state.draft;
  if (!draft) return false;
  try {
    const data = await api(`/api/messages/${encodeURIComponent(draft.id)}`, {
      method: 'PATCH',
      body: {
        body: draft.body,
        note: draft.note,
        writeToRepoFirst: draft.writeToRepoFirst,
        attachments: draft.attachments,
        cmd: draft.cmd || undefined,
        spawn: draft.spawn || undefined,
        targetProject: draft.targetProject || undefined,
      },
    });
    upsertMessage(data.message);
    state.draft = null;
    showToast(`Cambios guardados en ${draft.id}`);
    ctx.renderAll();
    return true;
  } catch (err) {
    showToast(err.message, true);
    return false;
  }
}

export async function actOnMessage(action) {
  const message = selectedMessage();
  if (!message) return;
  if (state.pendingAction && state.pendingAction.id === message.id) return;
  const note = state.draft ? state.draft.note : message.note || '';

  if (state.draft?.dirty) {
    const saved = await saveDraft();
    if (!saved) return;
  }

  state.pendingAction = { id: message.id, action };
  renderInspector();
  let ok = false;
  try {
    const data = await api(`/api/messages/${encodeURIComponent(message.id)}/${action}`, {
      method: 'POST',
      body: action === 'return' ? { note } : {},
    });
    upsertMessage(data.message);
    state.draft = null;
    ok = true;
    const labels = {
      approve: `APROBADO ${message.id}: ${data.message.delivery ? `canal ${data.message.delivery.channel}` : 'en cola'}`,
      return: `DEVUELTO ${message.id} a ${message.from}${note ? ' con nota humana' : ''}`,
      reject: `RECHAZADO ${message.id} (no salió)`,
      retry: data.dispatch?.ok
        ? `REINTENTADO ${message.id}: entregado${data.dispatch.revived ? ' y sesión revivida' : ''}`
        : `REINTENTADO ${message.id}: volvió a fallar`,
    };
    showToast(labels[action], action === 'retry' && !data.dispatch?.ok);
    if (action === 'approve') {
      try {
        const sessions = await api('/api/sessions?includeDisabled=true&includeArchived=1');
        state.sessions = sessions.sessions || [];
      } catch {
        // la recarga de sesiones es best-effort
      }
    }
  } catch (err) {
    showToast(err.message, true);
  } finally {
    // Si la acción salió bien, el mensaje dejó de estar pending y los botones
    // ya no existen; solo se reactivan cuando la petición falló. REINTENTAR
    // puede volver a fallar y debe quedar habilitado para el siguiente intento.
    if (!ok || action === 'retry') state.pendingAction = null;
    ctx.renderAll();
  }
}

export function wireInspector() {
  inspectorBody.addEventListener('input', (event) => {
    const draft = state.draft;
    if (!draft) return;
    const target = event.target;
    if (target.id === 'msgBodyInput') {
      draft.body = target.value;
      markDirty();
      renderInspectorChrome();
    } else if (target.id === 'msgNoteInput') {
      draft.note = target.value;
      markDirty();
    } else if (target.id === 'cmdCwdInput' || target.id === 'cmdCommandInput') {
      draft.cmd = draft.cmd || { cwd: '', command: '' };
      if (target.id === 'cmdCwdInput') draft.cmd.cwd = target.value;
      else draft.cmd.command = target.value;
      markDirty();
    } else if (target.id === 'spawnEffortSelect') {
      draft.spawn = { ...(draft.spawn || {}), effort: target.value };
      markDirty();
    } else if (target.id === 'relayTargetInput') {
      draft.targetProject = target.value.trim().toLowerCase();
      markDirty();
    } else if (target.id === 'attachContentInput') {
      const index = Number(target.getAttribute('data-attach-idx'));
      if (draft.attachments[index]) {
        draft.attachments[index].content = target.value;
        markDirty();
      }
    }
  });

  inspectorBody.addEventListener('change', (event) => {
    const draft = state.draft;
    if (!draft) return;
    const target = event.target;
    if (target.id === 'chkWriteRepo') {
      draft.writeToRepoFirst = target.checked;
      markDirty();
    } else if (target.hasAttribute('data-att-check')) {
      const index = Number(target.getAttribute('data-att-check'));
      if (draft.attachments[index]) {
        draft.attachments[index].included = target.checked;
        markDirty();
        renderInspector();
      }
    }
  });

  inspectorBody.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const action = button.getAttribute('data-action');
    if (action === 'view-attach') {
      state.selectedAttachIdx = Number(button.getAttribute('data-idx'));
      renderInspector();
    } else if (action === 'add-attach') {
      el('newAttachPath').value = '';
      el('newAttachContent').value = '';
      el('attachModal').classList.add('open');
    } else if (action === 'save') {
      saveDraft();
    } else if (action === 'approve' || action === 'return' || action === 'reject' || action === 'retry') {
      actOnMessage(action);
    }
  });

  el('btnCloseAttach').addEventListener('click', () => el('attachModal').classList.remove('open'));
  el('btnSaveAttach').addEventListener('click', () => {
    const draft = state.draft;
    if (!draft) {
      showToast('Selecciona primero un mensaje pendiente', true);
      return;
    }
    const path = el('newAttachPath').value.trim().replaceAll('\\', '/');
    const content = el('newAttachContent').value;
    if (!path) {
      showToast('Indica la ruta del archivo', true);
      return;
    }
    if (path.startsWith('/') || /^[A-Za-z]:/.test(path) || path.split('/').includes('..')) {
      showToast('La ruta tiene que ser relativa y quedarse dentro del repo', true);
      return;
    }
    draft.attachments.push({ path, content, included: true });
    draft.dirty = true;
    state.selectedAttachIdx = draft.attachments.length - 1;
    el('attachModal').classList.remove('open');
    showToast(`Adjunto ${path} agregado a ${draft.id} (falta GUARDAR CAMBIOS)`);
    renderInspector();
  });
}

// El evento de mensaje usa esta variante para no perder el foco del editor.
export function shouldPreserveInspectorFocus() {
  return Boolean(state.draft?.dirty || focusInside(inspectorBody));
}
