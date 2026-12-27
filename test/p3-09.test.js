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

function relayBody(extra = {}) {
  return {
    kind: 'neon.relay',
    project: 'alfa',
    targetProject: 'beta',
    from: 'OPENCODE-ALFA',
    to: 'NEON-BETA',
    phase: 'P2',
    title: 'Handoff Neon',
    body: 'Paquete entre proyectos',
    urgent: false,
    attachments: [],
    ...extra,
  };
}

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-p309-'));
  const deps = makeDeps(root, { watcherGraceMs: 0 });
  deps.config.smtp = { tag: 'T', to: 'neon@test' };
  const mails = [];
  deps.dispatcher = createDispatcher({
    config: deps.config,
    sessions: deps.sessions,
    hub: deps.hub,
    sendMail: async (mail) => {
      mails.push(mail);
    },
    sleep: async () => {},
  });
  const server = await listen(deps);
  const drive = deps.config.bridge.driveDir;
  return {
    root,
    deps,
    drive,
    mails,
    base: server.base,
    inbox: (project, name) => path.join(drive, project, 'inbox', name),
    async close() {
      await server.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

async function outboxOf(fx, project) {
  const dir = path.join(fx.drive, project, 'outbox');
  await mkdir(dir, { recursive: true });
  return dir;
}

test('P3-09 · neon.relay válido: inbox destino, asunto exacto y outbox -> ingested', async () => {
  const fx = await fixture();
  try {
    await mkdir(path.join(fx.drive, 'beta', 'inbox'), { recursive: true });
    const outbox = await outboxOf(fx, 'alfa');
    await writeFile(path.join(outbox, 'relay-R1.json'), JSON.stringify({
      id: 'relay-R1',
      kind: 'neon.relay',
      project: 'alfa',
      targetProject: 'beta',
      from: 'OPENCODE-ALFA',
      to: 'NEON-BETA',
      phase: 'P2',
      title: 'Handoff de lote',
      body: 'Continúa el lote en beta',
      urgent: false,
      attachments: [{ path: 'docs/handoff.md', content: '# handoff', included: true }],
    }));

    const ingested = await ingestOutbox(fx.deps);
    assert.equal(ingested.length, 1);
    assert.equal(ingested[0].kind, 'neon.relay');
    assert.equal(ingested[0].targetProject, 'beta');
    assert.equal(existsSync(path.join(outbox, 'relay-R1.json')), false);
    assert.equal(existsSync(path.join(fx.drive, 'alfa', 'ingested', 'relay-R1.json')), true);

    const listed = await api(fx.base, '/api/messages?kind=neon.relay');
    assert.equal(listed.status, 200);
    assert.deepEqual(listed.json.data.messages.map((item) => item.id), ['relay-R1']);
    const other = await api(fx.base, '/api/messages?kind=message.send');
    assert.equal(other.json.data.messages.some((item) => item.id === 'relay-R1'), false);

    const approved = await api(fx.base, '/api/messages/relay-R1/approve', { method: 'POST', body: {} });
    assert.equal(approved.status, 200, JSON.stringify(approved.json));
    const message = approved.json.data.message;
    assert.equal(message.status, 'approved');
    assert.equal(message.delivery.backend, 'neon-relay');
    assert.equal(message.delivery.delivered, true);

    const file = fx.inbox('beta', 'MSG-RELAY-R1.json');
    assert.equal(existsSync(file), true);
    const pack = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(pack.id, 'MSG-RELAY-R1');
    assert.equal(pack.kind, 'neon.relay');
    assert.equal(pack.project, 'beta');
    assert.equal(pack.fromProject, 'alfa');
    assert.equal(pack.from, 'OPENCODE-ALFA');
    assert.equal(pack.to, 'NEON-BETA');
    assert.equal(pack.phase, 'P2');
    assert.equal(pack.title, 'Handoff de lote');
    assert.equal(pack.body, 'Continúa el lote en beta');
    assert.equal(pack.urgent, false);
    assert.deepEqual(pack.attachments, [{ path: 'docs/handoff.md', content: '# handoff' }]);
    assert.ok(pack.approvedAt);

    assert.equal(fx.mails.length, 1);
    assert.equal(fx.mails[0].subject, '[BRIDGE-NEON] beta/MSG-RELAY-R1');
  } finally {
    await fx.close();
  }
});

test('P3-09 · la API responde 400 con slug inválido, inbox inexistente o auto-bucle', async () => {
  const fx = await fixture();
  try {
    await mkdir(path.join(fx.drive, 'beta', 'inbox'), { recursive: true });

    const traversal = await api(fx.base, '/api/messages', {
      method: 'POST',
      body: relayBody({ targetProject: '../beta' }),
    });
    assert.equal(traversal.status, 400);
    assert.ok(traversal.json.errors.some((error) => error.field === 'targetProject'));

    const uppercase = await api(fx.base, '/api/messages', {
      method: 'POST',
      body: relayBody({ targetProject: 'Beta' }),
    });
    assert.equal(uppercase.status, 400);
    assert.ok(uppercase.json.errors.some((error) => error.field === 'targetProject'));

    const reserved = await api(fx.base, '/api/messages', {
      method: 'POST',
      body: relayBody({ targetProject: 'outbox' }),
    });
    assert.equal(reserved.status, 400);

    const missing = await api(fx.base, '/api/messages', {
      method: 'POST',
      body: relayBody({ targetProject: 'gamma' }),
    });
    assert.equal(missing.status, 400);
    assert.match(missing.json.message, /inbox inexistente/i);

    const loop = await api(fx.base, '/api/messages', {
      method: 'POST',
      body: relayBody({ targetProject: 'alfa' }),
    });
    assert.equal(loop.status, 400);
    assert.ok(loop.json.errors.some(
      (error) => error.field === 'targetProject' && /auto-bucle|mismo proyecto/i.test(error.message),
    ));
  } finally {
    await fx.close();
  }
});

test('P3-09 · Drive manda a failed/ el slug inválido, el inbox inexistente y el auto-bucle', async () => {
  const fx = await fixture();
  try {
    await mkdir(path.join(fx.drive, 'beta', 'inbox'), { recursive: true });
    const outbox = await outboxOf(fx, 'alfa');
    const base = {
      kind: 'neon.relay',
      project: 'alfa',
      from: 'OPENCODE-ALFA',
      to: 'NEON-BETA',
      title: 'Relay roto',
      body: 'no debe entrar a la cola',
    };
    await writeFile(path.join(outbox, 'relay-bad.json'), JSON.stringify({
      ...base, id: 'relay-bad', targetProject: '../beta',
    }));
    await writeFile(path.join(outbox, 'relay-missing.json'), JSON.stringify({
      ...base, id: 'relay-missing', targetProject: 'gamma',
    }));
    await writeFile(path.join(outbox, 'relay-loop.json'), JSON.stringify({
      ...base, id: 'relay-loop', targetProject: 'alfa',
    }));

    const ingested = await ingestOutbox(fx.deps);
    assert.equal(ingested.length, 0);
    // P3-11: dos lecturas estables antes de mover a failed/.
    await ingestOutbox(fx.deps);
    for (const name of ['relay-bad.json', 'relay-missing.json', 'relay-loop.json']) {
      assert.equal(existsSync(path.join(fx.drive, 'alfa', 'failed', name)), true, name);
    }
    const queue = await fx.deps.queue.read();
    assert.equal(queue.messages.length, 0);
  } finally {
    await fx.close();
  }
});

test('P3-09 · devolver un neon.relay escribe RET-* en el inbox de origen y manda ping', async () => {
  const fx = await fixture();
  try {
    await mkdir(path.join(fx.drive, 'beta', 'inbox'), { recursive: true });
    const created = await api(fx.base, '/api/messages', {
      method: 'POST',
      body: relayBody({ id: 'MSG-RET-RELAY' }),
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.data.message.status, 'pending');

    const returned = await api(fx.base, '/api/messages/MSG-RET-RELAY/return', {
      method: 'POST',
      body: { note: 'falta el contexto del lote' },
    });
    assert.equal(returned.status, 200);
    assert.equal(returned.json.data.message.status, 'returned');

    const file = fx.inbox('alfa', 'RET-MSG-RET-RELAY.json');
    assert.equal(existsSync(file), true);
    const pack = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(pack.originalId, 'MSG-RET-RELAY');
    assert.equal(pack.status, 'returned');
    assert.equal(pack.note, 'falta el contexto del lote');

    assert.equal(fx.mails.length, 1);
    assert.equal(fx.mails[0].subject, '[T] alfa/RET-MSG-RET-RELAY');
    assert.match(fx.mails[0].text, /falta el contexto del lote/);

    const target = fx.inbox('beta', 'MSG-RELAY-MSG-RET-RELAY.json');
    assert.equal(existsSync(target), false);
  } finally {
    await fx.close();
  }
});

test('P3-09 · autoMode aprueba neon.relay y status.json registra backend neon-relay', async () => {
  const fx = await fixture();
  try {
    await mkdir(path.join(fx.drive, 'beta', 'inbox'), { recursive: true });
    fx.deps.autoMode = { active: true };
    fx.deps.statusPublisher = createStatusPublisher({
      config: fx.deps.config,
      sessions: fx.deps.sessions,
      hub: fx.deps.hub,
      isTriggerActive: () => true,
      isAutoModeActive: () => fx.deps.autoMode.active === true,
    });

    const created = await api(fx.base, '/api/messages', {
      method: 'POST',
      body: relayBody({ id: 'MSG-AUTO-RELAY' }),
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    assert.equal(created.json.data.message.status, 'approved');
    assert.equal(created.json.data.message.autoApproved, true);
    assert.equal(created.json.data.message.delivery.backend, 'neon-relay');
    assert.equal(created.json.data.message.delivery.autoApproved, true);
    assert.equal(existsSync(fx.inbox('beta', 'MSG-RELAY-MSG-AUTO-RELAY.json')), true);
    assert.equal(fx.mails.length, 1);
    assert.equal(fx.mails[0].subject, '[BRIDGE-NEON] beta/MSG-RELAY-MSG-AUTO-RELAY');

    const global = JSON.parse(await readFile(path.join(fx.drive, 'status.json'), 'utf8'));
    const dispatch = global.recentDispatches.find((item) => item.id === 'MSG-AUTO-RELAY');
    assert.ok(dispatch);
    assert.equal(dispatch.backend, 'neon-relay');
    assert.equal(dispatch.kind, 'neon.relay');
    assert.equal(dispatch.ok, true);
    assert.equal(global.terminalBackend, 'wezterm');

    const alfa = JSON.parse(await readFile(path.join(fx.drive, 'alfa', 'status.json'), 'utf8'));
    assert.equal(alfa.recentDispatches.some((item) => item.id === 'MSG-AUTO-RELAY'), true);

    // autoRelay:false desacopla neon.relay del modo AUTO general.
    fx.deps.config.bridge.autoRelay = false;
    const manual = await api(fx.base, '/api/messages', {
      method: 'POST',
      body: relayBody({ id: 'MSG-MANUAL-RELAY' }),
    });
    assert.equal(manual.status, 201);
    assert.equal(manual.json.data.message.status, 'pending');
  } finally {
    await fx.close();
  }
});

test('P3-09 · autoRelay:true aprueba neon.relay aunque autoMode esté apagado', async () => {
  const fx = await fixture();
  try {
    await mkdir(path.join(fx.drive, 'beta', 'inbox'), { recursive: true });
    fx.deps.autoMode = { active: false };
    fx.deps.config.bridge.autoRelay = true;
    const outbox = await outboxOf(fx, 'alfa');
    await writeFile(path.join(outbox, 'relay-auto-flag.json'), JSON.stringify({
      id: 'relay-auto-flag',
      kind: 'neon.relay',
      project: 'alfa',
      targetProject: 'beta',
      from: 'OPENCODE-ALFA',
      to: 'NEON-BETA',
      title: 'Auto por flag',
      body: 'solo el flag manda',
    }));

    await ingestOutbox(fx.deps);
    const stored = await fx.deps.queue.read();
    const message = stored.messages.find((item) => item.id === 'relay-auto-flag');
    assert.equal(message.status, 'approved');
    assert.equal(message.autoApproved, true);
    assert.equal(message.delivery.backend, 'neon-relay');
    assert.equal(existsSync(fx.inbox('beta', 'MSG-RELAY-auto-flag.json')), true);
  } finally {
    await fx.close();
  }
});
