'use strict';

// Búsqueda y filtrado del historial de la aduana. El texto se compara en
// minúsculas contra los campos visibles y las rutas de los adjuntos.
const TEXT_FIELDS = ['id', 'title', 'body', 'from', 'to', 'note', 'project', 'targetProject'];

export function searchableText(message) {
  if (!message || typeof message !== 'object') return '';
  const parts = [];
  for (const field of TEXT_FIELDS) {
    if (typeof message[field] === 'string') parts.push(message[field]);
  }
  const attachments = Array.isArray(message.attachments) ? message.attachments : [];
  for (const attachment of attachments) {
    if (attachment && typeof attachment.path === 'string') parts.push(attachment.path);
  }
  return parts.join('\n').toLowerCase();
}

export function filterMessages(messages, { q = '', kind = '' } = {}) {
  const needle = typeof q === 'string' ? q.trim().toLowerCase() : '';
  const wantedKind = typeof kind === 'string' ? kind.trim() : '';
  return (Array.isArray(messages) ? messages : []).filter((message) => {
    if (!message || typeof message !== 'object') return false;
    if (wantedKind && message.kind !== wantedKind) return false;
    if (!needle) return true;
    return searchableText(message).includes(needle);
  });
}
