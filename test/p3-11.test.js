'use strict';

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { batchStoreFor, createBatchService, sweepBatches } from '../src/batches.js';
import { createCmdDispatch } from '../src/cmd-dispatch.js';
import { createDispatcher } from '../src/dispatcher.js';
import { ingestOutbox } from '../helpers/drive-watcher.js';
import {
  isTransientSmtpError, sanitizeSmtpBody, sanitizeSmtpHeader, sanitizeSubject, sendSmtpMail,
} from '../src/smtp.js';
import { api, listen, makeDeps } from '../test-helpers/harness.js';

async function fixture(extra = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-p311-'));
  const deps = makeDeps(root, { watcherGraceMs: 0, failedAlertThrottleMs: 0, ...extra });
  const mails = [];
  const state = { failures: 0 };
  deps.batches = batchStoreFor(deps);
  deps.dispatcher = createDispatcher({
    config: deps.config,
    sessions: deps.sessions,
    hub: deps.hub,
    batches: deps.batches,
    sendMail: async (mail) => {
      if (state.failures > 0) {
        state.failures -= 1;
        throw new Error('SMTP temporal');
      }
      mails.push(mail);
    },
    runCmdExec: async () => ({ code: 0, stdout: 'ok', stderr: '', timedOut: false }),
    sleep: async () => {},
  });
  const server = await listen(deps);
  return {
    root,
    deps,
    mails,
    state,
    base: server.base,
    drive: deps.config.bridge.driveDir,
    outbox: (project = '') => path.join(deps.config.bridge.driveDir, project, 'outbox'),
    inbox: (project = '') => path.join(deps.config.bridge.driveDir, project, 'inbox'),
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

function cmdBody(id, command, extra = {}) {
  return {
    id,
    from: 'NEON-ORQ',
    to: 'ADUANA',
    kind: 'cmd.run',
    project: 'alfa',
    cmd: { cwd: 'C:\\tmp', command },
    ...extra,
  };
}

function spawnBody(id, initialPrompt) {
  return {
    id,
    from: 'NEON-ORQ',
    to: 'LOCAL-1',
    kind: 'session.spawn',
    project: 'alfa',
    spawn: {
      tool: 'OpenCode Go',
      model: 'opencode-go/deepseek-v4.1-flash',
      role: 'EJECUTOR',
      phase: 'P2',
      repo: 'C:\\repo',
      animal: 'frog',
      initialPrompt,
    },
  };
}

async function createAndApprove(fx, body) {
  const created = await api(fx.base, '/api/messages', { method: 'POST', body });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const approved = await api(fx.base, `/api/messages/${body.id}/approve`, { method: 'POST', body: {} });
  assert.equal(approved.status, 200, JSON.stringify(approved.json));
  return approved.json.data.message;
}

test('P3-11 · cmd.command de 5000 se conserva y >32000 se rechaza sin slice', async () => {
  const fx = await fixture();
  try {
    const ok = await api(fx.base, '/api/messages', {
      method: 'POST',
      body: cmdBody('CMD-5K', 'x'.repeat(5000)),
    });
    assert.equal(ok.status, 201, JSON.stringify(ok.json));
    assert.equal(ok.json.data.message.cmd.command.length, 5000);

    const long = await api(fx.base, '/api/messages', {
      method: 'POST',
      body: cmdBody('CMD-32K', 'x'.repeat(32001)),
    });
    assert.equal(long.status, 400);
    const error = long.json.errors.find((item) => item.field === 'cmd.command');
    assert.ok(error, JSON.stringify(long.json));
    assert.match(error.message, /32001/);
    assert.match(error.message, /32000/);
    const stored = await fx.deps.queue.read();
    assert.equal(stored.messages.some((message) => message.id === 'CMD-32K'), false);

    const bodyOk = await api(fx.base, '/api/messages', {
      method: 'POST',
      body: { id: 'MSG-BODY-OK', from: 'NEON-ORQ', to: 'LOCAL-1', project: 'alfa', body: 'z'.repeat(200_001) },
    });
    assert.equal(bodyOk.status, 201);
    const bodyLong = await api(fx.base, '/api/messages', {
      method: 'POST',
      body: { id: 'MSG-BODY-LONG', from: 'NEON-ORQ', to: 'LOCAL-1', project: 'alfa', body: 'z'.repeat(500_001) },
    });
    assert.equal(bodyLong.status, 400);
    assert.ok(bodyLong.json.errors.some((item) => item.field === 'body' && /500001/.test(item.message)));

    const titled = await api(fx.base, '/api/messages', {
      method: 'POST',
      body: {
        id: 'MSG-TITLE',
        from: 'NEON-ORQ',
        to: 'LOCAL-1',
        project: 'alfa',
        title: 'linea1\r\nlinea2'.repeat(60),
        body: 'titulo saneado',
      },
    });
    assert.equal(titled.status, 201);
    const title = titled.json.data.message.title;
    assert.equal(/[\r\n]/.test(title), false);
    assert.ok(title.length <= 250);
  } finally {
    await fx.drop();
  }
});

test('P3-11 · initialPrompt acepta 32000 y rechaza 32001 con longitud recibida', async () => {
  const fx = await fixture();
  try {
    const exact = await api(fx.base, '/api/messages', {
      method: 'POST',
      body: spawnBody('CMD-PROMPT-32K', 'p'.repeat(32000)),
    });
    assert.equal(exact.status, 201, JSON.stringify(exact.json));
    assert.equal(exact.json.data.message.spawn.initialPrompt.length, 32000);

    const tooLong = await api(fx.base, '/api/messages', {
      method: 'POST',
      body: spawnBody('CMD-PROMPT-BIG', 'p'.repeat(32001)),
    });
    assert.equal(tooLong.status, 400);
    const error = tooLong.json.errors.find((item) => item.field === 'spawn.initialPrompt');
    assert.ok(error, JSON.stringify(tooLong.json));
    assert.match(error.message, /32001/);
    assert.match(error.message, /32000/);
  } finally {
    await fx.drop();
  }
});

test('P3-11 · Drive: comando enorme termina en failed con error.json y alerta RET-failed', async () => {
  const fx = await fixture();
  try {
    await mkdir(fx.outbox('alfa'), { recursive: true });
    const name = 'cmd-run-enorme.json';
    await writeFile(path.join(fx.outbox('alfa'), name), JSON.stringify(
      cmdBody('CMD-DRIVE-32K', 'q'.repeat(32001)),
    ));
    await ingestOutbox(fx.deps);
    assert.equal(existsSync(path.join(fx.drive, 'alfa', 'failed', name)), false);
    await ingestOutbox(fx.deps);
    const failed = path.join(fx.drive, 'alfa', 'failed', name);
    assert.equal(existsSync(failed), true);

    const errorPack = JSON.parse(await readFile(`${failed}.error.json`, 'utf8'));
    assert.equal(errorPack.file, name);
    assert.equal(errorPack.project, 'alfa');
    assert.match(errorPack.reason, /cmd\.command supera/);
    assert.match(errorPack.reason, /32001/);
    assert.equal(errorPack.size > 0, true);
    assert.equal(errorPack.attempts >= 2, true);
    assert.match(errorPack.failedAt, /^\d{4}-\d{2}-\d{2}T/);

    const alerts = (await readdir(fx.inbox('alfa'))).filter((file) => /^RET-failed-\d+\.json$/.test(file));
    assert.equal(alerts.length, 1);
    const alert = JSON.parse(await readFile(path.join(fx.inbox('alfa'), alerts[0]), 'utf8'));
    assert.equal(alert.kind, 'drive.failed');
    assert.equal(alert.file, name);
    assert.equal(alert.urgent, true);
    assert.equal(fx.mails.length, 1);
    assert.match(fx.mails[0].subject, /alfa\/RET-failed-\d+$/);
  } finally {
    await fx.drop();
  }
});

test('P3-11 · Drive: error.json por archivo y throttle de ping en ráfaga', async () => {
  const fx = await fixture({ failedAlertThrottleMs: 60000 });
  try {
    await mkdir(fx.outbox('alfa'), { recursive: true });
    for (const name of ['roto-a.json', 'roto-b.json']) {
      await writeFile(path.join(fx.outbox('alfa'), name), '{');
    }
    await ingestOutbox(fx.deps);
    await ingestOutbox(fx.deps);

    for (const name of ['roto-a.json', 'roto-b.json']) {
      const failed = path.join(fx.drive, 'alfa', 'failed', name);
      assert.equal(existsSync(failed), true, name);
      const pack = JSON.parse(await readFile(`${failed}.error.json`, 'utf8'));
      assert.equal(pack.file, name);
      assert.equal(pack.reason, 'JSON incompleto');
    }
    const alerts = (await readdir(fx.inbox('alfa'))).filter((file) => /^RET-failed-\d+\.json$/.test(file));
    assert.equal(alerts.length, 2);
    // La ráfaga deja dos alertas pero un solo correo (throttle por proyecto).
    assert.equal(fx.mails.length, 1);
  } finally {
    await fx.drop();
  }
});

test('P3-11 · SMTP reintenta timeout transitorio hasta 3 veces y sanea el asunto', async () => {
  const state = { connections: 0 };
  const server = net.createServer((socket) => {
    state.connections += 1;
    socket.on('error', () => {});
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await assert.rejects(
      sendSmtpMail({
        host: '127.0.0.1',
        port: server.address().port,
        from: 'bridge@test',
        to: 'neon@test',
        text: 'x',
        timeoutMs: 60,
        attempts: 3,
        retryDelayMs: 5,
      }),
      /timeout/i,
    );
    assert.equal(state.connections, 3);
    assert.equal(isTransientSmtpError({ code: 'ECONNRESET' }), true);
    assert.equal(isTransientSmtpError(new Error('SMTP 535 credenciales')), false);
    const subject = sanitizeSubject('a\r\nb'.repeat(300));
    assert.equal(/[\r\n]/.test(subject), false);
    assert.equal(subject.length, 250);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('P3-11 · cada ping queda en data/pings.log con texto de hasta 2000 y rota', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-p311-ping-'));
  const dataDir = path.join(root, 'data');
  const mails = [];
  try {
    const dispatcher = createDispatcher({
      config: {
        bridge: { dryRun: false, dataDir, pingLogMaxBytes: 120 },
        smtp: { to: 'neon@test', tag: 'T' },
      },
      sendMail: async (mail) => mails.push(mail),
    });
    await dispatcher.sendPing({ subject: '[T] ping largo', text: 'linea '.repeat(800) });
    const lines = (await readFile(path.join(dataDir, 'pings.log'), 'utf8')).trim().split('\n');
    assert.equal(lines.length, 1);
    const entry = JSON.parse(lines[0]);
    assert.equal(entry.delivered, true);
    assert.match(entry.subject, /^\[T\]/);
    assert.equal(entry.textLength <= 2000, true);
    assert.equal(entry.textLength > 400, true);
    assert.equal(mails[0].text.length <= 2000, true);
    assert.equal(mails[0].text.split('\n')[0].length <= 140, true);

    await dispatcher.sendPing({ subject: '[T] segundo', text: 'y'.repeat(500) });
    assert.equal(existsSync(path.join(dataDir, 'pings.log.1')), true);
    assert.equal(existsSync(path.join(dataDir, 'pings.log')), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('P3-11 · lote con ping caído queda flush-pending y /reping lo reintenta', async () => {
  const fx = await fixture();
  try {
    const opened = await api(fx.base, '/api/messages', {
      method: 'POST',
      body: {
        id: 'MSG-P11-OPEN',
        from: 'LOCAL-1',
        to: 'NEON-ORQ',
        project: 'alfa',
        body: 'abre el lote',
        batch: { id: 'OLA-P11', expected: 2, timeoutMin: 45 },
      },
    });
    assert.equal(opened.status, 201, JSON.stringify(opened.json));
    await createAndApprove(fx, {
      id: 'MSG-P11-R1', from: 'LOCAL-1', to: 'NEON-ORQ', project: 'alfa', body: 'uno', batchId: 'OLA-P11',
    });
    assert.equal(fx.mails.length, 0);

    fx.state.failures = 1;
    await createAndApprove(fx, {
      id: 'MSG-P11-R2', from: 'LOCAL-1', to: 'NEON-ORQ', project: 'alfa', body: 'dos', batchId: 'OLA-P11',
    });
    const pending = await fx.batch('OLA-P11');
    assert.equal(pending.status, 'flush-pending');
    assert.equal(pending.ping.delivered, false);
    assert.match(pending.ping.error, /SMTP temporal/);
    assert.equal(pending.ping.subject, 'alfa/BATCH-OLA-P11');
    assert.match(pending.ping.at, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(fx.mails.length, 0);

    const missing = await api(fx.base, '/api/batches/NO-EXISTE/reping', { method: 'POST', body: {} });
    assert.equal(missing.status, 404);

    const reping = await api(fx.base, '/api/batches/OLA-P11/reping', { method: 'POST', body: {} });
    assert.equal(reping.status, 200, JSON.stringify(reping.json));
    assert.equal(reping.json.data.batch.status, 'flushed');
    assert.equal(reping.json.data.batch.ping.delivered, true);
    assert.equal(fx.mails.length, 1);
    assert.match(fx.mails[0].subject, /alfa\/BATCH-OLA-P11$/);
    assert.equal((await fx.batch('OLA-P11')).status, 'flushed');
  } finally {
    await fx.drop();
  }
});

test('P3-11 · cmd.run con lote notifica la barrera aunque from no sea NEON-ORQ', async () => {
  const deliveries = [];
  const dispatchCmdRun = createCmdDispatch({
    bridge: {},
    deliverToNeon: async (args) => {
      deliveries.push(args);
      return { ping: { delivered: true }, batch: { id: 'OLA-CMD-LOCAL', flushed: true } };
    },
    runCmdExec: async () => ({ code: 0, stdout: 'ok', stderr: '', timedOut: false }),
  });
  const plan = await dispatchCmdRun({
    id: 'CMD-LOCAL-BATCH',
    from: 'OPENCODE-LOCAL',
    to: 'ADUANA',
    project: 'alfa',
    batchId: 'OLA-CMD-LOCAL',
    cmd: { cwd: 'C:\\tmp', command: 'echo hola' },
  });
  assert.equal(plan.delivered, true);
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].id, 'RES-CMD-LOCAL-BATCH');
  assert.equal(deliveries[0].status, 'completed');
});

test('P3-11 FIX · sweep y /reping recuperan lotes flushing vencidos por TTL', async () => {
  const fx = await fixture({ batchFlushingTtlMs: 10000 });
  try {
    const base = { project: 'alfa', expected: 2, timeoutMin: 45, openedAt: new Date().toISOString(), expectedIds: [], receivedIds: ['X'], items: [], reason: 'completed', flushedAt: new Date().toISOString() };
    await fx.deps.batches.update((data) => {
      data.batches.push({ ...base, id: 'OLA-TTL-SWEEP', status: 'flushing', flushingAt: new Date(Date.now() - 20000).toISOString() });
      data.batches.push({ ...base, id: 'OLA-TTL-BUSY', status: 'flushing', flushingAt: new Date().toISOString() });
      return data;
    });
    const swept = await sweepBatches(fx.deps);
    assert.equal(swept.length, 1);
    const recovered = await fx.batch('OLA-TTL-SWEEP');
    assert.equal(recovered.status, 'flushed');
    assert.equal(Boolean(recovered.flushingAt), false);
    assert.equal((await fx.batch('OLA-TTL-BUSY')).status, 'flushing');

    await fx.deps.batches.update((data) => {
      data.batches.push({ ...base, id: 'OLA-TTL-REPING', status: 'flushing', flushingAt: new Date(Date.now() - 20000).toISOString() }); return data;
    });
    const reping = await api(fx.base, '/api/batches/OLA-TTL-REPING/reping', { method: 'POST', body: {} });
    assert.equal(reping.status, 200, JSON.stringify(reping.json));
    assert.equal(reping.json.data.batch.status, 'flushed');
    const busy = await api(fx.base, '/api/batches/OLA-TTL-BUSY/reping', { method: 'POST', body: {} });
    assert.equal(busy.status, 409);
  } finally {
    await fx.drop();
  }
});

test('P3-11 FIX · writeManifest fallido deja fileError y se repara en el barrido', async () => {
  const fx = await fixture();
  try {
    await mkdir(path.join(fx.drive, 'alfa'), { recursive: true });
    const inbox = path.join(fx.drive, 'alfa', 'inbox');
    await writeFile(inbox, 'bloquea el directorio');
    await fx.deps.batches.update((data) => {
      data.batches.push({ id: 'OLA-FILE', project: 'alfa', expected: 1, timeoutMin: 45, openedAt: new Date().toISOString(), expectedIds: [], receivedIds: ['X'], items: [], status: 'open', flushedAt: null, reason: '' }); return data;
    });
    const service = createBatchService({ store: fx.deps.batches, driveDir: fx.drive, sendPing: async () => ({ delivered: true }), retryMinMs: 0 });
    const result = await service.flush('OLA-FILE', 'completed');
    assert.ok(result.fileError);
    const pending = await fx.batch('OLA-FILE');
    assert.equal(pending.status, 'flush-pending');
    assert.match(pending.fileError, /EEXIST|ENOTDIR|file/i);
    assert.equal(Boolean(pending.flushingAt), false);

    await rm(inbox, { force: true });
    assert.equal((await service.sweep()).length, 1);
    const fixed = await fx.batch('OLA-FILE');
    assert.equal(fixed.status, 'flushed');
    assert.equal(fixed.fileError, undefined);
    assert.equal(existsSync(path.join(inbox, 'BATCH-OLA-FILE.json')), true);
  } finally {
    await fx.drop();
  }
});

test('P3-11 FIX · PATCH rechaza body mayor a 500000 sin guardarlo', async () => {
  const fx = await fixture();
  try {
    await api(fx.base, '/api/messages', { method: 'POST', body: { id: 'MSG-PATCH-BODY', from: 'NEON-ORQ', to: 'LOCAL-1', project: 'alfa', body: 'ok' } });
    const patched = await api(fx.base, '/api/messages/MSG-PATCH-BODY', { method: 'PATCH', body: { body: 'x'.repeat(500001) } });
    assert.equal(patched.status, 400);
    assert.ok(patched.json.errors.some((item) => item.field === 'body' && /500001/.test(item.message)));
    const stored = (await fx.deps.queue.read()).messages.find((item) => item.id === 'MSG-PATCH-BODY');
    assert.equal(stored.body, 'ok');
  } finally {
    await fx.drop();
  }
});

test('P3-11 FIX · cuerpo SMTP conserva líneas, escapa puntos y headers sin CRLF', () => {
  assert.equal(sanitizeSmtpBody('linea1\n.linea2\r\nlinea3\rlinea4'), 'linea1\r\n..linea2\r\nlinea3\r\nlinea4');
  assert.equal(sanitizeSmtpHeader('a\r\nBcc: evil@test'), 'a Bcc: evil@test');
  assert.equal(sanitizeSubject('x\r\n'.repeat(300)).includes('\n'), false);
});
