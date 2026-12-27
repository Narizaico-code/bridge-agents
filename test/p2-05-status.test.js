'use strict';

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ensureProjectDirs } from '../helpers/project.js';
import { buildStatusPayload, createStatusPublisher } from '../src/status-publisher.js';
import { makeDeps } from '../test-helpers/harness.js';

async function driveFixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-p205-status-'));
  const deps = makeDeps(root);
  const drive = deps.config.bridge.driveDir;
  await mkdir(path.join(drive, 'outbox'), { recursive: true });
  return {
    root,
    drive,
    async drop() {
      await rm(root, { recursive: true, force: true });
    },
  };
}

test('status.json global y por proyecto filtra sesiones, despachos y secretos', async () => {
  const fx = await driveFixture();
  try {
    const sessions = {
      read: async () => ({
        sessions: [
          {
            id: 'S-ALFA',
            project: 'alfa',
            repo: 'C:\\p\\alfa',
            tool: 'OpenCode',
            model: 'm-alfa',
            role: 'EJECUTOR',
            phase: 'P2',
            terminal: 'wezterm:pane:1',
            state: 'working',
            activity: 'guardada',
            enabled: true,
          },
          {
            id: 'S-BETA',
            project: 'beta',
            repo: 'C:\\p\\beta',
            tool: 'Grok Build',
            model: 'm-beta',
            role: 'JUEZ',
            phase: 'P2',
            terminal: 'wezterm',
            state: 'idle',
            activity: 'sin actividad',
            enabled: false,
          },
        ],
      }),
    };
    const telemetry = {
      snapshot: () => [
        { sessionId: 'S-ALFA', state: 'typing', activityText: 'Editando src/a.js' },
        { sessionId: 'S-ALFA:sub:1', state: 'typing', activityText: 'Subagente' },
      ],
    };
    const publisher = createStatusPublisher({
      config: { bridge: { driveDir: fx.drive, dryRun: false, statusPollMs: 0 } },
      sessions,
      telemetry,
      isTriggerActive: () => true,
    });

    await publisher.publish();
    const globalText = await readFile(path.join(fx.drive, 'status.json'), 'utf8');
    assert.equal(globalText.includes('\n'), false);
    const global = JSON.parse(globalText);
    assert.equal(global.dryRun, false);
    assert.equal(global.triggerActive, true);
    assert.equal(global.terminalBackend, 'wezterm');
    assert.equal(global.sessions.length, 2);
    const alfa = global.sessions.find((item) => item.id === 'S-ALFA');
    assert.equal(alfa.state, 'typing');
    assert.equal(alfa.activityText, 'Editando src/a.js');
    assert.equal(alfa.enabled, true);

    const alfaStatus = JSON.parse(await readFile(path.join(fx.drive, 'alfa', 'status.json'), 'utf8'));
    assert.deepEqual(alfaStatus.sessions.map((item) => item.id), ['S-ALFA']);
    const betaStatus = JSON.parse(await readFile(path.join(fx.drive, 'beta', 'status.json'), 'utf8'));
    assert.deepEqual(betaStatus.sessions.map((item) => item.id), ['S-BETA']);

    await publisher.recordDispatch(
      { id: 'MSG-ALFA', kind: 'message.send', to: 'NEON-ORQ', project: 'alfa' },
      { backend: 'gmail', delivered: true, dryRun: false, paneId: '' },
    );
    const afterMail = JSON.parse(await readFile(path.join(fx.drive, 'status.json'), 'utf8'));
    assert.equal(afterMail.recentDispatches.length, 1);
    assert.equal(afterMail.recentDispatches[0].backend, 'gmail');
    assert.equal(afterMail.recentDispatches[0].ok, true);
    assert.equal(Object.hasOwn(afterMail.recentDispatches[0], 'project'), false);
    assert.equal(afterMail.terminalBackend, 'wezterm');

    await publisher.recordDispatch(
      { id: 'CMD-ALFA', kind: 'session.spawn', to: 'ADUANA', project: 'alfa' },
      { backend: 'wt', delivered: true, dryRun: false, paneId: '' },
    );
    const afterSpawn = JSON.parse(await readFile(path.join(fx.drive, 'status.json'), 'utf8'));
    assert.equal(afterSpawn.terminalBackend, 'wt');
    assert.equal(afterSpawn.recentDispatches[0].backend, 'wt');
    const alfaAfter = JSON.parse(await readFile(path.join(fx.drive, 'alfa', 'status.json'), 'utf8'));
    assert.equal(alfaAfter.recentDispatches.length, 2);
    const betaAfter = JSON.parse(await readFile(path.join(fx.drive, 'beta', 'status.json'), 'utf8'));
    assert.equal(betaAfter.recentDispatches.length, 0);

    const many = Array.from({ length: 25 }, (_, index) => ({
      id: `MSG-${index}`,
      kind: 'message.send',
      to: 'NEON-ORQ',
      ok: false,
      backend: 'none',
      error: `error ${index}`,
      at: '2026-12-06T00:00:00.000Z',
      project: 'beta',
    }));
    const capped = buildStatusPayload({ recentDispatches: many });
    assert.equal(capped.recentDispatches.length, 20);
    assert.equal(capped.recentDispatches[0].error, 'error 0');
  } finally {
    await fx.drop();
  }
});

test('ensureProjectDirs crea outbox, inbox, ingested y failed', async () => {
  const fx = await driveFixture();
  try {
    const buckets = await ensureProjectDirs(fx.drive, 'zeta');
    for (const bucket of [buckets.outbox, buckets.inbox, buckets.ingested, buckets.failed]) {
      assert.equal(existsSync(bucket), true, bucket);
    }
    assert.equal(await ensureProjectDirs(fx.drive, '../escape'), null);
  } finally {
    await fx.drop();
  }
});
