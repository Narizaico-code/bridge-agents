'use strict';

import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../configs/app.js';
import { attachWebSocket, createHub } from '../helpers/hub.js';
import { JsonStore } from '../helpers/json-store.js';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function makeDeps(root, extra = {}) {
  const bridge = {
    driveDir: path.join(root, 'drive'),
    dataDir: path.join(root, 'data'),
    publicDir: path.join(repoRoot, 'public'),
    claudeProjectsDir: path.join(root, 'claude'),
    opencodeDb: path.join(root, 'opencode.db'),
    grokProjectsDir: path.join(root, 'grok'),
    geminiConversationsDir: path.join(root, 'gemini'),
    recentLimit: 8,
    watchPollMs: 40,
    dryRun: true,
    // Flujo manual HITL explícito en tests; las pruebas de AUTO fijan autoMode/active.
    autoMode: false,
    spawnDelayMs: 0,
    ...extra,
  };
  return {
    config: { host: '127.0.0.1', port: 0, bridge },
    sessions: new JsonStore(path.join(bridge.dataDir, 'sessions.json'), { sessions: [] }),
    queue: new JsonStore(path.join(bridge.dataDir, 'queue.json'), { messages: [] }),
    hub: createHub(),
    trigger: { active: true },
  };
}

export async function listen(deps) {
  const server = createServer(createApp(deps));
  const wss = attachWebSocket(server, deps.hub);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    base: `http://127.0.0.1:${port}`,
    async close() {
      for (const client of wss.clients) client.terminate();
      await new Promise((resolve) => wss.close(() => resolve()));
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

export async function api(base, pathname, options = {}) {
  const res = await fetch(base + pathname, {
    method: options.method || 'GET',
    headers: options.body ? { 'content-type': 'application/json' } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : {} };
}
