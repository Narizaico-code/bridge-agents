'use strict';

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createCmdDispatch } from '../src/cmd-dispatch.js';
import {
  DEFAULT_CMD_TIMEOUT_MS,
  MAX_CMD_TIMEOUT_MS,
  MIN_CMD_TIMEOUT_MS,
  executeCmd,
  parseCmdTimeoutMs,
  powerShellArgs,
} from '../src/cmd-run.js';
import { createDispatcher } from '../src/dispatcher.js';
import { createSessionRecord, normalizeStoredSession } from '../src/sessions/session.model.js';
import { clampPaneLines, paneEnterDelayMs, paneIdFromSession } from '../src/sessions/pane.controller.js';
import { buildStatusPayload } from '../src/status-publisher.js';
import { api, listen, makeDeps } from '../test-helpers/harness.js';

const MODEL = 'opencode-go/deepseek-v4.1-flash';
const PS_PREFIX = "$ProgressPreference = 'SilentlyContinue'; ";

function memorySessions(initial = []) {
  const data = { sessions: initial };
  return {
    data,
    read: async () => ({ sessions: data.sessions }),
    update: async (mutator) => {
      const next = await mutator(data);
      data.sessions = next.sessions || data.sessions;
      return next;
    },
  };
}

function sessionBody(id, extra = {}) {
  return {
    id,
    tool: 'OpenCode Go',
    model: MODEL,
    role: 'EJECUTOR',
    phase: 'P2',
    repo: 'C:\\repo',
    terminal: 'wezterm:pane:42',
    animal: 'frog',
    state: 'waiting',
    activity: 'prueba P3-08',
    ...extra,
  };
}

async function fixture(pane = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-p308-'));
  const deps = makeDeps(root);
  deps.pane = { calls: [], ...pane };
  const server = await listen(deps);
  return {
    root,
    deps,
    server,
    async close() {
      await server.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

async function seedSession(deps, session) {
  await deps.sessions.update((data) => {
    data.sessions.push(session);
    return data;
  });
}

test('P3-08 · archivar apaga la sesión, GET la oculta y includeArchived la devuelve', async () => {
  const fx = await fixture();
  try {
    const created = await api(fx.server.base, '/api/sessions', {
      method: 'POST',
      body: sessionBody('S-P308'),
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.data.session.archived, false);

    const archived = await api(fx.server.base, '/api/sessions/S-P308', {
      method: 'PATCH',
      body: { archived: true },
    });
    assert.equal(archived.status, 200);
    assert.equal(archived.json.data.session.archived, true);
    assert.equal(archived.json.data.session.enabled, false);

    const hidden = await api(fx.server.base, '/api/sessions?includeDisabled=true');
    assert.equal(hidden.json.data.sessions.some((item) => item.id === 'S-P308'), false);

    const visible = await api(fx.server.base, '/api/sessions?includeDisabled=true&includeArchived=1');
    assert.equal(visible.json.data.sessions.some((item) => item.id === 'S-P308'), true);

    const restored = await api(fx.server.base, '/api/sessions/S-P308', {
      method: 'PATCH',
      body: { archived: false },
    });
    assert.equal(restored.status, 200);
    assert.equal(restored.json.data.session.archived, false);
    assert.equal(restored.json.data.session.enabled, false);

    const byRoute = await api(fx.server.base, '/api/sessions/S-P308/archive', {
      method: 'POST',
      body: { archived: true },
    });
    assert.equal(byRoute.status, 200);
    assert.equal(byRoute.json.data.session.archived, true);
    assert.equal(byRoute.json.data.session.enabled, false);

    const invalid = await api(fx.server.base, '/api/sessions/S-P308/archive', {
      method: 'POST',
      body: { archived: 'si' },
    });
    assert.equal(invalid.status, 400);
    assert.match(invalid.json.message, /booleano/i);
  } finally {
    await fx.close();
  }
});

test('P3-08 · archived nace en false y status.json (global y por proyecto) lo excluye', async () => {
  assert.equal(createSessionRecord({ id: 'S-NEW', tool: 'OpenCode Go', model: MODEL, source: 'manual' }).archived, false);
  assert.equal(normalizeStoredSession({ id: 'S-OLD' }).archived, false);
  assert.equal(normalizeStoredSession({ id: 'S-OLD', archived: true }).archived, true);

  const sessions = [
    { id: 'S-ALFA', project: 'alfa', enabled: true, archived: false },
    { id: 'S-ALFA-ARCH', project: 'alfa', enabled: false, archived: true },
    { id: 'S-BETA', project: 'beta', enabled: true, archived: false },
  ];
  const global = buildStatusPayload({ sessions });
  assert.deepEqual(global.sessions.map((item) => item.id), ['S-ALFA', 'S-BETA']);

  const alfa = buildStatusPayload({ sessions, project: 'alfa' });
  assert.deepEqual(alfa.sessions.map((item) => item.id), ['S-ALFA']);
});

test('P3-08 · message.send y session.spawn desarchivan la sesión automáticamente', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-p308-disp-'));
  try {
    const store = memorySessions([
      {
        id: 'S-ARCH',
        project: 'alfa',
        tool: 'OpenCode Go',
        model: MODEL,
        role: 'EJECUTOR',
        phase: 'P2',
        repo: root,
        terminal: 'wezterm:pane:55',
        paneId: '55',
        enabled: false,
        archived: true,
        state: 'idle',
      },
      {
        id: 'S-ARCH-SPAWN',
        project: 'alfa',
        tool: 'OpenCode Go',
        model: MODEL,
        role: 'EJECUTOR',
        phase: 'P2',
        repo: root,
        terminal: 'wezterm:pane:66',
        paneId: '66',
        enabled: false,
        archived: true,
        state: 'idle',
      },
    ]);
    const dispatcher = createDispatcher({
      config: { bridge: { dryRun: true, spawnDelayMs: 0, includeBridgeContext: false }, smtp: {} },
      sessions: store,
      sleep: async () => {},
    });

    const sent = await dispatcher.dispatch({
      id: 'MSG-P308-1',
      kind: 'message.send',
      from: 'NEON-ORQ',
      to: 'S-ARCH',
      project: 'alfa',
      body: 'hola',
    });
    assert.equal(sent.dryRun, true);
    const revivedMail = store.data.sessions.find((item) => item.id === 'S-ARCH');
    assert.equal(revivedMail.archived, false);
    assert.equal(revivedMail.enabled, true);

    const spawned = await dispatcher.dispatch({
      id: 'MSG-P308-2',
      kind: 'session.spawn',
      from: 'NEON-ORQ',
      to: 'ADUANA',
      project: 'alfa',
      spawn: {
        id: 'S-ARCH-SPAWN',
        tool: 'OpenCode Go',
        model: MODEL,
        role: 'EJECUTOR',
        phase: 'P2',
        repo: root,
        animal: 'frog',
      },
    });
    assert.equal(spawned.dryRun, true);
    const revived = store.data.sessions.find((item) => item.id === 'S-ARCH-SPAWN');
    assert.equal(revived.archived, false);
    assert.equal(revived.enabled, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('P3-08 · paneId solo acepta dígitos y lines se acota', () => {
  assert.equal(paneIdFromSession({ paneId: '42' }), '42');
  assert.equal(paneIdFromSession({ terminal: 'wezterm:pane:77' }), '77');
  assert.equal(paneIdFromSession({ terminal: 'pane:9' }), '9');
  assert.equal(paneIdFromSession({ paneId: 'abc', terminal: 'Windows Terminal' }), '');
  assert.equal(paneIdFromSession({ paneId: '1; rm -rf' }), '');
  assert.equal(clampPaneLines('35'), 35);
  assert.equal(clampPaneLines('0'), 1);
  assert.equal(clampPaneLines('9999'), 200);
});

test('P3-08 · el Enter del pane respeta bridge.enterDelayMs / BRIDGE_ENTER_DELAY_MS (default 250)', () => {
  assert.equal(paneEnterDelayMs({ config: { bridge: { enterDelayMs: 400 } } }), 400);
  assert.equal(paneEnterDelayMs({ config: { bridge: { enterDelayMs: 0 } } }), 0);
  const before = process.env.BRIDGE_ENTER_DELAY_MS;
  try {
    process.env.BRIDGE_ENTER_DELAY_MS = '120';
    assert.equal(paneEnterDelayMs({ config: { bridge: {} } }), 120);
    delete process.env.BRIDGE_ENTER_DELAY_MS;
    assert.equal(paneEnterDelayMs({ config: { bridge: {} } }), 250);
  } finally {
    if (before === undefined) delete process.env.BRIDGE_ENTER_DELAY_MS;
    else process.env.BRIDGE_ENTER_DELAY_MS = before;
  }
});

test('P3-08 · GET /pane limpia ANSI y POST /pane/input envía teclas y texto corto', async () => {
  const fx = await fixture({
    getText: async () => ({
      ok: true,
      text: '\u001b[32mUno\u001b[0m\r\nDos\r\nTres\r\nCuatro\r\nCinco',
      error: '',
    }),
    sendText: async (paneId, text) => {
      fx.deps.pane.calls.push({ kind: 'text', paneId, text });
    },
    sendKeys: async (paneId, keys) => {
      fx.deps.pane.calls.push({ kind: 'keys', paneId, keys });
    },
  });
  try {
    await seedSession(fx.deps, {
      id: 'S-PANE', paneId: '42', terminal: 'wezterm:pane:42', enabled: true,
    });
    await seedSession(fx.deps, {
      id: 'S-NOPANE', paneId: '', terminal: 'Windows Terminal', enabled: true,
    });

    const pane = await api(fx.server.base, '/api/sessions/S-PANE/pane?lines=3');
    assert.equal(pane.status, 200);
    assert.equal(pane.json.data.ok, true);
    assert.equal(pane.json.data.paneId, '42');
    assert.equal(pane.json.data.lines, 3);
    assert.equal(pane.json.data.text, 'Tres\nCuatro\nCinco');
    assert.equal(pane.json.data.text.includes('\u001b'), false);

    const empty = await api(fx.server.base, '/api/sessions/S-NOPANE/pane');
    assert.equal(empty.status, 200);
    assert.equal(empty.json.data.ok, false);
    assert.match(empty.json.data.error, /pane WezTerm/i);

    const yes = await api(fx.server.base, '/api/sessions/S-PANE/pane/input', {
      method: 'POST',
      body: { action: 'yes' },
    });
    assert.equal(yes.status, 200);
    assert.equal(yes.json.data.ok, true);
    assert.equal(yes.json.data.action, 'yes');

    await api(fx.server.base, '/api/sessions/S-PANE/pane/input', {
      method: 'POST',
      body: { action: 'ctrl_c' },
    });
    await api(fx.server.base, '/api/sessions/S-PANE/pane/input', {
      method: 'POST',
      body: { text: 'git status', submit: false },
    });
    const calls = fx.deps.pane.calls;
    assert.deepEqual(calls[0], { kind: 'text', paneId: '42', text: 'y' });
    assert.deepEqual(calls[1], { kind: 'keys', paneId: '42', keys: '\u0003' });
    assert.deepEqual(calls[2], { kind: 'keys', paneId: '42', keys: 'git status' });

    const long = await api(fx.server.base, '/api/sessions/S-PANE/pane/input', {
      method: 'POST',
      body: { text: 'x'.repeat(201) },
    });
    assert.equal(long.status, 400);
    assert.match(long.json.message, /200/);

    const badAction = await api(fx.server.base, '/api/sessions/S-PANE/pane/input', {
      method: 'POST',
      body: { action: 'space' },
    });
    assert.equal(badAction.status, 400);
  } finally {
    await fx.close();
  }
});

test('P3-08 · Windows ejecuta PowerShell con -EncodedCommand UTF-16LE', () => {
  const args = powerShellArgs('Write-Output "hola"', 'win32');
  assert.deepEqual(args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-EncodedCommand']);
  assert.equal(args.length, 4);
  assert.equal(args.includes('-Command'), false);
  assert.equal(Buffer.from(args[3], 'base64').toString('utf16le'), `${PS_PREFIX}Write-Output "hola"`);
  assert.deepEqual(powerShellArgs('dir', 'linux'), ['-NoProfile', '-Command', 'dir']);
});

test('P3-08 · executeCmd usa cmd.timeoutMs (1000-300000, default 90000) y lo pasa al runner', async () => {
  const calls = [];
  const result = await executeCmd(
    { cwd: 'C:\\repo', command: 'Write-Output ok', timeoutMs: 1500 },
    {
      platform: 'win32',
      run: async (options) => {
        calls.push(options);
        return { code: 0, stdout: 'ok', stderr: '', timedOut: false };
      },
    },
  );
  assert.equal(calls[0].timeoutMs, 1500);
  assert.equal(calls[0].program, 'powershell.exe');
  assert.equal(calls[0].args.includes('-EncodedCommand'), true);
  assert.equal(Buffer.from(calls[0].args[3], 'base64').toString('utf16le'), `${PS_PREFIX}Write-Output ok`);
  assert.equal(result.timeoutMs, 1500);

  const byDefault = [];
  await executeCmd(
    { cwd: 'C:\\repo', command: 'dir' },
    {
      platform: 'win32',
      run: async (options) => {
        byDefault.push(options);
        return { code: 0, stdout: '', stderr: '', timedOut: false };
      },
    },
  );
  assert.equal(byDefault[0].timeoutMs, DEFAULT_CMD_TIMEOUT_MS);
  assert.equal(DEFAULT_CMD_TIMEOUT_MS, 90000);

  assert.equal(parseCmdTimeoutMs('3000').value, 3000);
  assert.equal(parseCmdTimeoutMs('').value, DEFAULT_CMD_TIMEOUT_MS);
  for (const bad of [MIN_CMD_TIMEOUT_MS - 1, MAX_CMD_TIMEOUT_MS + 1, 'abc', 1500.5, -1]) {
    assert.equal(parseCmdTimeoutMs(bad).ok, false, `aceptó timeoutMs ${bad}`);
    await assert.rejects(
      executeCmd(
        { cwd: 'C:\\repo', command: 'dir', timeoutMs: bad },
        { run: async () => ({ code: 0 }) },
      ),
      (error) => error.status === 400 && error.field === 'cmd.timeoutMs',
    );
  }
});

test('P3-08 · la API rechaza cmd.timeoutMs inválido y el Drive guarda failed/', async () => {
  const fx = await fixture();
  try {
    const invalid = await api(fx.server.base, '/api/messages', {
      method: 'POST',
      body: {
        from: 'NEON-ORQ',
        kind: 'cmd.run',
        project: 'alfa',
        cmd: { cwd: 'C:\\repo', command: 'git status', timeoutMs: 500 },
      },
    });
    assert.equal(invalid.status, 400);
    assert.ok(invalid.json.errors.some((error) => error.field === 'cmd.timeoutMs'));

    const valid = await api(fx.server.base, '/api/messages', {
      method: 'POST',
      body: {
        from: 'NEON-ORQ',
        kind: 'cmd.run',
        project: 'alfa',
        cmd: { cwd: 'C:\\repo', command: 'git status', timeoutMs: 4000 },
      },
    });
    assert.equal(valid.status, 201);
    assert.equal(valid.json.data.message.cmd.timeoutMs, 4000);
  } finally {
    await fx.close();
  }

  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-p308-drive-'));
  try {
    const driveDir = path.join(root, 'drive');
    const dispatch = createCmdDispatch({
      bridge: { driveDir },
      deliverToNeon: async () => ({ ping: {} }),
      runCmdExec: async () => {
        throw new Error('no debe ejecutarse un timeout inválido');
      },
    });
    const failed = await dispatch({
      id: 'CMD-P308-BAD',
      kind: 'cmd.run',
      from: 'NEON-ORQ',
      project: 'alfa',
      cmd: { cwd: root, command: 'dir', timeoutMs: 500 },
    });
    assert.match(failed.error, /timeoutMs/);
    const failedPack = JSON.parse(await readFile(failed.resultFile, 'utf8'));
    assert.equal(failedPack.status, 'failed');
    assert.match(failedPack.stderr, /timeoutMs/);

    const ok = createCmdDispatch({
      bridge: { driveDir },
      deliverToNeon: async () => ({ ping: {} }),
      runCmdExec: async () => ({ code: 0, stdout: 'ok', stderr: '', timedOut: false }),
    });
    const plan = await ok({
      id: 'CMD-P308-OK',
      kind: 'cmd.run',
      from: 'NEON-ORQ',
      project: 'alfa',
      cmd: { cwd: root, command: 'dir', timeoutMs: 1500 },
    });
    assert.equal(plan.delivered, true);
    const okPack = JSON.parse(await readFile(plan.resultFile, 'utf8'));
    assert.equal(okPack.status, 'completed');
    assert.equal(okPack.timeoutMs, 1500);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
