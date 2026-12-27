'use strict';

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  PANE_ACTIONS,
  paneSendKeysArgs,
} from '../src/sessions/pane.controller.js';
import { api, listen, makeDeps } from '../test-helpers/harness.js';

const MODEL = 'opencode-go/deepseek-v4.1-flash';

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-pane-arrows-'));
  const deps = makeDeps(root);
  deps.pane = {
    calls: [],
    getText: async () => ({ ok: true, text: '', error: '' }),
    sendText: async (paneId, text) => {
      deps.pane.calls.push({ kind: 'text', paneId, text });
    },
    sendKeys: async (paneId, keys) => {
      deps.pane.calls.push({ kind: 'keys', paneId, keys });
    },
  };
  await deps.sessions.update((data) => {
    data.sessions.push({
      id: 'S-ARROWS',
      tool: 'OpenCode Go',
      model: MODEL,
      role: 'EJECUTOR',
      phase: 'P2',
      repo: 'C:\\repo',
      terminal: 'wezterm:pane:77',
      animal: 'frog',
      state: 'waiting',
      activity: 'prueba flechas',
      enabled: true,
    });
    return data;
  });
  const server = await listen(deps);
  return {
    deps,
    server,
    async close() {
      await server.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test('PANE · flechas y ESC se envían crudas con --no-paste sin Enter', async () => {
  const fx = await fixture();
  try {
    const expected = {
      up: '\x1b[A',
      down: '\x1b[B',
      left: '\x1b[D',
      right: '\x1b[C',
      esc: '\x1b',
    };
    for (const [action, sequence] of Object.entries(expected)) {
      const res = await api(fx.server.base, '/api/sessions/S-ARROWS/pane/input', {
        method: 'POST',
        body: { action },
      });
      assert.equal(res.status, 200);
      assert.equal(res.json.data.ok, true);
      assert.equal(res.json.data.action, action);
    }
    assert.deepEqual(fx.deps.pane.calls, [
      { kind: 'keys', paneId: '77', keys: '\x1b[A' },
      { kind: 'keys', paneId: '77', keys: '\x1b[B' },
      { kind: 'keys', paneId: '77', keys: '\x1b[D' },
      { kind: 'keys', paneId: '77', keys: '\x1b[C' },
      { kind: 'keys', paneId: '77', keys: '\x1b' },
    ]);
    assert.deepEqual(paneSendKeysArgs(77), [
      'cli', 'send-text', '--pane-id', '77', '--no-paste',
    ]);
    assert.equal(fx.deps.pane.calls.every((call) => call.kind === 'keys'), true);
  } finally {
    await fx.close();
  }
});

test('PANE · acción inválida se rechaza con 400 y no toca el pane', async () => {
  const fx = await fixture();
  try {
    assert.equal(PANE_ACTIONS.includes('page_up'), false);
    const res = await api(fx.server.base, '/api/sessions/S-ARROWS/pane/input', {
      method: 'POST',
      body: { action: 'page_up' },
    });
    assert.equal(res.status, 400);
    assert.match(res.json.message, /action inválida/);
    assert.deepEqual(fx.deps.pane.calls, []);
  } finally {
    await fx.close();
  }
});
