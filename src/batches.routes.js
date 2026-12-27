'use strict';

import { Router } from 'express';
import { httpError } from '../helpers/safe-path.js';
import { repingBatch } from './batches.js';

// P3-11: reintento manual del ping de un lote (p. ej. tras un SMTP caído).
export function batchRoutes(deps) {
  const router = Router();
  router.post('/:id/reping', (req, res, next) => {
    repingBatch(deps, req.params.id)
      .then((result) => {
        if (!result) throw httpError(404, 'Lote no encontrado');
        if (result.open) throw httpError(409, result.error || 'El lote sigue abierto');
        if (result.busy) throw httpError(409, result.error || 'El lote ya se está volcando');
        const delivered = result.status === 'flushed';
        res.json({
          success: true,
          message: delivered
            ? 'Ping de lote reenviado y manifiesto escrito'
            : 'Ping o manifiesto falló; el lote queda flush-pending para el próximo barrido',
          data: { batch: result },
        });
      })
      .catch(next);
  });
  return router;
}
