'use strict';

import { Router } from 'express';
import { validateCreateMessage, validatePatchMessage } from '../../middlewares/message-validators.js';
import {
  approveMessage,
  createMessage,
  listMessages,
  patchMessage,
  rejectMessage,
  retryMessage,
  returnMessage,
} from './message.controller.js';

export function messageRoutes(deps) {
  const router = Router();
  router.get('/', (req, res, next) => {
    listMessages(deps, req, res).catch(next);
  });
  router.post('/', validateCreateMessage, (req, res, next) => {
    createMessage(deps, req, res).catch(next);
  });
  router.patch('/:id', validatePatchMessage, (req, res, next) => {
    patchMessage(deps, req, res).catch(next);
  });
  router.post('/:id/approve', (req, res, next) => {
    approveMessage(deps, req, res).catch(next);
  });
  router.post('/:id/return', (req, res, next) => {
    returnMessage(deps, req, res).catch(next);
  });
  router.post('/:id/reject', (req, res, next) => {
    rejectMessage(deps, req, res).catch(next);
  });
  router.post('/:id/retry', (req, res, next) => {
    retryMessage(deps, req, res).catch(next);
  });
  return router;
}
