import { escapeHtml } from './shared.js';

// P3-09 · Bloque visible del paquete Neon ↔ Neon en la Aduana: origen,
// destino, archivo de entrega y asunto exacto del ping de Gmail.
export function relayPanelHtml(message, editable) {
  const origin = message.project || '(sin proyecto)';
  const target = message.targetProject || '(sin destino)';
  const stem = String(message.id || '').replace(/^relay-/i, '');
  const relayFile = `MSG-RELAY-${stem}.json`;
  const targetCell = editable
    ? `<input type="text" class="note-input" id="relayTargetInput" value="${escapeHtml(target)}"
         placeholder="slug destino (minúsculas, números y guiones)" />`
    : `<strong>${escapeHtml(target)}</strong>`;
  return `<div>
    <div class="field-label"><span>Paquete Neon ↔ Neon (neon.relay)</span><span class="tag tag-purple">RELAY</span></div>
    <table class="kv-table">
      <tr><td>Origen</td><td><strong>${escapeHtml(origin)}</strong></td></tr>
      <tr><td>Destino</td><td>${targetCell}</td></tr>
      <tr><td>Archivo de entrega</td><td><strong>bridge/${escapeHtml(target)}/inbox/${escapeHtml(relayFile)}</strong></td></tr>
      <tr><td>Ping Gmail</td><td><strong>[BRIDGE-NEON] ${escapeHtml(target)}/${escapeHtml(relayFile)}</strong></td></tr>
    </table>
    <div class="helper-note">APROBAR escribe el paquete en el inbox del proyecto destino y dispara el ping si el trigger está activo. EDITAR guarda cuerpo, adjuntos y destino. DEVOLVER escribe RET-&lt;id&gt;.json en el inbox del proyecto origen.</div>
  </div>`;
}
