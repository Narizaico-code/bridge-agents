'use strict';

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnvText } from '../src/cli/env-file.js';
import { runInit } from '../src/cli/init.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_URL = pathToFileURL(path.join(REPO_ROOT, 'configs', 'config.js')).href;

function tempDir(label) {
  return mkdtempSync(path.join(os.tmpdir(), label));
}

function readAutoModeFromConfig(extraEnv = {}) {
  const work = tempDir('bridge-b8-cfg-');
  try {
    const env = { ...process.env, HOME: work, USERPROFILE: work };
    delete env.BRIDGE_AUTO_MODE;
    Object.assign(env, extraEnv);
    const script = `import(${JSON.stringify(CONFIG_URL)}).then((m) => process.stdout.write(String(m.config.bridge.autoMode)))`;
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: work,
      env,
      encoding: 'utf8',
      timeout: 15000,
      windowsHide: true,
    });
    assert.equal(res.status, 0, res.stderr);
    return res.stdout.trim();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function initEnv(work, existing = '') {
  const envFile = path.join(work, '.env');
  if (existing) writeFileSync(envFile, existing);
  const baseDir = path.join(work, 'home');
  mkdirSync(baseDir, { recursive: true });
  const result = await runInit([
    '--yes', '--drive-dir', path.join(work, 'drive'),
    '--projects-root', path.join(work, 'proj'),
    '--env-path', envFile, '--base-dir', baseDir, '--agents', 'none',
  ], {
    cwd: work,
    output: { write() { return true; } },
    env: {},
    home: baseDir,
    copyToClipboard: async () => ({ ok: true, method: 'mock' }),
  });
  assert.equal(result.ok, true);
  return parseEnvText(readFileSync(envFile, 'utf8'));
}

test('config.js: autoMode es true por defecto y solo BRIDGE_AUTO_MODE=false lo apaga', () => {
  assert.equal(readAutoModeFromConfig(), 'true');
  assert.equal(readAutoModeFromConfig({ BRIDGE_AUTO_MODE: 'true' }), 'true');
  assert.equal(readAutoModeFromConfig({ BRIDGE_AUTO_MODE: 'false' }), 'false');
});

test('init escribe BRIDGE_AUTO_MODE=true por defecto y respeta un false explícito existente', async () => {
  const fresh = tempDir('bridge-b8-init-');
  const optedOut = tempDir('bridge-b8-init-false-');
  try {
    const freshVars = await initEnv(fresh);
    assert.equal(freshVars.BRIDGE_AUTO_MODE, 'true');
    const optedVars = await initEnv(optedOut, 'BRIDGE_AUTO_MODE=false\n');
    assert.equal(optedVars.BRIDGE_AUTO_MODE, 'false');
  } finally {
    rmSync(fresh, { recursive: true, force: true });
    rmSync(optedOut, { recursive: true, force: true });
  }
});
