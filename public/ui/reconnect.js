// Política de borradores al reconectar: el refresco del servidor no debe
// borrar lo que el humano está escribiendo si su mensaje sigue pendiente.
function hasUnsavedChanges(draft, message) {
  if (draft.dirty === true) return true;
  if (draft.dirty === false) return false;
  return draft.body !== message.body || draft.note !== message.note;
}

export function settleDraftAfterReconnect(state, message) {
  const draft = state.draft;
  const keep = Boolean(
    message &&
      message.status === 'pending' &&
      draft &&
      draft.id === message.id &&
      hasUnsavedChanges(draft, message),
  );
  if (!keep) state.draft = null;
  return keep;
}
