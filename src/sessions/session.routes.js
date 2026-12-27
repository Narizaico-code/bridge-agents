'use strict';

import { Router } from 'express';
import { validateCreateSession, validatePatchSession } from '../../middlewares/session-validators.js';
import { archiveSession, createSession, listSessions, patchSession } from './session.controller.js';
import { readSessionPane, sendSessionPaneInput } from './pane.controller.js';

export function sessionRoutes(deps) {
  const router = Router();
  router.get('/', (req, res, next) => {
    listSessions(deps, req, res).catch(next);
  });
  router.post('/', validateCreateSession, (req, res, next) => {
    createSession(deps, req, res).catch(next);
  });
  router.patch('/:id', validatePatchSession, (req, res, next) => {
    patchSession(deps, req, res).catch(next);
  });
  router.post('/:id/archive', (req, res, next) => {
    archiveSession(deps, req, res).catch(next);
  });
  router.get('/:id/pane', (req, res, next) => {
    readSessionPane(deps, req, res).catch(next);
  });
  router.post('/:id/pane/input', (req, res, next) => {
    sendSessionPaneInput(deps, req, res).catch(next);
  });
  return router;
}
