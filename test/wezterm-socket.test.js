'use strict';

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createDispatcher } from '../src/dispatcher.js';
import {
  findLiveWeztermSocket,
  isClosedPaneError,
  isProcessAlive,
  runCommand,
  weztermCliEnv,
  weztermSocketDirs,
} from '../src/wezterm.js';

const BASE = new Date('2020-01-01T00:00:00Z');

async function touchSocket(dir, name, seconds) {
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, name);
  await writeFile(file, '');
  const date = new Date(BASE.getTime() + seconds * 1000);
  await utimes(file, date, date);
  return file;
}

test('findLiveWeztermSocket descarta huérfanos y elige el socket vivo más reciente', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-sock-'));
  const home = path.join(root, 'home');
  const homeSockets = path.join(home, '.local', 'share', 'wezterm');
  const runtime = path.join(root, 'run');
  const runtimeSockets = path.join(runtime, 'wezterm');
  try {
    await touchSocket(homeSockets, 'gui-sock-333', 3); // huérfano más nuevo
    const liveOlder = await touchSocket(homeSockets, 'gui-sock-111', 2);
    await touchSocket(homeSockets, 'gui-sock-222', 1); // vivo pero más viejo
    await touchSocket(homeSockets, 'gui-sock-999', 9); // huérfano aún más nuevo
    const runtimeLive = await touchSocket(runtimeSockets, 'gui-sock-444', 4);
    await touchSocket(runtimeSockets, 'otro.txt', 10); // no es un socket

    assert.deepEqual(
      weztermSocketDirs({ homedir: home, xdgRuntimeDir: runtime }),
      [homeSockets, runtimeSockets, runtime],
    );

    const isAlive = (pid) => [111, 222, 444].includes(pid);
    assert.equal(
      findLiveWeztermSocket({ homedir: home, xdgRuntimeDir: runtime, isAlive }),
      runtimeLive,
    );
    assert.equal(
      findLiveWeztermSocket({ dirs: [homeSockets], isAlive }),
      liveOlder,
    );
    assert.equal(findLiveWeztermSocket({ dirs: [homeSockets], isAlive: () => false }), '');
    assert.equal(
      findLiveWeztermSocket({ dirs: [path.join(root, 'no-existe')], isAlive: () => true }),
      '',
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('weztermCliEnv inyecta WEZTERM_UNIX_SOCKET solo en Windows', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-sock-env-'));
  const sockets = path.join(root, 'sockets');
  try {
    const live = await touchSocket(sockets, 'gui-sock-101', 1);
    await touchSocket(sockets, 'gui-sock-202', 2); // huérfano
    const isAlive = (pid) => pid === 101;
    assert.deepEqual(weztermCliEnv({ platform: 'win32', dirs: [sockets], isAlive }), {
      WEZTERM_UNIX_SOCKET: live,
    });
    assert.deepEqual(weztermCliEnv({ platform: 'linux', dirs: [sockets], isAlive }), {});
    assert.deepEqual(weztermCliEnv({ platform: 'win32', dirs: [sockets], isAlive: () => false }), {});
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('isProcessAlive distingue el proceso actual y PIDs inválidos', () => {
  assert.equal(isProcessAlive(process.pid), true);
  assert.equal(isProcessAlive(0), false);
  assert.equal(isProcessAlive(-1), false);
  assert.equal(isProcessAlive('nope'), false);
});

test('runCommand propaga env al proceso hijo', async () => {
  const result = await runCommand(
    process.execPath,
    ['-e', 'process.stdout.write(process.env.WEZTERM_UNIX_SOCKET || "")'],
    { env: { WEZTERM_UNIX_SOCKET: 'gui-sock-prueba' } },
  );
  assert.equal(result.stdout, 'gui-sock-prueba');
});

test('send-text con paneId viejo devuelve un mensaje de terminal cerrada', async () => {
  const dispatcher = createDispatcher({
    config: { bridge: { dryRun: false, spawnDelayMs: 0 }, smtp: {} },
    sessions: { read: async () => ({ sessions: [{ id: 'S-VIEJA', paneId: '77' }] }) },
    exec: async () => {
      throw new Error('failed to connect to Socket("gui-sock-10956")');
    },
    sleep: async () => {},
  });
  const plan = await dispatcher.dispatch({ id: 'MSG-VIEJA', to: 'S-VIEJA', body: 'hola' });
  assert.equal(plan.delivered, false);
  assert.match(plan.error, /pane 77 ya fue cerrada/);
  assert.match(plan.reason, /pane 77 ya fue cerrada/);
  assert.equal(isClosedPaneError('pane 77 not found'), true);
  assert.equal(isClosedPaneError('otro fallo cualquiera'), false);
});
