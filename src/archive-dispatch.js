'use strict';

import { writeArchiveResultFile } from './bridge-results.js';
import { validateArchiveSpec } from './messages/message.model.js';
import { archiveSessions } from './sessions/session-archive.js';

// P4-03 · Despacho de `session.archive`: archiva/inhabilita en el store, avisa
// a la UI, refresca status.json, escribe RES-<id>.json y manda ping SMTP
// (salvo archive.silent === true). Nunca cierra panes de WezTerm.
export function createArchiveDispatch({ bridge = {}, sessions, hub, statusPublisher, sendPing } = {}) {
  return async function dispatchSessionArchive(message) {
    const base = {
      channel: 'archive',
      backend: 'archive',
      delivered: false,
      target: message?.to || 'ADUANA',
      kind: 'session.archive',
      error: '',
      archivedIds: [],
      skippedIds: [],
      notFoundIds: [],
    };
    const checked = validateArchiveSpec(message?.archive, { required: true });
    if (checked.errors.length) {
      const reason = checked.errors[0].message;
      return { ...base, reason, error: reason };
    }
    const archive = checked.archive;
    const result = await archiveSessions(sessions, archive, { project: message?.project });
    for (const session of result.archived) {
      hub?.publish?.({ type: 'sessions.updated', data: session });
    }
    try {
      await statusPublisher?.publish?.();
    } catch (error) {
      console.error(`Archivo | estado: ${error.message}`);
    }

    const lists = {
      archivedIds: result.archivedIds,
      skippedIds: result.skippedIds,
      notFoundIds: result.notFoundIds,
    };
    let resultFile = '';
    let resultFileError = '';
    if (bridge.driveDir) {
      try {
        resultFile = await writeArchiveResultFile({ driveDir: bridge.driveDir, message, ...lists });
      } catch (error) {
        resultFileError = error.message;
      }
    }

    const silent = archive.silent === true;
    let ping = null;
    if (!silent && typeof sendPing === 'function') {
      const prefix = message?.project ? `${message.project}/` : '';
      const summary = `archivadas ${result.archivedIds.length} · omitidas ${result.skippedIds.length} · no encontradas ${result.notFoundIds.length}`;
      ping = await sendPing({
        subject: `${prefix}RES-${message?.id}`,
        text: `RES ${message?.id} · ${summary}`,
      });
    }

    return {
      ...base,
      ...lists,
      delivered: true,
      reason: silent ? 'Sesiones archivadas (silent)' : 'Sesiones archivadas',
      resultFile,
      resultFileError,
      ping,
      ...(silent ? { silent: true } : {}),
    };
  };
}
