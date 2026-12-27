'use strict';

import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from './load-env.js';

loadEnv();

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = os.homedir();

export const config = {
  host: '127.0.0.1',
  port: Number(process.env.PORT) || 4310,
  bridge: {
    driveDir: process.env.BRIDGE_DRIVE_DIR || path.join(home, 'GoogleDrive', 'bridge'),
    dataDir: process.env.BRIDGE_DATA_DIR || path.join(root, 'data'),
    publicDir: path.join(root, 'public'),
    claudeProjectsDir: process.env.BRIDGE_CLAUDE_PROJECTS || path.join(home, '.claude', 'projects'),
    opencodeDb: process.env.BRIDGE_OPENCODE_DB || path.join(home, '.local', 'share', 'opencode', 'opencode.db'),
    grokProjectsDir: process.env.BRIDGE_GROK_PROJECTS || path.join(home, '.grok', 'agent-host-daemon', 'projects'),
    geminiConversationsDir: process.env.BRIDGE_GEMINI_CONVERSATIONS || path.join(home, '.gemini', 'antigravity', 'conversations'),
    recentLimit: Number(process.env.BRIDGE_RECENT_LIMIT) || 8,
    watchPollMs: Number(process.env.BRIDGE_WATCH_POLL_MS) || 2000,
    // P3-11: Drive puede tardar en publicar un archivo; dos lecturas estables
    // dentro de esta ventana evitan mandar a failed/ un JSON a medio escribir.
    watcherGraceMs: Number(process.env.BRIDGE_WATCHER_GRACE_MS ?? 30000),
    failedAlertThrottleMs: Number(process.env.BRIDGE_FAILED_ALERT_THROTTLE_MS ?? 60000),
    archiveMaxFiles: Number(process.env.BRIDGE_ARCHIVE_MAX_FILES) || 200,
    telemetryPollMs: Number(process.env.BRIDGE_TELEMETRY_POLL_MS) || 1500,
    telemetryIdleMs: Number(process.env.BRIDGE_TELEMETRY_IDLE_MS) || 90000,
    telemetryRecentMs: Number(process.env.BRIDGE_TELEMETRY_RECENT_MS) || 30 * 60 * 1000,
    telemetryIndexMs: Number(process.env.BRIDGE_TELEMETRY_INDEX_MS) || 30000,
    telemetryApprovalMs: Number(process.env.BRIDGE_TELEMETRY_APPROVAL_MS) || 60000,
    telemetryTailBytes: Number(process.env.BRIDGE_TELEMETRY_TAIL_BYTES) || 256 * 1024,
    dryRun: process.env.BRIDGE_DRY_RUN !== 'false',
    spawnDelayMs: Number(process.env.BRIDGE_SPAWN_DELAY_MS) || 1200,
    paneCaptureDelayMs: Number(process.env.BRIDGE_PANE_CAPTURE_DELAY_MS) || 1200,
    // Pausa entre el texto y el Enter explícito en `send-text` (Claude Code).
    enterDelayMs: process.env.BRIDGE_ENTER_DELAY_MS != null && process.env.BRIDGE_ENTER_DELAY_MS !== ''
      ? Number(process.env.BRIDGE_ENTER_DELAY_MS)
      : 250,
    // Modo automático del backend (aprueba sin navegador abierto).
    // Activo por defecto si la variable no está definida; solo false lo apaga.
    autoMode: process.env.BRIDGE_AUTO_MODE !== 'false',
    // P3-09: auto-aprobación de neon.relay. Sin definir, hereda autoMode.
    autoRelay: process.env.BRIDGE_AUTO_RELAY != null && process.env.BRIDGE_AUTO_RELAY !== ''
      ? process.env.BRIDGE_AUTO_RELAY === 'true'
      : undefined,
    // Solo los cmd.run con cwd dentro de esta raíz pueden auto-aprobarse.
    projectsRoot: process.env.BRIDGE_PROJECTS_ROOT || path.join(home, 'Proyectos'),
    cmdTimeoutMs: Number(process.env.BRIDGE_CMD_TIMEOUT_MS) || 90000,
    cmdResultMax: Number(process.env.BRIDGE_CMD_RESULT_MAX) || 20000,
    // P3-11: barrido propio de lotes y reintento de pings flush-pending.
    batchSweepMs: Number(process.env.BRIDGE_BATCH_SWEEP_MS) || 60000,
    batchRetryMs: Number(process.env.BRIDGE_BATCH_RETRY_MS ?? 60000),
    batchFlushingTtlMs: Number(process.env.BRIDGE_BATCH_FLUSHING_TTL_MS ?? 120000),
    pingLogMaxBytes: Number(process.env.BRIDGE_PING_LOG_MAX_BYTES) || 2 * 1024 * 1024,
    // Cabecera [BRIDGE-AGENTES ...] en los prompts hacia agentes locales.
    includeBridgeContext: process.env.BRIDGE_INCLUDE_CONTEXT !== 'false',
    // P3-05: confirmación real de arranque en WezTerm (ms separados por coma).
    startupChecksMs: process.env.BRIDGE_STARTUP_CHECKS_MS || '10000,25000,40000',
    startupAlertOnBlock: process.env.BRIDGE_STARTUP_ALERT_ON_BLOCK !== 'false',
    // Token/PIN opcional para acceso remoto (ngrok / Tailscale / móvil).
    accessToken: process.env.BRIDGE_ACCESS_TOKEN || '',
    // Túnel ngrok automático al arrancar (solo se apaga con BRIDGE_NGROK=false).
    ngrok: String(process.env.BRIDGE_NGROK ?? '').trim().toLowerCase() !== 'false',
  },
  smtp: {
    host: process.env.SMTP_HOST || '',
    port: Number(process.env.SMTP_PORT) || 587,
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    to: process.env.SMTP_TO || '',
    tag: process.env.BRIDGE_TRIGGER_TAG || 'BRIDGE',
    secure: Number(process.env.SMTP_PORT) === 465,
    // P3-11: red lenta + reintentos cortos antes de dar el ping por perdido.
    timeoutMs: Number(process.env.SMTP_TIMEOUT_MS) || 25000,
    attempts: Number(process.env.SMTP_ATTEMPTS) || 3,
    retryDelayMs: Number(process.env.SMTP_RETRY_MS ?? 250),
  },
};
