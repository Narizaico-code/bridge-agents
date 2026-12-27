'use strict';

import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import WebSocket from 'ws';
import { createTelemetry } from '../src/telemetry.js';
import { api, listen, makeDeps } from '../test-helpers/harness.js';

const CLAUDE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DISABLED_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CLAUDE_SESSION = `claude:${CLAUDE_ID}`;
const DISABLED_SESSION = `claude:${DISABLED_ID}`;

const cleanups = [];

after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

function iso(ms) {
  return new Date(ms).toISOString();
}

async function appendLine(file, record) {
  await appendFile(file, `${JSON.stringify(record)}\n`);
}

async function appendTool(file, { name, input, id, ts, sidechain = false }) {
  await appendLine(file, {
    type: 'assistant',
    isSidechain: sidechain,
    timestamp: iso(ts),
    message: {
      role: 'assistant',
      content: [{ type: 'tool_use', id: id || `toolu_${name}_${ts}`, name, input }],
    },
  });
}

async function appendResult(file, toolUseId, ts) {
  await appendLine(file, {
    type: 'user',
    isSidechain: false,
    timestamp: iso(ts),
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'ok' }],
    },
  });
}

function sessionRecord(id, clock, extra = {}) {
  return {
    id,
    tool: 'Claude Code',
    model: 'claude-sonnet-5-6',
    role: 'EJECUTOR',
    phase: 'P1',
    repo: 'C:\\repo\\telemetria',
    terminal: 'claude:cli',
    animal: 'dog',
    state: 'idle',
    activity: 'Fixture de telemetría',
    source: 'claude',
    tagged: true,
    enabled: true,
    seenAt: iso(clock.value),
    updatedAt: iso(clock.value),
    ...extra,
  };
}

async function makeFixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-telemetry-'));
  const project = path.join(root, 'claude', 'C--repo-telemetria');
  await mkdir(project, { recursive: true });
  const file = path.join(project, `${CLAUDE_ID}.jsonl`);
  const disabledFile = path.join(project, `${DISABLED_ID}.jsonl`);
  await writeFile(file, '');
  // Este archivo no debe leerse: su sesión está inhabilitada.
  await appendTool(disabledFile, {
    name: 'Write',
    input: { file_path: 'NO-LEER.txt' },
    ts: Date.now(),
  });

  const deps = makeDeps(root);
  const clock = { value: Date.now() };
  await deps.sessions.update((data) => {
    data.sessions = [
      sessionRecord(CLAUDE_SESSION, clock),
      sessionRecord(DISABLED_SESSION, clock, { enabled: false, activity: 'NO LEER' }),
      sessionRecord('NEON-ORQ', clock, {
        tool: 'Gemini Neon',
        model: 'gemini-4-neon',
        role: 'ORQUESTADOR',
        terminal: 'Nube + Trigger Gmail',
        activity: 'Orquesta el puente',
        source: 'spawn',
      }),
    ];
    return data;
  });

  const telemetry = createTelemetry({
    config: deps.config,
    sessions: deps.sessions,
    queue: deps.queue,
    hub: deps.hub,
    now: () => clock.value,
    idleMs: 500,
    subagentIdleMs: 500,
    approvalMs: 500,
    recentMs: 60 * 60 * 1000,
    indexMs: 60 * 1000,
  });
  deps.telemetry = telemetry;
  cleanups.push(async () => {
    telemetry.stop();
    await rm(root, { recursive: true, force: true });
  });
  return { root, deps, telemetry, clock, file };
}

function entryOf(entries, id) {
  return entries.find((entry) => entry.sessionId === id);
}

function assertShape(entry) {
  for (const field of ['sessionId', 'state', 'currentTool', 'activityText', 'parentSessionId', 'updatedAt']) {
    assert.ok(Object.prototype.hasOwnProperty.call(entry, field), `falta ${field}`);
  }
  assert.ok(
    ['idle', 'typing', 'reading', 'running_cmd', 'waiting_aduana', 'orchestrating'].includes(entry.state),
    `estado inválido: ${entry.state}`,
  );
}

function waitForEvent(ws, type) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout esperando ${type}`)), 2500);
    const onMessage = (buf) => {
      let event;
      try {
        event = JSON.parse(buf.toString());
      } catch {
        return;
      }
      if (event.type !== type) return;
      clearTimeout(timer);
      ws.off('message', onMessage);
      resolve(event);
    };
    ws.on('message', onMessage);
  });
}

test('transita reading -> typing -> running_cmd -> waiting_aduana -> idle sin tocar sesiones inhabilitadas', async () => {
  const fx = await makeFixture();

  await appendTool(fx.file, { name: 'Read', input: { file_path: 'src/app.js' }, ts: fx.clock.value });
  let entries = await fx.telemetry.refresh();
  let entry = entryOf(entries, CLAUDE_SESSION);
  assertShape(entry);
  assert.equal(entry.state, 'reading');
  assert.equal(entry.currentTool, 'Read');
  assert.match(entry.activityText, /src\/app\.js/);
  assert.equal(entry.parentSessionId, null);
  assert.equal(entries.some((item) => item.sessionId === DISABLED_SESSION), false,
    'la sesión inhabilitada no debe aparecer');
  assert.equal(entryOf(entries, 'NEON-ORQ').state, 'orchestrating');

  fx.clock.value += 10;
  await appendTool(fx.file, { name: 'Edit', input: { file_path: 'src/telemetry.js' }, ts: fx.clock.value });
  entries = await fx.telemetry.refresh();
  entry = entryOf(entries, CLAUDE_SESSION);
  assert.equal(entry.state, 'typing');
  assert.equal(entry.currentTool, 'Edit');
  assert.match(entry.activityText, /telemetry\.js/);

  fx.clock.value += 10;
  await appendTool(fx.file, { name: 'Bash', input: { command: 'pnpm test' }, ts: fx.clock.value });
  entries = await fx.telemetry.refresh();
  entry = entryOf(entries, CLAUDE_SESSION);
  assert.equal(entry.state, 'running_cmd');
  assert.equal(entry.currentTool, 'Bash');
  assert.match(entry.activityText, /pnpm test/);

  await fx.deps.queue.update((data) => {
    data.messages.push({
      id: 'MSG-TELEMETRY-1',
      kind: 'message.send',
      status: 'pending',
      from: 'NEON-ORQ',
      to: CLAUDE_SESSION,
      title: 'Brief pendiente',
      createdAt: iso(fx.clock.value),
      updatedAt: iso(fx.clock.value),
    });
    return data;
  });
  fx.clock.value += 10;
  entries = await fx.telemetry.refresh();
  entry = entryOf(entries, CLAUDE_SESSION);
  assert.equal(entry.state, 'waiting_aduana');
  assert.match(entry.activityText, /1 mensaje en aduana/);

  await fx.deps.queue.update((data) => {
    data.messages = data.messages.filter((message) => message.id !== 'MSG-TELEMETRY-1');
    return data;
  });
  fx.clock.value += 1000;
  entries = await fx.telemetry.refresh();
  entry = entryOf(entries, CLAUDE_SESSION);
  assert.equal(entry.state, 'idle');
  assert.equal(entry.currentTool, '');
  assert.equal(entryOf(entries, DISABLED_SESSION), undefined);
  for (const item of entries) assertShape(item);
});

test('detecta un subagente activo con parentSessionId y lo retira al llegar su tool_result', async () => {
  const fx = await makeFixture();
  const toolUseId = 'toolu_sub_telemetry_1';

  await appendTool(fx.file, {
    name: 'Agent',
    id: toolUseId,
    input: { description: 'Revisa el diff de P1-01', subagent_type: 'editor' },
    ts: fx.clock.value,
  });
  fx.clock.value += 10;
  let entries = await fx.telemetry.refresh();

  const parent = entryOf(entries, CLAUDE_SESSION);
  const child = entries.find((item) => item.parentSessionId === CLAUDE_SESSION);
  assert.ok(child, 'debe emitir la entrada temporal del subagente');
  assert.equal(child.sessionId, `${CLAUDE_SESSION}:sub:${toolUseId}`);
  assert.equal(child.state, 'typing');
  assert.equal(child.currentTool, 'Agent');
  assert.match(child.activityText, /Revisa el diff de P1-01/);
  assert.equal(parent.parentSessionId, null);
  assert.equal(parent.state, 'typing');

  await appendResult(fx.file, toolUseId, fx.clock.value);
  fx.clock.value += 10;
  entries = await fx.telemetry.refresh();
  assert.equal(entries.some((item) => item.parentSessionId === CLAUDE_SESSION), false,
    'el subagente debe desaparecer al cerrarse su tool_use');
});

test('GET /api/telemetry y el websocket telemetry:update entregan la misma instantánea', async () => {
  const fx = await makeFixture();
  const server = await listen(fx.deps);
  cleanups.push(() => server.close());

  const ws = new WebSocket(server.base.replace('http://', 'ws://') + '/ws');
  try {
    await new Promise((resolve, reject) => {
      ws.once('message', () => resolve());
      ws.once('error', reject);
    });
    const eventPromise = waitForEvent(ws, 'telemetry:update');

    fx.clock.value += 5;
    await appendTool(fx.file, { name: 'Bash', input: { command: 'pnpm test' }, ts: fx.clock.value });
    const entries = await fx.telemetry.refresh();

    const event = await eventPromise;
    assert.equal(event.type, 'telemetry:update');
    assert.ok(Array.isArray(event.data.sessions));
    const live = entryOf(event.data.sessions, CLAUDE_SESSION);
    assert.equal(live.state, 'running_cmd');
    assert.equal(live.currentTool, 'Bash');
    assert.deepEqual(event.data.sessions, entries);
    for (const item of event.data.sessions) assertShape(item);

    const response = await api(server.base, '/api/telemetry');
    assert.equal(response.status, 200);
    assert.equal(response.json.success, true);
    const routed = entryOf(response.json.data.sessions, CLAUDE_SESSION);
    assert.equal(routed.state, 'running_cmd');
    assert.match(routed.activityText, /pnpm test/);
    assert.equal(response.json.data.sessions.some((item) => item.sessionId === DISABLED_SESSION), false);
  } finally {
    ws.close();
  }
});

function delay(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

test('start/stop serializa refrescos lentos y no deja lecturas pendientes', async () => {
  const fx = await makeFixture();
  let reads = 0;
  let active = 0;
  let maxActive = 0;
  const baseRead = fx.deps.sessions.read.bind(fx.deps.sessions);
  const slowSessions = {
    read: async () => {
      reads += 1;
      active += 1;
      maxActive = Math.max(maxActive, active);
      await delay(60);
      try {
        return await baseRead();
      } finally {
        active -= 1;
      }
    },
    update: (mutator) => fx.deps.sessions.update(mutator),
  };
  const telemetry = createTelemetry({
    config: fx.deps.config,
    sessions: slowSessions,
    queue: fx.deps.queue,
    hub: fx.deps.hub,
    now: () => fx.clock.value,
    pollMs: 10,
    idleMs: 500,
  });

  try {
    telemetry.start();
    await delay(250);
    const atStop = reads;
    telemetry.stop();
    await delay(160);
    assert.equal(reads, atStop, 'stop() no debe dejar lecturas pendientes');
    assert.equal(maxActive, 1, 'nunca debe haber refrescos solapados');
    assert.ok(atStop <= 6, `los refrescos se acumularon: ${atStop}`);
  } finally {
    telemetry.stop();
  }
});

test('caduca un subagente sin tool_result y libera al padre de typing', async () => {
  const fx = await makeFixture();
  const toolUseId = 'toolu_sub_huerfano_p104';

  await appendTool(fx.file, {
    name: 'Task',
    id: toolUseId,
    input: { description: 'Subagente cancelado sin respuesta' },
    ts: fx.clock.value,
  });
  fx.clock.value += 10;
  let entries = await fx.telemetry.refresh();
  assert.ok(entries.find((item) => item.parentSessionId === CLAUDE_SESSION));
  assert.equal(entryOf(entries, CLAUDE_SESSION).state, 'typing');

  fx.clock.value += 600;
  entries = await fx.telemetry.refresh();
  assert.equal(
    entries.some((item) => item.parentSessionId === CLAUDE_SESSION),
    false,
    'el subagente huérfano debe caducar sin tool_result',
  );
  assert.equal(entryOf(entries, CLAUDE_SESSION).state, 'idle');
});

test('reindexa de inmediato al habilitar la primera sesión Claude (0 -> 1)', async () => {
  const fx = await makeFixture();
  await fx.deps.sessions.update((data) => {
    data.sessions = data.sessions.map((session) => ({ ...session, enabled: false }));
    return data;
  });
  fx.clock.value += 1;
  let entries = await fx.telemetry.refresh();
  assert.equal(entryOf(entries, CLAUDE_SESSION), undefined);

  await appendTool(fx.file, { name: 'Read', input: { file_path: 'src/app.js' }, ts: fx.clock.value });
  await fx.deps.sessions.update((data) => {
    const session = data.sessions.find((item) => item.id === CLAUDE_SESSION);
    session.enabled = true;
    return data;
  });
  fx.clock.value += 10;
  entries = await fx.telemetry.refresh();
  const entry = entryOf(entries, CLAUDE_SESSION);
  assert.ok(entry, 'la sesión habilitada debe entrar aunque indexMs no haya vencido');
  assert.equal(entry.state, 'reading');
});

test('conserva la última instantánea válida si falla la lectura del store', async () => {
  const fx = await makeFixture();
  await appendTool(fx.file, { name: 'Bash', input: { command: 'pnpm test' }, ts: fx.clock.value });
  const before = await fx.telemetry.refresh();
  const original = fx.deps.sessions.read;
  fx.deps.sessions.read = async () => {
    throw new Error('store no disponible');
  };
  try {
    const entries = await fx.telemetry.refresh();
    assert.deepEqual(entries, before);
  } finally {
    fx.deps.sessions.read = original;
  }
});
