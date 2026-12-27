'use strict';

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ingestOutbox } from '../helpers/drive-watcher.js';
import { createDispatcher } from '../src/dispatcher.js';
import { createStatusPublisher } from '../src/status-publisher.js';
import { api, listen, makeDeps } from '../test-helpers/harness.js';

const MODEL = 'opencode-go/deepseek-v4.1-flash';

async function fixture({ dryRun = true, ...extra } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-p403-'));
  const deps = makeDeps(root, { watcherGraceMs: 0, dryRun, ...extra });
  deps.config.smtp = { tag: 'T', to: 'neon@test' };
  const mails = [];
  const execCalls = [];
  deps.dispatcher = createDispatcher({
    config: deps.config, sessions: deps.sessions, hub: deps.hub,
    dryRun: deps.config.bridge.dryRun !== false,
    exec: async (args) => {
      execCalls.push(args);
      return { code: 0, stdout: '', stderr: '', argv: ['wezterm', ...args] };
    },
    execRaw: async () => ({ code: 0, stdout: '', stderr: '' }),
    sendMail: async (mail) => { mails.push(mail); return { delivered: true }; },
    sleep: async () => {},
  });
  const server = await listen(deps);
  const drive = deps.config.bridge.driveDir;
  return {
    root, deps, drive, mails, execCalls, base: server.base,
    async close() {
      deps.dispatcher.stop?.();
      await server.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

function attachStatus(deps) {
  deps.statusPublisher = createStatusPublisher({
    config: deps.config, sessions: deps.sessions, hub: deps.hub,
    telemetry: { snapshot: () => [] }, isTriggerActive: () => true,
  });
  return deps.statusPublisher;
}

function trackSessions(deps) {
  const events = [];
  deps.hub.subscribe((event) => {
    if (event?.type === 'sessions.updated') events.push(event.data);
  });
  return events;
}

async function seedSessions(deps, sessions) {
  await deps.sessions.update((data) => { data.sessions.push(...sessions); return data; });
}

async function dropOutbox(fx, name, payload, project = 'alfa') {
  const dir = path.join(fx.drive, project, 'outbox');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, name), JSON.stringify(payload));
  return dir;
}

async function postArchive(fx, id, project, archive, extra = {}) {
  const created = await api(fx.base, '/api/messages', {
    method: 'POST',
    body: {
      id, kind: 'session.archive', project, from: 'NEON-ORQ',
      title: 'Archivar sesiones terminadas', archive, ...extra,
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const approved = await api(fx.base, `/api/messages/${id}/approve`, { method: 'POST', body: {} });
  assert.equal(approved.status, 200, JSON.stringify(approved.json));
  return approved.json.data.message;
}

function storedSession(fx, id) {
  return fx.deps.sessions.read().then((data) => data.sessions.find((item) => item.id === id));
}

function readJson(file) {
  return readFile(file, 'utf8').then((text) => JSON.parse(text));
}

test('P4-03 · spawn.ephemeral se valida, persiste en la sesión y sale en status.json', async () => {
  const fx = await fixture();
  try {
    const spawnBody = (id, spawn = {}) => ({
      id, kind: 'session.spawn', project: 'alfa', from: 'NEON-ORQ', to: 'ADUANA',
      spawn: {
        tool: 'OpenCode Go', model: MODEL, role: 'EJECUTOR', phase: 'P2',
        repo: fx.root, animal: 'frog', ...spawn,
      },
    });
    const bad = await api(fx.base, '/api/messages', {
      method: 'POST', body: spawnBody('CMD-EPH-BAD', { ephemeral: 'si' }),
    });
    assert.equal(bad.status, 400);
    assert.ok(bad.json.errors.some((error) => error.field === 'spawn.ephemeral'));

    const plain = await api(fx.base, '/api/messages', { method: 'POST', body: spawnBody('CMD-EPH-DEF') });
    assert.equal(plain.status, 201);
    assert.equal(plain.json.data.message.spawn.ephemeral, false);
    const ephemeral = await api(fx.base, '/api/messages', {
      method: 'POST', body: spawnBody('CMD-EPH-OK', { ephemeral: true }),
    });
    assert.equal(ephemeral.status, 201);
    assert.equal(ephemeral.json.data.message.spawn.ephemeral, true);

    const dispatchSpawn = (id, sessionId, extra = {}) => fx.deps.dispatcher.dispatch({
      id, kind: 'session.spawn', project: 'alfa',
      spawn: {
        id: sessionId, tool: 'OpenCode Go', model: MODEL, role: 'EJECUTOR',
        phase: 'P2', repo: fx.root, animal: 'frog', ...extra,
      },
    });
    const plan = await dispatchSpawn('CMD-EPH-1', 'S-EPH-1', { ephemeral: true });
    const planDefault = await dispatchSpawn('CMD-EPH-2', 'S-EPH-2');
    assert.equal(plan.dryRun, true);
    assert.equal(planDefault.dryRun, true);
    const saved = await storedSession(fx, 'S-EPH-1');
    assert.equal(saved.ephemeral, true);
    assert.equal(saved.archived, false);
    assert.equal(saved.source, 'spawn');
    assert.equal((await storedSession(fx, 'S-EPH-2')).ephemeral, false);

    const publisher = attachStatus(fx.deps);
    await publisher.publish();
    const status = await readJson(path.join(fx.drive, 'status.json'));
    assert.equal(status.sessions.find((item) => item.id === 'S-EPH-1').ephemeral, true);
    assert.equal(status.sessions.find((item) => item.id === 'S-EPH-2').ephemeral, false);
  } finally {
    await fx.close();
  }
});

test('P4-03 · reporte normal archiva la efímera; urgent true espera y message.send desarchiva', async () => {
  const fx = await fixture();
  try {
    attachStatus(fx.deps);
    const events = trackSessions(fx.deps);
    await seedSessions(fx.deps, [
      {
        id: 'S-EPH', project: 'alfa', tool: 'OpenCode Go', model: MODEL, role: 'EJECUTOR',
        phase: 'P2', repo: fx.root, terminal: 'wezterm:pane:55', paneId: '55',
        ephemeral: true, enabled: true, archived: false, state: 'working',
      },
      {
        id: 'S-NORMAL', project: 'alfa', tool: 'OpenCode Go', model: MODEL, role: 'EJECUTOR',
        phase: 'P2', repo: fx.root, terminal: 'wezterm:pane:56', paneId: '56',
        enabled: true, archived: false, state: 'working',
      },
      { id: 'claude:ephemeral', project: 'alfa', ephemeral: true, source: 'claude', enabled: true, archived: false, state: 'idle' },
    ]);
    const postReport = (id, urgent) => api(fx.base, '/api/messages', {
      method: 'POST',
      body: { id, from: 'S-EPH', to: 'NEON-ORQ', project: 'alfa', title: 'reporte', body: 'cuerpo', urgent },
    });

    assert.equal((await postReport('MSG-EPH-URG', true)).status, 201);
    let current = await storedSession(fx, 'S-EPH');
    assert.equal(current.archived, false);
    assert.equal(current.enabled, true);

    assert.equal((await postReport('MSG-EPH-DONE', false)).status, 201);
    current = await storedSession(fx, 'S-EPH');
    assert.equal(current.archived, true);
    assert.equal(current.enabled, false);
    assert.equal(current.ephemeral, true);
    assert.equal((await storedSession(fx, 'S-NORMAL')).archived, false);
    assert.equal((await storedSession(fx, 'S-NORMAL')).enabled, true);
    assert.equal((await storedSession(fx, 'claude:ephemeral')).archived, false);
    assert.equal((await storedSession(fx, 'claude:ephemeral')).enabled, true);
    assert.ok(events.some((item) => item?.id === 'S-EPH' && item.archived === true));
    assert.equal((await readJson(path.join(fx.drive, 'status.json'))).sessions.some((s) => s.id === 'S-EPH'), false);
    const alfa = await readJson(path.join(fx.drive, 'alfa', 'status.json'));
    assert.equal(alfa.sessions.some((s) => s.id === 'S-EPH'), false);
    assert.equal(fx.execCalls.length, 0);

    await dropOutbox(fx, 'MSG-EPH-OUT.json', {
      id: 'MSG-EPH-OUT', from: 'S-EPH-OUT', to: 'NEON-ORQ', project: 'alfa',
      title: 'reporte', body: 'listo', urgent: false,
    });
    await seedSessions(fx.deps, [{
      id: 'S-EPH-OUT', project: 'alfa', ephemeral: true, enabled: true, archived: false, state: 'working',
    }]);
    assert.equal((await ingestOutbox(fx.deps)).length, 1);
    assert.equal((await storedSession(fx, 'S-EPH-OUT')).archived, true);
    assert.equal((await storedSession(fx, 'S-EPH-OUT')).enabled, false);

    const back = await fx.deps.dispatcher.dispatch({
      id: 'MSG-EPH-BACK', kind: 'message.send', from: 'NEON-ORQ', to: 'S-EPH', project: 'alfa', body: 'vuelve',
    });
    assert.match(back.prompt, /^vuelve/);
    current = await storedSession(fx, 'S-EPH');
    assert.equal(current.archived, false);
    assert.equal(current.enabled, true);
    assert.equal(current.ephemeral, true);
  } finally {
    await fx.close();
  }
});

test('P4-03 · session.archive por sessionIds valida 400, protege descubiertas y escribe RES', async () => {
  const fx = await fixture();
  try {
    attachStatus(fx.deps);
    const events = trackSessions(fx.deps);
    await seedSessions(fx.deps, [
      { id: 'S-1', project: 'alfa', state: 'working', enabled: true, archived: false, paneId: '60' },
      { id: 'claude:abc', project: 'alfa', source: 'claude', enabled: true, archived: false },
      { id: 'grok:1', project: 'alfa', source: 'grok', enabled: true, archived: false },
      { id: 'gemini:2', project: 'alfa', source: 'gemini', enabled: true, archived: false },
      { id: 'opencode:3', project: 'alfa', source: 'opencode', enabled: true, archived: false },
      { id: 'S-DISCOVERED', project: 'alfa', source: 'hub', discovered: true, enabled: true, archived: false },
    ]);
    const invalids = [
      {}, { archive: null }, { archive: {} }, { archive: { sessionIds: [] } },
      { archive: { sessionIds: [123] } }, { archive: { sessionIds: ['S-1'], idleExcept: 'x' } },
      { archive: { idleExcept: 'S-1' } }, { archive: { sessionIds: ['S-1'], silent: 'yes' } },
      { archive: { sessionIds: ['S-1'], allProjects: 1 } },
    ];
    for (const extra of invalids) {
      const body = { kind: 'session.archive', from: 'NEON-ORQ', project: 'alfa', ...extra };
      const bad = await api(fx.base, '/api/messages', { method: 'POST', body });
      assert.equal(bad.status, 400, JSON.stringify(body));
      assert.ok(Array.isArray(bad.json.errors) && bad.json.errors.length > 0);
    }

    const ids = [
      'S-1', 'claude:abc', 'grok:1', 'gemini:2', 'opencode:3',
      'S-DISCOVERED', 'claude:missing', 'MISSING-1',
    ];
    const created = await api(fx.base, '/api/messages', {
      method: 'POST',
      body: {
        id: 'ARCH-IDS', kind: 'session.archive', project: 'alfa', from: 'NEON-ORQ',
        archive: { sessionIds: ids, silent: false },
      },
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.data.message.kind, 'session.archive');
    assert.equal(created.json.data.message.to, 'ADUANA');
    const approved = await api(fx.base, '/api/messages/ARCH-IDS/approve', { method: 'POST', body: {} });
    assert.equal(approved.status, 200);
    const delivery = approved.json.data.message.delivery;
    assert.equal(delivery.delivered, true);
    assert.deepEqual(delivery.archivedIds, ['S-1']);
    assert.deepEqual(
      [...delivery.skippedIds].sort(),
      ['S-DISCOVERED', 'claude:abc', 'claude:missing', 'gemini:2', 'grok:1', 'opencode:3'],
    );
    assert.deepEqual(delivery.notFoundIds, ['MISSING-1']);
    const archived = await storedSession(fx, 'S-1');
    assert.equal(archived.archived, true);
    assert.equal(archived.enabled, false);
    for (const id of ['claude:abc', 'grok:1', 'gemini:2', 'opencode:3', 'S-DISCOVERED']) {
      const kept = await storedSession(fx, id);
      assert.equal(kept.archived, false, id);
      assert.equal(kept.enabled, true, id);
    }
    assert.ok(events.some((item) => item?.id === 'S-1' && item.archived === true));
    assert.equal(fx.execCalls.length, 0);
    assert.equal(fx.mails.length, 0);

    const pack = await readJson(path.join(fx.drive, 'alfa', 'inbox', 'RES-ARCH-IDS.json'));
    assert.equal(pack.id, 'RES-ARCH-IDS');
    assert.equal(pack.originalId, 'ARCH-IDS');
    assert.equal(pack.kind, 'session.archive');
    assert.equal(pack.status, 'completed');
    assert.deepEqual(pack.archivedIds, ['S-1']);
    assert.equal(pack.skippedIds.length, 6);
    assert.deepEqual(pack.notFoundIds, ['MISSING-1']);
    assert.ok(!Number.isNaN(Date.parse(pack.finishedAt)));
    const status = await readJson(path.join(fx.drive, 'status.json'));
    assert.equal(status.sessions.some((item) => item.id === 'S-1'), false);
    assert.equal(status.terminalBackend, 'wezterm');
  } finally {
    await fx.close();
  }
});

test('P4-03 · idleExcept archiva elegibles, respeta includeBlocked y allProjects desde bridge-agentes', async () => {
  const fx = await fixture();
  try {
    attachStatus(fx.deps);
    await seedSessions(fx.deps, [
      { id: 'S-IDLE-1', project: 'alfa', state: 'idle', enabled: true, archived: false },
      { id: 'S-IDLE-2', project: 'alfa', state: 'idle', enabled: true, archived: false },
      { id: 'S-KEEP', project: 'alfa', state: 'idle', enabled: true, archived: false },
      { id: 'S-WORK', project: 'alfa', state: 'working', enabled: true, archived: false },
      { id: 'S-ARCH', project: 'alfa', state: 'idle', enabled: false, archived: true },
      { id: 'S-BLOCK', project: 'alfa', state: 'blocked_startup', enabled: true, archived: false },
      { id: 'claude:idle', project: 'alfa', state: 'idle', source: 'claude', enabled: true, archived: false },
      { id: 'S-BETA-IDLE', project: 'beta', state: 'idle', enabled: true, archived: false },
      { id: 'S-BRIDGE-IDLE', project: 'bridge-agentes', state: 'idle', enabled: true, archived: false },
      { id: 'S-BETA-IDLE2', project: 'beta', state: 'idle', enabled: true, archived: false },
      { id: 'S-BETA-IDLE-B', project: 'beta', state: 'idle', enabled: true, archived: false },
    ]);
    const first = await postArchive(fx, 'ARCH-IDLE-1', 'alfa', { idleExcept: ['S-KEEP'], silent: true });
    assert.deepEqual(first.delivery.archivedIds, ['S-IDLE-1', 'S-IDLE-2']);
    for (const id of ['S-KEEP', 'S-WORK', 'S-BLOCK', 'claude:idle', 'S-BETA-IDLE']) {
      assert.equal((await storedSession(fx, id)).archived, false, id);
    }
    assert.equal((await storedSession(fx, 'claude:idle')).enabled, true);
    assert.equal((await storedSession(fx, 'S-ARCH')).archived, true);
    assert.equal((await storedSession(fx, 'S-ARCH')).enabled, false);

    const blocked = await postArchive(fx, 'ARCH-IDLE-2', 'alfa', {
      idleExcept: [], includeBlocked: true, silent: true,
    });
    assert.deepEqual(blocked.delivery.archivedIds, ['S-KEEP', 'S-BLOCK']);
    assert.equal((await storedSession(fx, 'S-KEEP')).archived, true);
    assert.equal((await storedSession(fx, 'S-KEEP')).enabled, false);
    assert.equal((await storedSession(fx, 'S-BLOCK')).archived, true);

    const ignored = await postArchive(fx, 'ARCH-IDLE-3', 'alfa', {
      idleExcept: [], allProjects: true, silent: true,
    });
    assert.deepEqual(ignored.delivery.archivedIds, []);
    for (const id of ['S-BETA-IDLE', 'S-BETA-IDLE2', 'S-BRIDGE-IDLE']) {
      assert.equal((await storedSession(fx, id)).archived, false, id);
    }

    const all = await postArchive(fx, 'ARCH-IDLE-4', 'bridge-agentes', {
      idleExcept: [], allProjects: true, silent: true,
    });
    assert.deepEqual(
      [...all.delivery.archivedIds].sort(),
      ['S-BETA-IDLE', 'S-BETA-IDLE-B', 'S-BETA-IDLE2', 'S-BRIDGE-IDLE'],
    );
    for (const id of ['S-BETA-IDLE', 'S-BETA-IDLE-B', 'S-BETA-IDLE2', 'S-BRIDGE-IDLE']) {
      assert.equal((await storedSession(fx, id)).archived, true, id);
      assert.equal((await storedSession(fx, id)).enabled, false, id);
    }
    assert.equal((await storedSession(fx, 'S-WORK')).archived, false);
    assert.equal((await storedSession(fx, 'claude:idle')).archived, false);
    assert.equal((await storedSession(fx, 'claude:idle')).enabled, true);
    assert.equal(fx.execCalls.length, 0);
  } finally {
    await fx.close();
  }
});

test('P4-03 · autoMode auto-aprueba session.archive desde outbox y API; silent omite el ping', async () => {
  const fx = await fixture({ dryRun: false });
  try {
    attachStatus(fx.deps);
    fx.deps.autoMode = { active: true };
    await seedSessions(fx.deps, [
      { id: 'S-AUTO-1', project: 'alfa', state: 'working', enabled: true, archived: false },
      { id: 'S-AUTO-SILENT', project: 'alfa', state: 'working', enabled: true, archived: false },
      { id: 'S-AUTO-API', project: 'alfa', state: 'working', enabled: true, archived: false },
    ]);
    const outbox = await dropOutbox(fx, 'archive-auto-1.json', {
      id: 'ARCH-AUTO-1', kind: 'session.archive', project: 'alfa', from: 'NEON-ORQ', to: 'ADUANA',
      phase: 'P0', title: 'Archivar sesiones terminadas', body: 'Motivo opcional',
      archive: { sessionIds: ['S-AUTO-1'], silent: false },
    });
    await writeFile(path.join(outbox, 'archive-auto-2.json'), JSON.stringify({
      id: 'ARCH-AUTO-SILENT', kind: 'session.archive', project: 'alfa', from: 'NEON-ORQ', to: 'ADUANA',
      archive: { sessionIds: ['S-AUTO-SILENT'], silent: true },
    }));

    const ingested = await ingestOutbox(fx.deps);
    assert.equal(ingested.length, 2);
    assert.equal(existsSync(path.join(outbox, 'archive-auto-1.json')), false);
    assert.equal(existsSync(path.join(outbox, 'archive-auto-2.json')), false);
    assert.equal(existsSync(path.join(fx.drive, 'alfa', 'ingested', 'archive-auto-1.json')), true);
    assert.equal(existsSync(path.join(fx.drive, 'alfa', 'ingested', 'archive-auto-2.json')), true);
    const data = await fx.deps.queue.read();
    for (const id of ['ARCH-AUTO-1', 'ARCH-AUTO-SILENT']) {
      const message = data.messages.find((item) => item.id === id);
      assert.equal(message.status, 'approved', id);
      assert.equal(message.autoApproved, true, id);
      assert.equal(message.delivery.delivered, true, id);
      assert.equal(message.delivery.autoApproved, true, id);
    }
    for (const id of ['S-AUTO-1', 'S-AUTO-SILENT']) {
      assert.equal((await storedSession(fx, id)).archived, true, id);
      assert.equal((await storedSession(fx, id)).enabled, false, id);
    }
    const res1 = await readJson(path.join(fx.drive, 'alfa', 'inbox', 'RES-ARCH-AUTO-1.json'));
    assert.equal(res1.status, 'completed');
    assert.deepEqual(res1.archivedIds, ['S-AUTO-1']);
    const res2 = await readJson(path.join(fx.drive, 'alfa', 'inbox', 'RES-ARCH-AUTO-SILENT.json'));
    assert.deepEqual(res2.archivedIds, ['S-AUTO-SILENT']);
    assert.equal(fx.mails.length, 1);
    assert.equal(fx.mails[0].subject, '[T] alfa/RES-ARCH-AUTO-1');

    const created = await api(fx.base, '/api/messages', {
      method: 'POST',
      body: {
        id: 'ARCH-AUTO-API', kind: 'session.archive', project: 'alfa', from: 'NEON-ORQ', to: 'ADUANA',
        archive: { sessionIds: ['S-AUTO-API'], silent: true },
      },
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.data.message.status, 'approved');
    assert.equal(created.json.data.message.autoApproved, true);
    assert.deepEqual(created.json.data.message.delivery.archivedIds, ['S-AUTO-API']);
    assert.equal((await storedSession(fx, 'S-AUTO-API')).archived, true);
    assert.equal(fx.mails.length, 1);
    assert.equal(existsSync(path.join(fx.drive, 'alfa', 'inbox', 'RES-ARCH-AUTO-API.json')), true);
    assert.equal(fx.execCalls.length, 0);
  } finally {
    await fx.close();
  }
});

test('P4-03 · outbox inválido de session.archive y spawn.ephemeral no booleano va a failed/', async () => {
  const fx = await fixture();
  try {
    const outbox = await dropOutbox(fx, 'archive-bad-1.json', {
      id: 'ARCH-BAD-1', kind: 'session.archive', project: 'alfa', from: 'NEON-ORQ', to: 'ADUANA',
    });
    await writeFile(path.join(outbox, 'archive-bad-2.json'), JSON.stringify({
      id: 'ARCH-BAD-2', kind: 'session.archive', project: 'alfa', from: 'NEON-ORQ',
      archive: { sessionIds: [] },
    }));
    await writeFile(path.join(outbox, 'cmd-session-bad-eph.json'), JSON.stringify({
      id: 'CMD-BAD-EPH', kind: 'session.spawn', project: 'alfa', from: 'NEON-ORQ', to: 'ADUANA',
      spawn: {
        tool: 'OpenCode Go', model: MODEL, role: 'EJECUTOR', phase: 'P2',
        repo: fx.root, animal: 'frog', ephemeral: 'yes',
      },
    }));
    await ingestOutbox(fx.deps);
    await ingestOutbox(fx.deps);
    const failedDir = path.join(fx.drive, 'alfa', 'failed');
    for (const name of ['archive-bad-1.json', 'archive-bad-2.json', 'cmd-session-bad-eph.json']) {
      assert.equal(existsSync(path.join(failedDir, name)), true, name);
      assert.equal(existsSync(path.join(outbox, name)), false, name);
    }
    assert.equal((await fx.deps.queue.read()).messages.length, 0);
  } finally {
    await fx.close();
  }
});
