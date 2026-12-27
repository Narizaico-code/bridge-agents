'use strict';

import { randomUUID } from 'node:crypto';

export function failValidation(res, errors) {
  res.status(400).json({
    success: false,
    message: 'Errores de validación',
    errors,
    traceId: randomUUID(),
    timestamp: new Date().toISOString(),
  });
}

export function validateBody(collect) {
  return (req, res, next) => {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    req.body = body;
    const errors = collect(body, req);
    if (errors.length) return failValidation(res, errors);
    next();
  };
}
