'use strict';

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ingestOutbox, startDriveWatcher } from '../helpers/drive-watcher.js';
import { settleDraftAfterReconnect } from '../public/ui/reconnect.js';
import { makeDeps } from '../test-helpers/harness.js';

async function fixture(extra = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-p203-'));
  const deps = makeDeps(root, extra);
  const drive = deps.config.bridge.driveDir;
  const outbox = path.join(drive, 'outbox');
  await mkdir(outbox, { recursive: true });
  return {
    root,
    deps,
    drive,
    outbox,
    async drop() {
      await rm(root, { recursive: true, force: true });
    },
  };
}

function messageBody(id) {
  return JSON.stringify({
    id,
    from: 'NEON-ORQ',
    to: 'LOCAL-1',
    title: id,
    body: `cuerpo de ${id}`,
  });
}

test('un JSON lento (700 ms) entra a la cola y nunca a failed/', async () => {
  const fx = await fixture({ watcherGraceMs: 3000 });
  try {
    const full = path.join(fx.outbox, 'MSG-LENTO.json');
    const payload = messageBody('MSG-LENTO');
    await writeFile(full, payload.slice(0, 16));

    const first = await ingestOutbox(fx.deps);
    assert.equal(first.length, 0);
    assert.equal(existsSync(full), true);
    assert.equal(existsSync(path.join(fx.drive, 'failed', 'MSG-LENTO.json')), false);

    await new Promise((resolve) => setTimeout(resolve, 700));
    await writeFile(full, payload);

    const second = await ingestOutbox(fx.deps);
    assert.equal(second.length, 1);
    assert.equal(second[0].id, 'MSG-LENTO');
    assert.equal(second[0].status, 'pending');
    assert.equal(existsSync(path.join(fx.drive, 'ingested', 'MSG-LENTO.json')), true);
    assert.equal(existsSync(path.join(fx.drive, 'failed', 'MSG-LENTO.json')), false);
    const stored = await fx.deps.queue.read();
    assert.equal(stored.messages.some((item) => item.id === 'MSG-LENTO'), true);
  } finally {
    await fx.drop();
  }
});

test('un JSON que sigue inválido pasa a failed al vencer la gracia', async () => {
  const fx = await fixture({ watcherGraceMs: 60 });
  try {
    const full = path.join(fx.outbox, 'MSG-ROTO.json');
    await writeFile(full, '{');

    assert.equal((await ingestOutbox(fx.deps)).length, 0);
    assert.equal(existsSync(full), true);
    assert.equal(existsSync(path.join(fx.drive, 'failed', 'MSG-ROTO.json')), false);

    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal((await ingestOutbox(fx.deps)).length, 0);
    assert.equal(existsSync(path.join(fx.drive, 'failed', 'MSG-ROTO.json')), true);
    assert.equal(existsSync(full), false);
  } finally {
    await fx.drop();
  }
});

test('un error en MSG-A no impide MSG-B ni la rotación', async () => {
  const fx = await fixture({ watcherGraceMs: 0, archiveMaxFiles: 3 });
  try {
    for (const bucket of ['ingested', 'failed']) {
      const dir = path.join(fx.drive, bucket);
      await mkdir(dir, { recursive: true });
      for (let index = 1; index <= 6; index += 1) {
        await writeFile(path.join(dir, `viejo-${index}.json`), '{}');
      }
    }
    await writeFile(path.join(fx.outbox, 'MSG-A.json'), '{"id":');
    await writeFile(path.join(fx.outbox, 'MSG-B.json'), messageBody('MSG-B'));

    const ingested = await ingestOutbox(fx.deps);
    assert.equal(ingested.length, 1);
    assert.equal(ingested[0].id, 'MSG-B');
    assert.equal(existsSync(path.join(fx.drive, 'ingested', 'MSG-B.json')), true);
    // P3-11: MSG-A necesita una segunda lectura estable para ir a failed/.
    await ingestOutbox(fx.deps);
    assert.equal(existsSync(path.join(fx.drive, 'failed', 'MSG-A.json')), true);

    const stored = await fx.deps.queue.read();
    assert.equal(stored.messages.some((item) => item.id === 'MSG-B'), true);
    assert.equal(stored.messages.some((item) => item.id === 'MSG-A'), false);

    assert.equal((await readdir(path.join(fx.drive, 'ingested'))).length, 3);
    assert.equal((await readdir(path.join(fx.drive, 'failed'))).length, 3);
  } finally {
    await fx.drop();
  }
});

test('una excepción inesperada en un archivo no aborta los demás', async () => {
  const fx = await fixture({ watcherGraceMs: 0, archiveMaxFiles: 3 });
  try {
    await mkdir(path.join(fx.drive, 'ingested'), { recursive: true });
    for (let index = 1; index <= 6; index += 1) {
      await writeFile(path.join(fx.drive, 'ingested', `viejo-${index}.json`), '{}');
    }
    await writeFile(path.join(fx.outbox, 'MSG-A.json'), messageBody('MSG-A'));
    await writeFile(path.join(fx.outbox, 'MSG-B.json'), messageBody('MSG-B'));

    const update = fx.deps.queue.update.bind(fx.deps.queue);
    let calls = 0;
    fx.deps.queue.update = async (mutator) => {
      calls += 1;
      if (calls === 1) throw new Error('fallo simulado en MSG-A');
      return update(mutator);
    };

    const ingested = await ingestOutbox(fx.deps);
    assert.equal(ingested.length, 1);
    assert.equal(ingested[0].id, 'MSG-B');
    assert.equal(existsSync(path.join(fx.outbox, 'MSG-A.json')), true);
    assert.equal(existsSync(path.join(fx.drive, 'ingested', 'MSG-B.json')), true);
    assert.equal((await readdir(path.join(fx.drive, 'ingested'))).length, 3);
  } finally {
    await fx.drop();
  }
});

test('si un rename se recupera después, igual emite message.queued', async () => {
  const fx = await fixture({ watcherGraceMs: 0 });
  try {
    const blocker = path.join(fx.drive, 'ingested');
    await writeFile(blocker, 'bloquea la carpeta');
    await writeFile(path.join(fx.outbox, 'MSG-RENAME.json'), messageBody('MSG-RENAME'));

    const events = [];
    fx.deps.hub.subscribe((event) => {
      if (event.type === 'message.queued') events.push(event);
    });

    assert.equal((await ingestOutbox(fx.deps)).length, 0);
    assert.equal(events.length, 0);
    const queued = await fx.deps.queue.read();
    assert.equal(queued.messages.some((item) => item.id === 'MSG-RENAME'), true);

    await unlink(blocker);
    const ingested = await ingestOutbox(fx.deps);
    assert.equal(ingested.length, 1);
    assert.equal(ingested[0].id, 'MSG-RENAME');
    assert.equal(events.length, 1);
    assert.equal(events[0].data.id, 'MSG-RENAME');
    assert.equal(existsSync(path.join(fx.drive, 'ingested', 'MSG-RENAME.json')), true);
  } finally {
    await fx.drop();
  }
});

test('stop() corta los polls y no ingesta archivos posteriores', async () => {
  const fx = await fixture({ watcherGraceMs: 0 });
  const stop = startDriveWatcher(fx.deps);
  try {
    stop();
    await writeFile(path.join(fx.outbox, 'MSG-STOP.json'), messageBody('MSG-STOP'));
    await new Promise((resolve) => setTimeout(resolve, 150));
    const stored = await fx.deps.queue.read();
    assert.equal(stored.messages.some((item) => item.id === 'MSG-STOP'), false);
    assert.equal(existsSync(path.join(fx.outbox, 'MSG-STOP.json')), true);
  } finally {
    stop();
    await fx.drop();
  }
});

test('la reconexión conserva el borrador solo si el mensaje sigue pending', () => {
  const pending = {
    selectedMsgId: 'MSG-1',
    selectedAttachIdx: 0,
    draft: { id: 'MSG-1', body: 'editado', note: 'nota', dirty: true },
  };
  assert.equal(
    settleDraftAfterReconnect(pending, { id: 'MSG-1', status: 'pending', body: 'original' }),
    true,
  );
  assert.equal(pending.draft.body, 'editado');
  assert.equal(pending.draft.dirty, true);

  const approved = {
    selectedMsgId: 'MSG-1',
    draft: { id: 'MSG-1', body: 'editado', note: '', dirty: true },
  };
  assert.equal(settleDraftAfterReconnect(approved, { id: 'MSG-1', status: 'approved' }), false);
  assert.equal(approved.draft, null);

  const removed = {
    selectedMsgId: 'MSG-1',
    draft: { id: 'MSG-1', body: 'editado', note: '', dirty: true },
  };
  assert.equal(settleDraftAfterReconnect(removed, null), false);
  assert.equal(removed.draft, null);

  const legacyDraft = {
    selectedMsgId: 'MSG-2',
    draft: { id: 'MSG-2', body: 'editado', note: '' },
  };
  assert.equal(
    settleDraftAfterReconnect(legacyDraft, { id: 'MSG-2', status: 'pending', body: 'original' }),
    true,
  );
});
