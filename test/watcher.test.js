'use strict';

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ingestOutbox, startDriveWatcher } from '../helpers/drive-watcher.js';
import { makeDeps } from '../test-helpers/harness.js';

async function fixture(extra = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-watch-'));
  const deps = makeDeps(root, { watcherGraceMs: 0, ...extra });
  await mkdir(path.join(deps.config.bridge.driveDir, 'outbox'), { recursive: true });
  return {
    root,
    deps,
    outbox: path.join(deps.config.bridge.driveDir, 'outbox'),
    async drop() {
      await rm(root, { recursive: true, force: true });
    },
  };
}

test('mueve outbox válido a la cola y el inválido a failed', async () => {
  const fx = await fixture();
  try {
    await writeFile(path.join(fx.outbox, 'MSG-IN.json'), JSON.stringify({
      id: 'MSG-IN',
      from: 'NEON-ORQ',
      to: 'LOCAL-1',
      title: 'Hola',
      body: 'desde neon',
      phase: 'P0',
      attachments: [{ path: 'docs/a.md', content: 'x', included: true }],
    }));
    await writeFile(path.join(fx.outbox, 'roto.json'), '{');
    await writeFile(path.join(fx.outbox, 'mal-id.json'), JSON.stringify({ id: 'id con espacios', body: 'x' }));

    const ingested = await ingestOutbox(fx.deps);
    assert.equal(ingested.length, 1);
    assert.equal(ingested[0].status, 'pending');
    assert.equal(ingested[0].dir, 'in');
    assert.equal(ingested[0].body, 'desde neon');
    assert.equal(existsSync(path.join(fx.outbox, 'MSG-IN.json')), false);
    assert.equal(existsSync(path.join(fx.deps.config.bridge.driveDir, 'ingested', 'MSG-IN.json')), true);
    // P3-11: el inválido necesita dos lecturas estables antes de ir a failed/.
    await ingestOutbox(fx.deps);
    assert.equal(existsSync(path.join(fx.deps.config.bridge.driveDir, 'failed', 'roto.json')), true);
    assert.equal(existsSync(path.join(fx.deps.config.bridge.driveDir, 'failed', 'mal-id.json')), true);

    const again = await ingestOutbox(fx.deps);
    assert.equal(again.length, 0);
    const stored = await fx.deps.queue.read();
    assert.equal(stored.messages.length, 1);
  } finally {
    await fx.drop();
  }
});

test('dos ingestas a la vez no duplican el mensaje', async () => {
  const fx = await fixture();
  try {
    await writeFile(path.join(fx.outbox, 'MSG-PAR.json'), JSON.stringify({
      id: 'MSG-PAR',
      from: 'NEON-ORQ',
      to: 'LOCAL-1',
      body: 'uno',
    }));
    const results = await Promise.all([ingestOutbox(fx.deps), ingestOutbox(fx.deps)]);
    assert.equal(results[0].length + results[1].length, 1);
    const stored = await fx.deps.queue.read();
    assert.equal(stored.messages.filter((item) => item.id === 'MSG-PAR').length, 1);
  } finally {
    await fx.drop();
  }
});

test('reintenta un JSON escrito en dos pasos antes de mandarlo a failed', async () => {
  const fx = await fixture({ watcherGraceMs: 3000 });
  try {
    const full = path.join(fx.outbox, 'MSG-PARCIAL.json');
    const payload = JSON.stringify({
      id: 'MSG-PARCIAL',
      from: 'NEON-ORQ',
      to: 'LOCAL-1',
      title: 'Drive escribiendo',
      body: 'el archivo se completa en dos pasos',
      attachments: [{ path: 'docs/parcial.md', content: 'ok' }],
    });
    await writeFile(full, payload.slice(0, Math.floor(payload.length / 2)));
    const first = await ingestOutbox(fx.deps);
    assert.equal(first.length, 0);
    assert.equal(existsSync(full), true);
    assert.equal(existsSync(path.join(fx.deps.config.bridge.driveDir, 'failed', 'MSG-PARCIAL.json')), false);
    await writeFile(full, payload);

    const ingested = await ingestOutbox(fx.deps);
    assert.equal(ingested.length, 1);
    assert.equal(ingested[0].id, 'MSG-PARCIAL');
    assert.equal(existsSync(path.join(fx.deps.config.bridge.driveDir, 'failed', 'MSG-PARCIAL.json')), false);
    assert.equal(existsSync(path.join(fx.deps.config.bridge.driveDir, 'ingested', 'MSG-PARCIAL.json')), true);
  } finally {
    await fx.drop();
  }
});

test('rota ingested/ y failed/ sin tocar la cola', async () => {
  const fx = await fixture({ archiveMaxFiles: 3 });
  try {
    const drive = fx.deps.config.bridge.driveDir;
    for (const bucket of ['ingested', 'failed']) {
      const dir = path.join(drive, bucket);
      await mkdir(dir, { recursive: true });
      for (let index = 1; index <= 6; index += 1) {
        await writeFile(path.join(dir, `viejo-${index}.json`), '{}');
      }
    }
    await fx.deps.queue.update((data) => {
      data.messages.push({ id: 'MSG-COLA', status: 'pending', body: 'sigue aquí' });
      return data;
    });

    await ingestOutbox(fx.deps);

    assert.equal((await readdir(path.join(drive, 'ingested'))).length, 3);
    assert.equal((await readdir(path.join(drive, 'failed'))).length, 3);
    const stored = await fx.deps.queue.read();
    assert.equal(stored.messages.some((item) => item.id === 'MSG-COLA'), true);
  } finally {
    await fx.drop();
  }
});

test('el watcher recoge un json nuevo', async () => {
  const fx = await fixture();
  const stop = startDriveWatcher(fx.deps);
  try {
    await writeFile(path.join(fx.outbox, 'MSG-WATCH.json'), JSON.stringify({
      id: 'MSG-WATCH',
      from: 'NEON-ORQ',
      to: 'LOCAL-1',
      body: 'llegó',
    }));
    const start = Date.now();
    let found = false;
    while (Date.now() - start < 1500) {
      const stored = await fx.deps.queue.read();
      if (stored.messages.some((item) => item.id === 'MSG-WATCH' && item.status === 'pending')) {
        found = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    assert.equal(found, true);
  } finally {
    stop();
    await fx.drop();
  }
});
