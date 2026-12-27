// Puente mutable que arma app.js para evitar imports circulares entre vistas.
export const ctx = {
  office: null,
  renderAll() {},
  renderStatus() {},
  renderSessions() {},
  renderQueue() {},
  renderInspector() {},
  renderOfficeInspector() {},
  setViewMode() {},
};
