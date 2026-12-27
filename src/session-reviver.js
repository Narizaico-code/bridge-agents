'use strict';

import { projectFromRepo } from '../helpers/project.js';
import {
  buildLaunchCommand,
  parsePaneId,
  prepareLaunchPrompt,
  supportsLaunchPrompt,
} from './launch-plan.js';
import {
  isClosedPaneError,
  isMissingBinary,
  openTerminal,
  runWezTerm,
  sendText,
  terminalLabel,
} from './wezterm.js';

// P3-06 · Auto-revivir sesiones locales cuando su pane de WezTerm ya no existe.
// Este módulo no lanza excepciones hacia el dispatcher: devuelve planes con
// `ok`, `missing` y un error legible para que `message.send` nunca se caiga.

export const PANE_ALIVE = 'alive';
export const PANE_DEAD = 'dead';
export const PANE_UNKNOWN = 'unknown';

// `wezterm cli list --format json` solo permite concluir "vivo" o "muerto" si
// el stdout es un array JSON válido. Cualquier otra salida deja la duda.
export function panePresenceFromList(output, paneId) {
  let parsed;
  try {
    parsed = JSON.parse(String(output ?? ''));
  } catch {
    return PANE_UNKNOWN;
  }
  if (!Array.isArray(parsed)) return PANE_UNKNOWN;
  const id = String(paneId ?? '').trim();
  if (!id) return PANE_DEAD;
  const alive = parsed.some((pane) => pane && String(pane.pane_id) === id);
  return alive ? PANE_ALIVE : PANE_DEAD;
}

export async function checkPaneAlive(paneId, options = {}) {
  const id = String(paneId ?? '').trim();
  if (!id) return { status: PANE_DEAD, reason: 'La sesión no tiene paneId de WezTerm' };
  const runWez = options.runWez || runWezTerm;
  try {
    const result = await runWez(['cli', 'list', '--format', 'json'], {
      dryRun: false,
      timeout: Number(options.timeout) || 15000,
    });
    const status = panePresenceFromList(result?.stdout, id);
    return {
      status,
      reason: status === PANE_DEAD ? `El pane ${id} ya no existe en WezTerm` : '',
    };
  } catch (error) {
    const message = error?.message || String(error);
    // Socket caído o binario ausente significan que WezTerm no está vivo.
    if (isClosedPaneError(error) || isMissingBinary(error)) {
      return { status: PANE_DEAD, reason: message };
    }
    return { status: PANE_UNKNOWN, reason: message };
  }
}

// Metadatos mínimos para reconstruir el comando de arranque original.
export function reviveMetadata(session) {
  const tool = String(session?.tool || '').trim();
  const model = String(session?.model || '').trim();
  const repo = String(session?.repo || '').trim();
  const effort = String(session?.effort || '').trim();
  const missing = [];
  if (!tool) missing.push('tool');
  if (!model) missing.push('model');
  if (!repo) missing.push('repo');
  return { ok: missing.length === 0, tool, model, repo, effort, missing };
}

export function missingMetadataMessage(session, metadata) {
  const id = session?.id || 'la sesión destino';
  return `${id} no tiene datos suficientes para revivirse: falta ${metadata.missing.join(' y ')}.`;
}

async function updateRevivedSession({ sessions, hub, session, paneId, terminal, activity }) {
  let saved = null;
  if (sessions?.update) {
    try {
      await sessions.update((data) => {
        if (!Array.isArray(data.sessions)) data.sessions = [];
        const record = data.sessions.find((item) => item.id === session.id);
        if (!record) return data;
        const now = new Date().toISOString();
        record.paneId = paneId;
        record.terminal = terminal;
        record.state = 'waiting';
        record.activity = activity;
        record.activityText = activity;
        record.revivedAt = now;
        record.updatedAt = now;
        saved = record;
        return data;
      });
    } catch (error) {
      saved = null;
      activity = `${activity} · no se pudo guardar sessions.json: ${error.message}`;
    }
  }
  const published = saved || {
    ...(session || {}),
    paneId,
    terminal,
    state: 'waiting',
    activity,
    activityText: activity,
  };
  hub?.publish?.({ type: 'sessions.updated', data: published });
  return saved;
}

export async function reviveSession(options = {}) {
  const {
    message,
    session,
    prompt,
    sessions,
    hub,
    statusPublisher,
    startup,
    dryRun = false,
    runWez,
    runRaw,
    sleep,
    spawnDelayMs = 0,
    enterDelayMs,
    captureDelay,
  } = options;
  const wait = typeof sleep === 'function'
    ? sleep
    : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const metadata = reviveMetadata(session);
  if (!metadata.ok) {
    return {
      ok: false,
      revived: false,
      backend: 'none',
      paneId: '',
      missing: metadata.missing,
      error: missingMetadataMessage(session, metadata),
    };
  }

  let launchPrompt = null;
  if (supportsLaunchPrompt(metadata.tool) && String(prompt || '').trim()) {
    launchPrompt = await prepareLaunchPrompt({
      prompt,
      repo: metadata.repo,
      sessionId: session.id,
      dryRun,
    });
  }
  const command = buildLaunchCommand(
    metadata.tool,
    metadata.model,
    metadata.effort,
    launchPrompt?.text || '',
  );
  const launched = await openTerminal({
    repo: metadata.repo,
    command,
    dryRun,
    timeout: 20000,
    runWez,
    runRaw,
    parsePane: parsePaneId,
    sleep,
    captureDelay,
  });
  if (!launched.ok) {
    return {
      ok: false,
      revived: false,
      backend: launched.backend || 'none',
      paneId: '',
      missing: [],
      error: `No se pudo abrir la terminal para revivir ${session.id}: ${launched.error}`,
      attempts: launched.errors,
    };
  }

  const paneId = launched.paneId || '';
  const terminal = terminalLabel(launched.backend, paneId);
  const textPrompt = String(prompt || '').trim();
  // Grok y otros CLIs sin prompt de arranque lo reciben por send-text. Igual
  // que `session.spawn`, se espera a que el CLI arranque antes de teclear y
  // un fallo de inyección se devuelve visible para habilitar REINTENTAR.
  const needsSendText = !launchPrompt && Boolean(textPrompt);
  let promptSent = Boolean(launchPrompt);
  let injectionError = '';
  if (needsSendText) {
    if (!paneId) {
      injectionError = `${session.id} se abrió en ${terminal || launched.backend} sin paneId: no se pudo inyectar el prompt.`;
    } else {
      const delay = Number(spawnDelayMs);
      if (delay > 0) await wait(delay);
      try {
        await sendText(paneId, prompt, {
          runWez, sleep: wait, dryRun, enterDelayMs,
        });
        promptSent = true;
      } catch (error) {
        injectionError = `No se pudo inyectar el prompt en el pane ${paneId} de ${session.id}: ${error?.message || String(error)}`;
      }
    }
  }

  const baseActivity = `Revivida por message.send (${message?.id || 'sin id'}) · pane ${paneId || 'sin pane'}`;
  const activity = injectionError ? `${baseActivity} · entrega pendiente: ${injectionError}` : baseActivity;
  const saved = await updateRevivedSession({
    sessions, hub, session, paneId, terminal, activity,
  });
  try {
    await statusPublisher?.publish?.();
  } catch {
    // status.json es best-effort: el dispatch ya está entregado.
  }

  if (injectionError) {
    return {
      ok: false,
      revived: true,
      delivered: false,
      backend: launched.backend,
      paneId,
      terminal,
      command: launched.commandText,
      promptSent: false,
      startupVerification: false,
      session: saved,
      error: injectionError,
    };
  }

  let startupVerification = false;
  try {
    startupVerification = startup?.start?.({
      sessionId: session.id,
      paneId,
      tool: metadata.tool,
      project: message?.project || projectFromRepo(metadata.repo),
      baselineText: '',
      // Solo hay snippet verificable si el mensaje se tecleó por send-text;
      // con brief/archivo el arranque ya lleva la instrucción al CLI.
      promptSnippet: launchPrompt ? '' : (promptSent ? prompt : ''),
      backend: launched.backend,
      dryRun,
    }) === true;
  } catch {
    startupVerification = false;
  }

  return {
    ok: true,
    revived: true,
    delivered: true,
    backend: launched.backend,
    paneId,
    terminal,
    command: launched.commandText,
    promptSent,
    startupVerification,
    session: saved,
    error: '',
  };
}
