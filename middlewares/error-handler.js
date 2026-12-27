'use strict';

import { randomUUID } from 'node:crypto';

export const notFound = (req, res) => {
  res.status(404).json({
    success: false,
    message: `Ruta ${req.originalUrl} no encontrada`,
    traceId: randomUUID(),
    timestamp: new Date().toISOString(),
  });
};

export const errorHandler = (err, _req, res, _next) => {
  const traceId = err.traceId || randomUUID();
  const timestamp = new Date().toISOString();
  const status = err.type === 'entity.parse.failed' ? 400 : err.status || 500;
  const message = status === 400 && err.type === 'entity.parse.failed'
    ? 'JSON inválido'
    : status >= 500
      ? 'Error interno del servidor'
      : err.message || 'Error del servidor';

  if (status >= 500) console.error('Error:', err);

  res.status(status).json({ success: false, message, traceId, timestamp });
};
