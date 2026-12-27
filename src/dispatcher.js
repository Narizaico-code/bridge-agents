'use strict';

import { config as defaultConfig } from '../configs/config.js';
import { loadModels, validateSpawnModel } from '../configs/models.js';
import { isCloudSession, projectFromRepo } from '../helpers/project.js';
import { batchStoreFor, createBatchService } from './batches.js';
import { withBridgeContext } from './bridge-results.js';
import { createArchiveDispatch } from './archive-dispatch.js';
import { createCmdDispatch } from './cmd-dispatch.js';
import { createGmailDispatch } from './gmail-dispatch.js';
import { buildLaunchCommand, buildPrompt, CLOUD_COMMAND, CLOUD_TERMINAL, DEFAULT_SPAWN_DELAY, INITIAL_PROMPT_FILE_LIMIT, isClaudeCodeTool, isOpenCodeTool, openCodeModelId, paneIdOf, parsePaneId, prepareLaunchPrompt, promptNeedsBrief, supportsLaunchPrompt } from './launch-plan.js';
import { deliverRelay, RELAY_KIND } from './neon-relay.js';
import { checkPaneAlive, PANE_DEAD, reviveMetadata, reviveSession } from './session-reviver.js';
import { sendSmtpMail } from './smtp.js';
import { createStartupGate } from './startup-gate.js';
import { closedPaneMessage, DEFAULT_ENTER_DELAY, getPaneText, isClosedPaneError, openTerminal, runCommand, runWezTerm, sendText as sendPaneText, terminalLabel } from './wezterm.js';
import { createSessionRecord, pickAnimal } from './sessions/session.model.js';
import { unarchiveSessions } from './sessions/session-archive.js';

export { buildLaunchCommand, buildPrompt, CLOUD_COMMAND, CLOUD_TERMINAL, INITIAL_PROMPT_FILE_LIMIT, isClaudeCodeTool, isOpenCodeTool, openCodeModelId, paneIdOf, parsePaneId, prepareLaunchPrompt, promptNeedsBrief, supportsLaunchPrompt };

async function readSessions(store) {
  if (!store?.read) return [];
  const data = await store.read();
  return Array.isArray(data?.sessions) ? data.sessions : [];
}

async function findSession(store, id) {
  return (await readSessions(store)).find((session) => session.id === id) || null;
}

export function createDispatcher(options = {}) {
  const config = options.config || defaultConfig;
  const bridge = config.bridge || {};
  const smtp = config.smtp || {};
  const models = options.models || loadModels();
  const injected = Boolean(options.exec || options.execRaw || options.sendMail || options.runCmdExec);
  const dryRun = options.dryRun != null
    ? options.dryRun === true
    : injected
      ? false
      : bridge.dryRun !== false;
  const exec = options.exec || runWezTerm;
  const execRaw = options.execRaw || runCommand;
  const runCmdExec = options.runCmdExec;
  const sendMail = options.sendMail || sendSmtpMail;
  const includeBridgeContext = options.includeBridgeContext != null
    ? options.includeBridgeContext !== false
    : bridge.includeBridgeContext !== false;
  const sleep = options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const sessions = options.sessions;
  const hub = options.hub;
  const batches = createBatchService({
    store: batchStoreFor({ batches: options.batches, config }),
    driveDir: bridge.driveDir || '',
    sendPing: (args) => sendPing(args),
    now: options.now,
  });
  const spawnDelayMs = options.spawnDelayMs != null
    ? Number(options.spawnDelayMs)
    : Number(bridge.spawnDelayMs ?? DEFAULT_SPAWN_DELAY);
  const paneCaptureDelayMs = options.paneCaptureDelayMs != null
    ? Number(options.paneCaptureDelayMs)
    : Number(bridge.paneCaptureDelayMs ?? DEFAULT_SPAWN_DELAY);
  const enterDelay = options.enterDelayMs != null
    ? Number(options.enterDelayMs)
    : Number(bridge.enterDelayMs ?? DEFAULT_ENTER_DELAY);
  const triggerActive = () => {
    if (typeof options.isTriggerActive === 'function') return options.isTriggerActive();
    if (typeof options.triggerActive === 'boolean') return options.triggerActive;
    return true;
  };

  // Dos send-text: texto limpio y, tras el delay, un `\r` explícito para que
  // la TUI de Claude Code registre el Enter (ver src/wezterm.js).
  async function sendText(paneId, text) {
    const sent = await sendPaneText(paneId, text, {
      runWez: exec,
      sleep,
      dryRun,
      enterDelayMs: enterDelay,
    });
    return { input: sent.input, enterInput: sent.enterInput, delayMs: sent.delayMs, result: sent.results[1], calls: sent.calls };
  }

  const gmail = createGmailDispatch({
    smtp,
    dryRun,
    sendMail,
    triggerActive: () => triggerActive(),
    batches, dataDir: bridge.dataDir || '', pingLogMaxBytes: bridge.pingLogMaxBytes,
  });
  const { sendPing, deliverToNeon, dispatchToGmail } = gmail;
  // P3-05 · Verificación real del arranque en WezTerm: timers cancelables al
  // confirmar `working`, al reenviar a la misma sesión o al apagar el servidor.
  const startup = options.startupGate || createStartupGate({
    sessions,
    hub,
    driveDir: bridge.driveDir || '',
    sendPing,
    checksMs: options.startupChecksMs ?? bridge.startupChecksMs,
    alertOnBlock: options.startupAlertOnBlock ?? bridge.startupAlertOnBlock,
    isSessionWorking: options.isSessionWorking,
    wezterm: {
      getPaneText: (paneId, readOptions) => getPaneText(paneId, { runWez: exec, ...readOptions }),
      sendText: (paneId, text, sendOptions) => sendPaneText(paneId, text, {
        runWez: exec, sleep, dryRun: false, enterDelayMs: enterDelay, ...sendOptions,
      }),
    },
  });
  // P3-06 · Relanza la sesión con sus metadatos y devuelve un plan de despacho.
  // Si faltan tool/model/repo, agrega el motivo al error de terminal cerrada.
  async function revivePlan(message, session, prompt, paneId) {
    const result = await reviveSession({
      message, session, prompt, sessions, hub, startup, dryRun,
      statusPublisher: options.statusPublisher,
      runWez: exec, runRaw: execRaw, sleep, enterDelayMs: enterDelay,
      spawnDelayMs,
      captureDelay: paneCaptureDelayMs,
    });
    const foreign = paneId
      ? closedPaneMessage(paneId)
      : 'La sesión destino no tiene paneId de WezTerm';
    if (result.ok) {
      return {
        channel: 'wezterm', backend: result.backend, delivered: true, target: message.to,
        prompt, paneId: result.paneId, terminal: result.terminal, command: result.command,
        error: '', ok: true, revived: true, promptSent: result.promptSent === true,
        startupVerification: result.startupVerification,
        reason: `Sesión revivida automáticamente en ${result.terminal || result.backend}`,
      };
    }
    const error = `${foreign} ${result.error}`;
    return {
      channel: 'wezterm', backend: result.backend || 'none', delivered: false,
      target: message.to, prompt, paneId: result.paneId || paneId, error, reason: error,
      ok: false, revived: result.revived === true, missing: result.missing || [],
    };
  }

  async function dispatchToWezTerm(message) {
    const prompt = withBridgeContext(buildPrompt(message), message, includeBridgeContext);
    const session = await findSession(sessions, message.to);
    if (session?.archived === true) {
      const restored = await unarchiveSessions(sessions, [session.id]);
      if (restored) hub?.publish({ type: 'sessions.updated', data: restored });
    }
    const paneId = message.paneId ? String(message.paneId) : paneIdOf(session);
    const base = {
      channel: 'wezterm',
      backend: 'wezterm',
      delivered: false,
      target: message.to,
      prompt,
      paneId,
      error: '',
    };
    const local = !isCloudSession(session);

    // Solo se consulta `cli list` cuando hay metadatos para revivir: así los
    // flujos existentes sin repo/model conservan sus llamadas y su fallback.
    if (!dryRun && local && reviveMetadata(session).ok) {
      const check = await checkPaneAlive(paneId, { runWez: exec });
      if (check.status === PANE_DEAD) return revivePlan(message, session, prompt, paneId);
    }

    if (!paneId) {
      if (local && !dryRun) return revivePlan(message, session, prompt, '');
      return {
        ...base,
        error: 'La sesión destino no tiene paneId de WezTerm',
        reason: 'La sesión destino no tiene paneId de WezTerm',
      };
    }

    try {
      const baselineText = dryRun ? '' : await startup.captureBaseline(paneId);
      const { input, result } = await sendText(paneId, prompt);
      if (result?.dryRun) {
        return { ...base, dryRun: true, reason: 'BRIDGE_DRY_RUN activo; no se tocó la terminal', argv: result.argv };
      }
      const startupVerification = startup.start({
        sessionId: message.to,
        paneId,
        tool: session?.tool || '',
        project: message.project || session?.project || projectFromRepo(session?.repo),
        baselineText,
        promptSnippet: prompt,
        backend: 'wezterm',
        dryRun,
      });
      return {
        ...base,
        delivered: true,
        reason: 'Prompt inyectado en la terminal viva de WezTerm',
        inputLength: input.length,
        argv: result?.argv,
        startupVerification,
      };
    } catch (err) {
      const closed = isClosedPaneError(err);
      if (closed && local) return revivePlan(message, session, prompt, paneId);
      const errorMessage = closed ? closedPaneMessage(paneId) : err.message;
      return {
        ...base,
        error: errorMessage,
        reason: closed
          ? `${errorMessage} (${err.message})`
          : `WezTerm send-text falló: ${err.message}`,
      };
    }
  }

  async function registerSpawnedSession({ message, spawn, paneId, command, terminal }) {
    if (!sessions?.update) return null;
    const sessionId = spawn.id || message.id;
    const effort = String(spawn.effort || '').trim();
    const record = createSessionRecord({
      id: sessionId,
      tool: spawn.tool || 'OpenCode',
      model: spawn.model || '',
      role: spawn.role || 'EJECUTOR',
      phase: spawn.phase || message.phase || 'P0',
      repo: spawn.repo || '',
      terminal: terminal || (paneId ? `wezterm:pane:${paneId}` : 'wezterm'),
      paneId,
      animal: spawn.animal || pickAnimal(sessionId),
      effort,
      ephemeral: spawn.ephemeral === true,
      ...(message.batchId ? { batchId: message.batchId } : {}),
      state: 'waiting',
      activity: effort
        ? `Lanzada por aduana (${message.id}) · effort: ${effort}`
        : `Lanzada por aduana (${message.id})`,
      source: 'spawn',
      enabled: true,
      tagged: true,
    });

    let saved;
    await sessions.update((data) => {
      if (!Array.isArray(data.sessions)) data.sessions = [];
      const existing = data.sessions.find((session) => session.id === record.id);
      if (existing) {
        Object.assign(existing, record, { updatedAt: new Date().toISOString() });
        saved = existing;
      } else {
        data.sessions.push(record);
        saved = record;
      }
      return data;
    });
    hub?.publish({ type: 'sessions.updated', data: saved });
    return saved;
  }

  async function spawnSession(message) {
    const spawn = message.spawn || {};
    const restored = await unarchiveSessions(sessions, [spawn.id, message.id]);
    if (restored) hub?.publish({ type: 'sessions.updated', data: restored });
    const invalid = validateSpawnModel(models, spawn.tool, spawn.model);
    if (invalid) {
      return {
        channel: 'wezterm',
        backend: 'none',
        delivered: false,
        reason: invalid.message,
        error: invalid.message,
        target: spawn.repo || message.to,
        kind: 'session.spawn',
        validation: invalid,
      };
    }
    if (!spawn.repo) {
      return {
        channel: 'wezterm',
        backend: 'none',
        delivered: false,
        reason: 'session.spawn sin repo destino',
        error: 'session.spawn sin repo destino',
        target: message.to,
        kind: 'session.spawn',
      };
    }

    if (spawn.tool === 'Gemini Neon') {
      const session = await registerSpawnedSession({
        message,
        spawn,
        paneId: '',
        command: CLOUD_COMMAND,
        terminal: CLOUD_TERMINAL,
      });
      return {
        channel: 'gmail',
        backend: 'gmail',
        delivered: true,
        reason: 'Sesión nube Gemini Neon registrada para Drive + Gmail',
        target: spawn.repo,
        paneId: '',
        command: CLOUD_COMMAND,
        session,
        sessionId: session?.id || spawn.id || message.id,
        kind: 'session.spawn',
        cloud: true,
      };
    }

    const wantsInitialPrompt = Boolean(String(spawn.initialPrompt ?? '').trim());
    const initialPromptText = wantsInitialPrompt
      ? withBridgeContext(spawn.initialPrompt, message, includeBridgeContext)
      : '';
    const launchPrompt = supportsLaunchPrompt(spawn.tool) && wantsInitialPrompt
      ? await prepareLaunchPrompt({
          prompt: initialPromptText,
          repo: spawn.repo,
          sessionId: spawn.id || message.id,
          dryRun,
        })
      : null;
    const command = buildLaunchCommand(spawn.tool, spawn.model, spawn.effort, launchPrompt?.text || '');
    const launched = await openTerminal({
      repo: spawn.repo,
      command,
      dryRun,
      timeout: 20000,
      runWez: exec,
      runRaw: execRaw,
      parsePane: parsePaneId,
      sleep,
      captureDelay: paneCaptureDelayMs,
    });
    if (!launched.ok) {
      return {
        channel: 'wezterm',
        backend: launched.backend || 'none',
        delivered: false,
        reason: `No se pudo abrir terminal: ${launched.error}`,
        error: launched.error,
        target: spawn.repo,
        kind: 'session.spawn',
        attempts: launched.errors,
      };
    }

    const paneId = launched.paneId;
    const terminal = terminalLabel(launched.backend, paneId);
    const session = await registerSpawnedSession({ message, spawn, paneId, command, terminal });
    const plan = {
      channel: 'wezterm',
      backend: launched.backend,
      delivered: !dryRun,
      dryRun,
      reason: dryRun
        ? 'BRIDGE_DRY_RUN activo; sesión simulada'
        : launched.backend === 'wezterm'
          ? 'Sesión lanzada en WezTerm'
          : `Sesión lanzada en ${terminal}`,
      target: spawn.repo,
      paneId,
      paneCaptured: launched.paneCaptured === true,
      command: launched.commandText,
      session,
      sessionId: session?.id || spawn.id || message.id,
      kind: 'session.spawn',
      error: '',
    };

    if (wantsInitialPrompt) {
      if (launchPrompt) {
        plan.initialPromptSent = true;
        plan.initialPromptMode = launchPrompt.mode;
        plan.initialPromptLength = launchPrompt.text.length;
        if (launchPrompt.briefPath) {
          plan.initialPromptBrief = launchPrompt.briefPath;
          plan.reason = `${plan.reason}; prompt inicial en ${launchPrompt.briefPath}`;
        } else {
          plan.reason = `${plan.reason}; prompt inicial incluido en el arranque`;
        }
      } else if (!paneId) {
        plan.initialPromptSent = false;
        plan.reason = `${plan.reason}; prompt inicial pendiente (backend sin pane)`;
      } else {
        if (spawnDelayMs > 0) await sleep(spawnDelayMs);
        try {
          const { input } = await sendText(paneId, initialPromptText);
          plan.initialPromptSent = true;
          plan.initialPromptLength = input.length;
        } catch (err) {
          plan.initialPromptSent = false;
          plan.reason = `${plan.reason}; prompt inicial falló: ${err.message}`;
        }
      }
    }
    plan.startupVerification = startup.start({
      sessionId: plan.sessionId,
      paneId,
      tool: spawn.tool || '',
      project: message.project || projectFromRepo(spawn.repo),
      backend: launched.backend,
      baselineText: '',
      promptSnippet: plan.initialPromptSent && !launchPrompt ? initialPromptText : '',
      dryRun,
    });
    return plan;
  }

  const dispatchCmdRun = createCmdDispatch({ bridge, deliverToNeon, runCmdExec });
  const dispatchSessionArchive = createArchiveDispatch({ bridge, sessions, hub, statusPublisher: options.statusPublisher, sendPing });
  function dispatchRelay(message) { return deliverRelay({ driveDir: bridge.driveDir || '', message, sendPing }); }
  async function dispatch(message) {
    if (message.kind === RELAY_KIND) return dispatchRelay(message);
    if (message.kind === 'session.spawn') return spawnSession(message);
    if (message.kind === 'cmd.run') return dispatchCmdRun(message);
    if (message.kind === 'session.archive') return dispatchSessionArchive(message);
    if (message.to === 'NEON-ORQ') return dispatchToGmail(message);
    return dispatchToWezTerm(message);
  }
  return {
    dispatch,
    dispatchToWezTerm,
    dispatchToGmail,
    dispatchCmdRun,
    dispatchSessionArchive,
    dispatchRelay,
    spawnSession,
    sendPing,
    sendText,
    startupVerifier: startup,
    stop() {
      startup.stop();
    },
    dryRun,
  };
}

const defaultDispatcher = createDispatcher();

export function dispatchToWezTerm(message) {
  return defaultDispatcher.dispatchToWezTerm(message);
}

export function dispatchToGmail(message) {
  return defaultDispatcher.dispatchToGmail(message);
}

export function dispatch(message) {
  return defaultDispatcher.dispatch(message);
}
