'use strict';

import { createServer } from 'node:http';
import path from 'node:path';
import { config } from './configs/config.js';
import { createApp } from './configs/app.js';
import { startDriveWatcher } from './helpers/drive-watcher.js';
import { attachWebSocket, createHub } from './helpers/hub.js';
import { JsonStore } from './helpers/json-store.js';
import { startBatchSweeper } from './src/batches.js';
import { createDispatcher } from './src/dispatcher.js';
import { createNgrokManager } from './src/cli/ngrok.js';
import { installProcessLogger } from './src/process-logger.js';
import { createStatusPublisher } from './src/status-publisher.js';
import { createTelemetry } from './src/telemetry.js';

// P3-10: los crashes quedan en stderr con fecha ISO y stack completo; stderr se
// redirige a data\server.err.log desde scripts\start-hidden.ps1.
installProcessLogger();

const sessions = new JsonStore(path.join(config.bridge.dataDir, 'sessions.json'), { sessions: [] });
const queue = new JsonStore(path.join(config.bridge.dataDir, 'queue.json'), { messages: [] });
const batches = new JsonStore(path.join(config.bridge.dataDir, 'batches.json'), { batches: [] });
const hub = createHub();
const telemetry = createTelemetry({ config, sessions, queue, hub });
const trigger = { active: true };
const autoMode = { active: config.bridge.autoMode === true };
const statusPublisher = createStatusPublisher({
  config,
  sessions,
  telemetry,
  hub,
  isTriggerActive: () => trigger.active,
  isAutoModeActive: () => autoMode.active === true,
});
const dispatcher = createDispatcher({
  config,
  sessions,
  hub,
  batches,
  statusPublisher,
  isTriggerActive: () => trigger.active,
  // P3-05: si la telemetría ya confirma trabajo real, se cancelan los chequeos.
  // `typing` sin tool no basta: puede venir de una aprobación recién hecha.
  isSessionWorking: (id) => telemetry.snapshot().some((entry) => entry.sessionId === id
    && (entry.currentTool || ['reading', 'running_cmd', 'orchestrating'].includes(entry.state))),
});
const ngrokManager = createNgrokManager({
  port: config.port,
  env: process.env,
  output: process.stdout,
});
const deps = {
  config,
  sessions,
  queue,
  hub,
  trigger,
  autoMode,
  dispatcher,
  telemetry,
  statusPublisher,
  batches,
  ngrok: ngrokManager,
};
const server = createServer(createApp(deps));

attachWebSocket(server, hub, { token: config.bridge.accessToken });
const stopWatcher = startDriveWatcher(deps);
const stopBatchSweeper = startBatchSweeper(deps);
telemetry.start();
statusPublisher.start();

server.listen(config.port, config.host, () => {
  console.log(`Aduana escuchando en http://${config.host}:${config.port}`);
  ngrokManager.start().catch(() => {});
});

function shutdown() {
  dispatcher.stop();
  telemetry.stop();
  statusPublisher.stop();
  stopWatcher();
  stopBatchSweeper();
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
