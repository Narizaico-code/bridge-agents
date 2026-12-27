'use strict';

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { batchStoreFor, sweepBatches } from '../src/batches.js';
import { bridgeContext } from '../src/bridge-results.js';
import { createDispatcher } from '../src/dispatcher.js';
import { ingestOutbox } from '../helpers/drive-watcher.js';
import { createSessionRecord } from '../src/sessions/session.model.js';
import { api, listen, makeDeps } from '../test-helpers/harness.js';

async function fixture(extra = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-batch-'));
  const deps = makeDeps(root, { watcherGraceMs: 0, ...extra });
  const mails = [];
  deps.batches = batchStoreFor(deps);
  deps.dispatcher = createDispatcher({
    config: deps.config,
    sessions: deps.sessions,
    hub: deps.hub,
    batches: deps.batches,
    sendMail: async (mail) => {
      mails.push(mail);
    },
    runCmdExec: async () => ({ code: 0, stdout: 'ok', stderr: '', timedOut: false }),
  });
  const server = await listen(deps);
  return {
    root,
    deps,
    mails,
    base: server.base,
    inbox: (project, name) => path.join(deps.config.bridge.driveDir, project, 'inbox', name),
    async batch(id) {
      const data = await deps.batches.read();
      return (data.batches || []).find((entry) => entry.id === id) || null;
    },
    async drop() {
      await server.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

function messageBody(id, extra = {}) {
  return {
    id,
    from: 'LOCAL-1',
    to: 'NEON-ORQ',
    project: 'alfa',
    body: `cuerpo de ${id}`,
    ...extra,
  };
}

async function createAndApprove(fx, body) {
  const created = await api(fx.base, '/api/messages', { method: 'POST', body });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const approved = await api(fx.base, `/api/messages/${body.id}/approve`, { method: 'POST', body: {} });
  assert.equal(approved.status, 200, JSON.stringify(approved.json));
  return approved.json.data.message;
}

test('barrera normal: 2 esperadas, 0 correos con la primera y 1 solo con la segunda', async () => {
  const fx = await fixture();
  try {
    await api(fx.base, '/api/messages', {
      method: 'POST',
      body: messageBody('MSG-OLA-OPEN', { batch: { id: 'OLA-1', expected: 2, timeoutMin: 45 } }),
    });
    const opened = await fx.batch('OLA-1');
    assert.equal(opened.status, 'open');
    assert.equal(opened.expected, 2);
    assert.deepEqual(opened.expectedIds, ['MSG-OLA-OPEN']);

    const first = await createAndApprove(fx, messageBody('MSG-OLA-R1', { batchId: 'OLA-1' }));
    assert.equal(fx.mails.length, 0);
    assert.equal(first.delivery.retained, true);
    assert.equal(existsSync(fx.inbox('alfa', 'MSG-OLA-R1.json')), true);
    assert.equal(existsSync(fx.inbox('alfa', 'BATCH-OLA-1.json')), false);

    const second = await createAndApprove(fx, messageBody('MSG-OLA-R2', { batchId: 'OLA-1' }));
    assert.equal(fx.mails.length, 1);
    assert.match(fx.mails[0].subject, /^\[[^\]]+\] alfa\/BATCH-OLA-1$/);
    assert.equal(second.delivery.retained, false);

    const manifestFile = fx.inbox('alfa', 'BATCH-OLA-1.json');
    assert.equal(existsSync(manifestFile), true);
    const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
    assert.equal(manifest.id, 'BATCH-OLA-1');
    assert.equal(manifest.kind, 'batch.summary');
    assert.equal(manifest.reason, 'completed');
    assert.equal(manifest.receivedIds.length, 2);
    assert.deepEqual(manifest.receivedIds, ['MSG-OLA-R1', 'MSG-OLA-R2']);
    assert.equal(manifest.missingCount, 0);
    assert.equal(manifest.items.length, 2);
    assert.equal(manifest.items[0].status, 'approved');
    assert.equal((await fx.batch('OLA-1')).status, 'flushed');
  } finally {
    await fx.drop();
  }
});

test('timeout: el barrido libera el lote con reason=timeout y un único correo', async () => {
  const fx = await fixture();
  try {
    await api(fx.base, '/api/messages', {
      method: 'POST',
      body: messageBody('MSG-T-OPEN', { batch: { id: 'OLA-T', expected: 2, timeoutMin: 0.001 } }),
    });
    await createAndApprove(fx, messageBody('MSG-T-R1', { batchId: 'OLA-T' }));
    assert.equal(fx.mails.length, 0);

    await new Promise((resolve) => setTimeout(resolve, 90));
    const flushed = await sweepBatches(fx.deps);
    assert.equal(flushed.length, 1);
    assert.equal(fx.mails.length, 1);
    assert.match(fx.mails[0].subject, /^\[[^\]]+\] alfa\/BATCH-OLA-T$/);

    const manifest = JSON.parse(await readFile(fx.inbox('alfa', 'BATCH-OLA-T.json'), 'utf8'));
    assert.equal(manifest.reason, 'timeout');
    assert.equal(manifest.missingCount, 1);
    assert.deepEqual(manifest.receivedIds, ['MSG-T-R1']);

    // Idempotencia: un lote ya volcado nunca vuelve a disparar correo.
    await sweepBatches(fx.deps);
    assert.equal(fx.mails.length, 1);
  } finally {
    await fx.drop();
  }
});

test('urgent y RET-* avisan de inmediato aunque el lote siga abierto', async () => {
  const fx = await fixture();
  try {
    await api(fx.base, '/api/messages', {
      method: 'POST',
      body: messageBody('MSG-U-OPEN', { batch: { id: 'OLA-U', expected: 3, timeoutMin: 45 } }),
    });
    await createAndApprove(fx, messageBody('MSG-U-R1', { batchId: 'OLA-U', urgent: true }));
    assert.equal(fx.mails.length, 1);
    assert.match(fx.mails[0].subject, /MSG-U-R1$/);

    await api(fx.base, '/api/messages', {
      method: 'POST',
      body: {
        id: 'MSG-RET-B',
        from: 'NEON-ORQ',
        to: 'LOCAL-1',
        project: 'alfa',
        body: 'orden que el humano devuelve',
        batchId: 'OLA-U',
      },
    });
    const returned = await api(fx.base, '/api/messages/MSG-RET-B/return', {
      method: 'POST',
      body: { note: 'falta contexto' },
    });
    assert.equal(returned.status, 200);
    assert.equal(fx.mails.length, 2);
    assert.match(fx.mails[1].subject, /alfa\/RET-MSG-RET-B$/);

    const open = await fx.batch('OLA-U');
    assert.equal(open.status, 'open');
    assert.deepEqual(open.receivedIds, ['MSG-U-R1']);
  } finally {
    await fx.drop();
  }
});

test('retrocompatibilidad: un mensaje sin batch manda su ping individual normal', async () => {
  const fx = await fixture();
  try {
    await createAndApprove(fx, messageBody('MSG-PLAIN'));
    assert.equal(fx.mails.length, 1);
    assert.match(fx.mails[0].subject, /^\[[^\]]+\] alfa\/MSG-PLAIN$/);
    const data = await fx.deps.batches.read();
    assert.deepEqual(data.batches, []);
    assert.equal(existsSync(fx.inbox('alfa', 'MSG-PLAIN.json')), true);
  } finally {
    await fx.drop();
  }
});

test('RES-* de cmd.run también se acumulan en la barrera', async () => {
  const fx = await fixture();
  try {
    const cmdBody = (id) => ({
      id,
      from: 'NEON-ORQ',
      to: 'ADUANA',
      kind: 'cmd.run',
      project: 'alfa',
      cmd: { cwd: 'C:\\tmp', command: 'dir' },
      batch: { id: 'OLA-CMD', expected: 2, timeoutMin: 45 },
    });
    await api(fx.base, '/api/messages', { method: 'POST', body: cmdBody('CMD-B1') });
    await createAndApprove(fx, cmdBody('CMD-B2'));
    assert.equal(fx.mails.length, 0);
    assert.equal(existsSync(fx.inbox('alfa', 'RES-CMD-B2.json')), true);

    await createAndApprove(fx, cmdBody('CMD-B3'));
    assert.equal(fx.mails.length, 1);
    assert.match(fx.mails[0].subject, /BATCH-OLA-CMD$/);
    const manifest = JSON.parse(await readFile(fx.inbox('alfa', 'BATCH-OLA-CMD.json'), 'utf8'));
    assert.deepEqual(manifest.receivedIds, ['RES-CMD-B2', 'RES-CMD-B3']);
    assert.equal(manifest.items[0].exitCode, 0);
  } finally {
    await fx.drop();
  }
});

test('validación: batch.id con traversal se rechaza y en outbox va a failed', async () => {
  const fx = await fixture();
  try {
    const traversal = await api(fx.base, '/api/messages', {
      method: 'POST',
      body: messageBody('MSG-BAD-BATCH', { batch: { id: '../evil', expected: 1 } }),
    });
    assert.equal(traversal.status, 400);
    assert.ok(traversal.json.errors.some((error) => error.field === 'batch.id'));

    const badExpected = await api(fx.base, '/api/messages', {
      method: 'POST',
      body: messageBody('MSG-BAD-EXPECTED', { batch: { id: 'OLA-X', expected: 0 } }),
    });
    assert.equal(badExpected.status, 400);
    assert.ok(badExpected.json.errors.some((error) => error.field === 'batch.expected'));

    const outbox = path.join(fx.deps.config.bridge.driveDir, 'outbox');
    await mkdir(outbox, { recursive: true });
    await writeFile(path.join(outbox, 'batch-malo.json'), JSON.stringify(
      messageBody('MSG-OUTBOX-BAD', { batch: { id: '../salir', expected: 1 } }),
    ));
    await ingestOutbox(fx.deps);
    // P3-11: dos lecturas estables antes de mover a failed/.
    await ingestOutbox(fx.deps);
    assert.equal(existsSync(path.join(fx.deps.config.bridge.driveDir, 'failed', 'batch-malo.json')), true);
    const queue = await fx.deps.queue.read();
    assert.equal(queue.messages.some((message) => message.id === 'MSG-OUTBOX-BAD'), false);
  } finally {
    await fx.drop();
  }
});

test('autoMode: message.send hacia NEON-ORQ se auto-aprueba y respeta la barrera', async () => {
  const fx = await fixture({ autoMode: true });
  try {
    // La orden de NEON abre el lote; los reportes locales llegan después.
    await api(fx.base, '/api/messages', {
      method: 'POST',
      body: messageBody('MSG-AUTO-OPEN', {
        from: 'NEON-ORQ',
        to: 'LOCAL-1',
        batch: { id: 'OLA-AUTO', expected: 2, timeoutMin: 45 },
      }),
    });

    const first = await api(fx.base, '/api/messages', {
      method: 'POST',
      body: messageBody('MSG-AUTO-R1', { batchId: 'OLA-AUTO' }),
    });
    assert.equal(first.status, 201);
    assert.equal(first.json.data.message.status, 'approved');
    assert.equal(first.json.data.message.delivery.autoApproved, true);
    assert.equal(first.json.data.message.delivery.retained, true);
    assert.equal(fx.mails.length, 0);

    const second = await api(fx.base, '/api/messages', {
      method: 'POST',
      body: messageBody('MSG-AUTO-R2', { batchId: 'OLA-AUTO' }),
    });
    assert.equal(second.json.data.message.status, 'approved');
    assert.equal(second.json.data.message.delivery.autoApproved, true);
    assert.equal(fx.mails.length, 1);
    assert.match(fx.mails[0].subject, /BATCH-OLA-AUTO$/);

    // cmd.run nunca se auto-aprueba por esta vía, aunque el destino sea la aduana.
    const cmd = await api(fx.base, '/api/messages', {
      method: 'POST',
      body: {
        id: 'CMD-AUTO-NO',
        from: 'NEON-ORQ',
        to: 'ADUANA',
        kind: 'cmd.run',
        project: 'alfa',
        cmd: { cwd: 'C:\\tmp', command: 'dir' },
      },
    });
    assert.equal(cmd.status, 201);
    assert.equal(cmd.json.data.message.status, 'pending');
    assert.equal(fx.mails.length, 1);
  } finally {
    await fx.drop();
  }
});

test('batchId viaja en la cabecera, la sesión y se hereda si el mensaje no lo trae', async () => {
  assert.match(
    bridgeContext({ project: 'alfa', to: 'LOCAL-9', from: 'NEON-ORQ', batchId: 'OLA-9' }),
    /\| batchId=OLA-9\]/,
  );
  assert.equal(
    bridgeContext({ project: 'alfa', to: 'LOCAL-9', from: 'NEON-ORQ' }).includes('batchId='),
    false,
  );
  assert.equal(createSessionRecord({ id: 'LOCAL-9', batchId: 'OLA-9' }).batchId, 'OLA-9');
  assert.equal(createSessionRecord({ id: 'LOCAL-8' }).batchId, undefined);

  const fx = await fixture();
  try {
    await fx.deps.sessions.update((data) => {
      data.sessions.push({ id: 'LOCAL-9', batchId: 'OLA-9', enabled: true });
      return data;
    });
    const created = await api(fx.base, '/api/messages', {
      method: 'POST',
      body: { id: 'MSG-HEREDA', from: 'LOCAL-9', to: 'NEON-ORQ', project: 'alfa', body: 'sin lote explícito' },
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.data.message.batchId, 'OLA-9');
    assert.equal(created.json.data.message.batchInherited, true);
  } finally {
    await fx.drop();
  }
});
