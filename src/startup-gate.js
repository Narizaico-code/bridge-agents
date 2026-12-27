'use strict';

import { projectFromRepo } from '../helpers/project.js';
import { writeStartupAlertFile } from './bridge-results.js';
import { STARTUP_STATE, createStartupVerifier } from './startup-verifier.js';

// P3-05 · Servicio listo para el backend: refleja el bloqueo en sessions.json
// (+ hub/status.json) y, al timeout, escribe RET-startup-*.json en el inbox y
// dispara el ping SMTP inmediato sin pasar por la barrera de lote.
export function createStartupGate(options = {}) {
  const { sessions, hub, driveDir = '', sendPing, logger = console } = options;

  async function updateSession(sessionId, apply) {
    if (!sessions?.update) return null;
    let saved = null;
    await sessions.update((data) => {
      if (!Array.isArray(data.sessions)) data.sessions = [];
      const session = data.sessions.find((item) => item.id === sessionId);
      if (!session) return data;
      apply(session);
      session.updatedAt = new Date().toISOString();
      saved = session;
      return data;
    });
    if (saved) hub?.publish({ type: 'sessions.updated', data: saved });
    return saved;
  }

  async function onStateChange(info) {
    await updateSession(info.sessionId, (session) => {
      session.state = info.state || STARTUP_STATE;
      session.activity = info.activityText;
      if (session.state === STARTUP_STATE) {
        session.startupBlock = {
          blockType: info.blockType || '',
          reason: info.reason || '',
          paneId: info.paneId || '',
          at: new Date().toISOString(),
        };
      } else {
        delete session.startupBlock;
      }
    });
  }

  async function onBlockedTimeout(info) {
    const project = String(info.project || '');
    const prefix = project ? `${project}/` : '';
    let file = '';
    let fileError = '';
    try {
      file = await writeStartupAlertFile({ driveDir, ...info });
    } catch (error) {
      fileError = error.message;
    }
    let ping = null;
    if (sendPing) {
      try {
        ping = await sendPing({
          subject: `${prefix}RET-startup-${info.sessionId}-${info.ts}`,
          text: `${prefix}RET-startup ${info.sessionId} · pane ${info.paneId} · ${info.reason} · ${info.tail.slice(-3).join(' / ')}`,
        });
      } catch (error) {
        ping = { delivered: false, error: error.message };
      }
    }
    const alert = {
      file,
      fileError,
      at: new Date().toISOString(),
      ping: ping
        ? { delivered: ping.delivered === true, reason: ping.reason || '', error: ping.error || '' }
        : null,
    };
    await updateSession(info.sessionId, (session) => {
      session.state = STARTUP_STATE;
      session.activity = `Arranque sin confirmar: ${info.reason} (pane ${info.paneId})`;
      session.startupAlert = alert;
    });
    logger.warn?.(`Arranque | ${info.sessionId}: ${info.reason} (alerta ${file || 'sin archivo'})`);
  }

  const verifier = createStartupVerifier({ ...options, onStateChange, onBlockedTimeout });

  return {
    ...verifier,
    start(request = {}) {
      return verifier.start({
        ...request,
        project: request.project || projectFromRepo(request.repo || ''),
      });
    },
  };
}
