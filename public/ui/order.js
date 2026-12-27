// Orden único de la cola de la aduana: el mensaje recién tocado va arriba.
// Se usa updatedAt (marca de cada aprobación, devolución, rechazo o edición) y
// cae a createdAt cuando el registro todavía no tiene updatedAt.
export function messageTime(message) {
  const updated = Date.parse(message?.updatedAt || '');
  if (Number.isFinite(updated)) return updated;
  const created = Date.parse(message?.createdAt || '');
  return Number.isFinite(created) ? created : 0;
}

export function newestFirst(a, b) {
  return messageTime(b) - messageTime(a);
}

export function sortNewestFirst(messages) {
  return [...(Array.isArray(messages) ? messages : [])].sort(newestFirst);
}
