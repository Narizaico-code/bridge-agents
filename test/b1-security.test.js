'use strict';

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { isLocalRequest, verifyAccess } from '../middlewares/access-auth.js';
import { isCmdRunAutoSafe, isSafeCommand } from '../src/cmd-run.js';
import { autoApproveMessage } from '../src/messages/approval.js';
import { listen, makeDeps, repoRoot } from '../test-helpers/harness.js';

async function fixture(extra = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-b1-'));
  const deps = makeDeps(root, { watcherGraceMs: 0, ...extra });
  return {
    root,
    deps,
    async drop() {
      await rm(root, { recursive: true, force: true });
    },
  };
}

test('fail-closed: remoto sin token 403, loopback sin token permitido, remoto con token válido permitido', async () => {
  const fx = await fixture();
  try {
    const remote = { 'x-forwarded-for': '203.0.113.9' };

    const remoteReq = { socket: { remoteAddress: '127.0.0.1' }, headers: remote };
    const localReq = { socket: { remoteAddress: '127.0.0.1' }, headers: {} };
    assert.equal(isLocalRequest(remoteReq), false);
    assert.equal(verifyAccess(remoteReq, ''), false);
    assert.equal(verifyAccess(remoteReq, 'token-b1'), false);
    assert.equal(verifyAccess(localReq, ''), true);

    // Sin BRIDGE_ACCESS_TOKEN: solo pasa loopback puro; el resto es 403.
    const open = await listen(fx.deps);
    try {
      const local = await fetch(`${open.base}/api/messages`);
      assert.equal(local.status, 200);

      const blocked = await fetch(`${open.base}/api/messages`, { headers: remote });
      assert.equal(blocked.status, 403);
      const blockedJson = await blocked.json();
      assert.equal(blockedJson.success, false);
      assert.match(blockedJson.message, /BRIDGE_ACCESS_TOKEN/);

      const blockedPage = await fetch(`${open.base}/`, { headers: remote });
      assert.equal(blockedPage.status, 403);
      assert.match(await blockedPage.text(), /ACCESO BLOQUEADO/);

      const blockedLogin = await fetch(`${open.base}/access`, { method: 'POST', headers: remote });
      assert.equal(blockedLogin.status, 403);
    } finally {
      await open.close();
    }

    // Con BRIDGE_ACCESS_TOKEN: remoto con token válido pasa; sin token es 401.
    fx.deps.config.bridge.accessToken = 'token-b1';
    const secured = await listen(fx.deps);
    try {
      const noToken = await fetch(`${secured.base}/api/messages`, { headers: remote });
      assert.equal(noToken.status, 401);

      const allowed = await fetch(`${secured.base}/api/messages`, {
        headers: { ...remote, 'x-bridge-token': 'token-b1' },
      });
      assert.equal(allowed.status, 200);

      const local = await fetch(`${secured.base}/api/messages`);
      assert.equal(local.status, 200);
    } finally {
      await secured.close();
    }
  } finally {
    await fx.drop();
  }
});

test('autoMode no auto-aprueba escapes de ejecución arbitraria en cmd.run', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-b1-cmd-'));
  try {
    const inside = path.join(root, 'demo');
    await mkdir(inside, { recursive: true });
    const escapes = [
      'node -e "process.exit(0)"',
      'node --eval "1+1"',
      'node -p "1+1"',
      'node --print "1+1"',
      'node --eval=1+1',
      'pnpm exec node x.js',
      'pnpm dlx create-app',
      'pnpm --dir . exec node x.js',
      'npx cowsay hola',
      'NODE -E "1"',
    ];
    for (const command of escapes) {
      assert.equal(isSafeCommand(command).ok, false, `debía bloquearse: ${command}`);
      assert.equal(isCmdRunAutoSafe({ cwd: inside, command }, root).ok, false, `debía bloquearse: ${command}`);
    }

    const safe = ['git status --short', 'pnpm test', 'pnpm run build', 'node --version', 'node x.js', 'Get-ChildItem .'];
    for (const command of safe) {
      assert.equal(isSafeCommand(command).ok, true, `debía permitirse: ${command}`);
      assert.equal(isCmdRunAutoSafe({ cwd: inside, command }, root).ok, true, `debía permitirse: ${command}`);
    }
    assert.equal(isCmdRunAutoSafe({ cwd: path.join(root, '..', 'fuera-b1'), command: 'git status' }, root).ok, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('autoMode deja pendiente session.spawn con repo ausente o fuera de projectsRoot', async () => {
  const fx = await fixture();
  try {
    const projectsRoot = path.join(fx.root, 'proyectos');
    const inside = path.join(projectsRoot, 'demo');
    const outside = path.join(fx.root, 'fuera');
    await mkdir(inside, { recursive: true });
    await mkdir(outside, { recursive: true });
    fx.deps.config.bridge.projectsRoot = projectsRoot;
    fx.deps.autoMode = { active: true };

    const base = { from: 'NEON-ORQ', to: 'ADUANA', kind: 'session.spawn', project: 'alfa' };
    const missing = { ...base, id: 'SP-NOREPO', status: 'pending', spawn: { tool: 'OpenCode Go' } };
    const escaped = { ...base, id: 'SP-FUERA', status: 'pending', spawn: { tool: 'OpenCode Go', repo: outside } };
    const insideMsg = { ...base, id: 'SP-DENTRO', status: 'pending', spawn: { tool: 'OpenCode Go', repo: inside } };
    await fx.deps.queue.update((data) => {
      data.messages.push(missing, escaped, insideMsg);
      return data;
    });

    const missingResult = await autoApproveMessage(fx.deps, missing);
    assert.equal(missingResult.approved, false);
    assert.equal(missingResult.skipped, true);
    assert.match(missingResult.reason, /BRIDGE_PROJECTS_ROOT/);

    const escapedResult = await autoApproveMessage(fx.deps, escaped);
    assert.equal(escapedResult.approved, false);
    assert.equal(escapedResult.skipped, true);
    assert.match(escapedResult.reason, /BRIDGE_PROJECTS_ROOT/);

    const stored = await fx.deps.queue.read();
    const byId = (id) => stored.messages.find((message) => message.id === id);
    assert.equal(byId('SP-NOREPO').status, 'pending');
    assert.equal(byId('SP-FUERA').status, 'pending');
  } finally {
    await fx.drop();
  }
});

test('start-hidden.ps1: ngrok opt-in y sin token nunca se levanta', async () => {
  const script = await readFile(path.join(repoRoot, 'scripts', 'start-hidden.ps1'), 'utf8');
  assert.match(script, /BRIDGE_ENABLE_NGROK/);
  assert.match(script, /BRIDGE_ACCESS_TOKEN/);
  assert.match(script, /ngrok omitido: BRIDGE_ACCESS_TOKEN vacio/);
  assert.match(script, /Get-EnvValue/);
  const example = await readFile(path.join(repoRoot, '.env.example'), 'utf8');
  assert.match(example, /^# BRIDGE_ENABLE_NGROK=false$/m);
  assert.match(example, /^# BRIDGE_AUTO_MODE=true$/m);
});

test('fixtures .pem retirados: sin archivos rastreados ni excepción en .gitignore', async () => {
  assert.equal(existsSync(path.join(repoRoot, 'test-helpers', 'fixtures', 'smtp-key.pem')), false);
  assert.equal(existsSync(path.join(repoRoot, 'test-helpers', 'fixtures', 'smtp-cert.pem')), false);
  const gitignore = await readFile(path.join(repoRoot, '.gitignore'), 'utf8');
  assert.doesNotMatch(gitignore, /!test-helpers\/fixtures\/\*\.pem/);
  const certHelper = await readFile(path.join(repoRoot, 'test-helpers', 'smtp-cert.js'), 'utf8');
  assert.match(certHelper, /from 'node:crypto'/);
});
