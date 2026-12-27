'use strict';

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ingestOutbox } from '../helpers/drive-watcher.js';
import { createDispatcher } from '../src/dispatcher.js';
import { isCmdRunAutoSafe, isSafeCommand, truncateOutput } from '../src/cmd-run.js';
import { api, listen, makeDeps } from '../test-helpers/harness.js';

async function fixture(extra = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-p301-'));
  const deps = makeDeps(root, { watcherGraceMs: 0, ...extra });
  await mkdir(path.join(deps.config.bridge.driveDir, 'outbox'), { recursive: true });
  return {
    root,
    deps,
    drive: deps.config.bridge.driveDir,
    async drop() {
      await rm(root, { recursive: true, force: true });
    },
  };
}

function outboxOf(fx, project = '') {
  return path.join(fx.drive, project, 'outbox');
}

async function drop(fx, name, payload, project = '') {
  const dir = outboxOf(fx, project);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, name), JSON.stringify(payload));
}

function stored(fx) {
  return fx.deps.queue.read();
}

test('cmd.run se ejecuta con cwd, guarda RES-<id>.json y manda ping a NEON', async () => {
  const fx = await fixture();
  const server = await listen(fx.deps);
  try {
    const mails = [];
    fx.deps.config.bridge.dryRun = false;
    fx.deps.config.bridge.cmdResultMax = 1000;
    fx.deps.config.smtp = {
      host: 'smtp.test', port: 587, user: 'bridge@test', pass: 'x', to: 'neon@test', tag: 'T', secure: false,
    };
    let seen = null;
    fx.deps.dispatcher = createDispatcher({
      config: fx.deps.config,
      sessions: fx.deps.sessions,
      hub: fx.deps.hub,
      runCmdExec: async (options) => {
        seen = options;
        return { code: 0, stdout: `${'L'.repeat(4000)}\nfinal`, stderr: 'aviso', timedOut: false };
      },
      sendMail: async (mail) => {
        mails.push(mail);
        return { delivered: true };
      },
      sleep: async () => {},
    });

    const created = await api(server.base, '/api/messages', {
      method: 'POST',
      body: {
        id: 'CMD-RUN-1',
        from: 'NEON-ORQ',
        to: 'ADUANA',
        kind: 'cmd.run',
        project: 'alfa',
        cmd: { cwd: 'C:\\Users\\dev\\Proyectos\\demo', command: 'git status --short' },
      },
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.data.message.cmd.command, 'git status --short');

    const approved = await api(server.base, '/api/messages/CMD-RUN-1/approve', { method: 'POST', body: {} });
    assert.equal(approved.status, 200);
    const delivery = approved.json.data.message.delivery;
    assert.equal(delivery.channel, 'powershell');
    assert.equal(delivery.delivered, true);
    assert.equal(delivery.cmd.exitCode, 0);
    assert.equal(delivery.cmd.stdoutTruncated, true);
    assert.match(delivery.cmd.stdout, /final$/);
    assert.equal(seen.cwd, 'C:\\Users\\dev\\Proyectos\\demo');
    assert.equal(seen.command, 'git status --short');

    const resultFile = path.join(fx.drive, 'alfa', 'inbox', 'RES-CMD-RUN-1.json');
    assert.equal(existsSync(resultFile), true);
    const saved = JSON.parse(await readFile(resultFile, 'utf8'));
    assert.equal(saved.originalId, 'CMD-RUN-1');
    assert.equal(saved.exitCode, 0);
    assert.equal(saved.status, 'completed');
    assert.equal(mails.length, 1);
    assert.equal(mails[0].subject, '[T] alfa/RES-CMD-RUN-1');
    assert.match(mails[0].text, /exit 0/);
  } finally {
    await server.close();
    await fx.drop();
  }
});

test('auto-modo aprueba message.send y session.spawn sin navegador ni WebSocket', async () => {
  const fx = await fixture();
  try {
    fx.deps.autoMode = { active: true };
    fx.deps.config.bridge.projectsRoot = fx.root;
    fx.deps.config.bridge.dryRun = false;
    const record = {
      id: 'LOCAL-1', tool: 'OpenCode Go', model: 'opencode-go/deepseek-v4.1-flash',
      role: 'EJECUTOR', phase: 'P2', repo: fx.root, terminal: 'wezterm:pane:77', paneId: '77',
      animal: 'frog', state: 'waiting', enabled: true,
    };
    await fx.deps.sessions.update((data) => {
      data.sessions.push(record);
      return data;
    });
    const sent = [];
    fx.deps.dispatcher = createDispatcher({
      config: fx.deps.config,
      sessions: fx.deps.sessions,
      hub: fx.deps.hub,
      exec: async (args, options) => {
        sent.push({ args, options });
        return { code: 0, stdout: args[1] === 'spawn' ? '4242\n' : '', stderr: '', argv: ['wezterm', ...args] };
      },
      sendMail: async () => ({ delivered: true }),
      sleep: async () => {},
    });

    await drop(fx, 'MSG-AUTO.json', {
      id: 'MSG-AUTO', from: 'NEON-ORQ', to: 'LOCAL-1', project: 'alfa', body: 'en auto',
    });
    await drop(fx, 'cmd-session-auto.json', {
      id: 'CMD-SPAWN-AUTO',
      from: 'NEON-ORQ',
      to: 'ADUANA',
      kind: 'session.spawn',
      project: 'alfa',
      spawn: {
        tool: 'OpenCode Go', model: 'opencode-go/deepseek-v4.1-flash',
        role: 'EJECUTOR', phase: 'P2', repo: fx.root, animal: 'frog',
      },
    });

    const ingested = await ingestOutbox(fx.deps);
    assert.equal(ingested.length, 2);
    const data = await stored(fx);
    const message = data.messages.find((item) => item.id === 'MSG-AUTO');
    const spawn = data.messages.find((item) => item.id === 'CMD-SPAWN-AUTO');
    assert.equal(message.status, 'approved');
    assert.equal(message.autoApproved, true);
    assert.equal(message.delivery.delivered, true);
    assert.equal(message.delivery.autoApproved, true);
    assert.equal(spawn.status, 'approved');
    assert.equal(spawn.autoApproved, true);
    assert.equal(spawn.delivery.backend, 'wezterm');
    assert.equal(sent.some((call) => call.args[1] === 'send-text'), true);
    assert.equal(sent.some((call) => call.args[1] === 'spawn'), true);
  } finally {
    await fx.drop();
  }
});

test('auto-modo deja pending el cmd.run destructivo o fuera de Proyectos', async () => {
  const fx = await fixture();
  try {
    const projectsRoot = path.join(fx.root, 'proyectos');
    const inside = path.join(projectsRoot, 'demo');
    await mkdir(inside, { recursive: true });
    fx.deps.autoMode = { active: true };
    fx.deps.config.bridge.projectsRoot = projectsRoot;
    fx.deps.config.bridge.dryRun = false;
    fx.deps.dispatcher = createDispatcher({
      config: fx.deps.config,
      sessions: fx.deps.sessions,
      hub: fx.deps.hub,
      runCmdExec: async () => ({ code: 0, stdout: 'ok', stderr: '', timedOut: false }),
      sendMail: async () => ({ delivered: true }),
      sleep: async () => {},
    });

    await drop(fx, 'CMD-DESTRUCT.json', {
      id: 'CMD-DESTRUCT', from: 'NEON-ORQ', to: 'ADUANA', kind: 'cmd.run', project: 'alfa',
      cmd: { cwd: inside, command: 'git status && Remove-Item -Recurse .' },
    });
    await drop(fx, 'CMD-FUERA.json', {
      id: 'CMD-FUERA', from: 'NEON-ORQ', to: 'ADUANA', kind: 'cmd.run', project: 'alfa',
      cmd: { cwd: path.join(fx.root, 'fuera'), command: 'git status' },
    });
    await drop(fx, 'CMD-SAFE.json', {
      id: 'CMD-SAFE', from: 'NEON-ORQ', to: 'ADUANA', kind: 'cmd.run', project: 'alfa',
      cmd: { cwd: inside, command: 'git status --short' },
    });

    await ingestOutbox(fx.deps);
    const data = await stored(fx);
    const byId = (id) => data.messages.find((item) => item.id === id);
    assert.equal(byId('CMD-DESTRUCT').status, 'pending');
    assert.equal(byId('CMD-FUERA').status, 'pending');
    assert.equal(byId('CMD-SAFE').status, 'approved');
    assert.equal(byId('CMD-SAFE').autoApproved, true);
    assert.equal(byId('CMD-SAFE').delivery.cmd.exitCode, 0);

    assert.equal(isCmdRunAutoSafe({ cwd: inside, command: 'pnpm test' }, projectsRoot).ok, true);
    assert.equal(isCmdRunAutoSafe({ cwd: inside, command: 'node x.js > out.txt' }, projectsRoot).ok, false);
    assert.equal(isCmdRunAutoSafe({ cwd: inside, command: 'del x' }, projectsRoot).ok, false);
    assert.equal(isSafeCommand('Get-ChildItem .').ok, true);
    assert.equal(truncateOutput('abcdef', 3).text.endsWith('def'), true);
  } finally {
    await fx.drop();
  }
});

test('devolver una orden de NEON-ORQ escribe RET-<id>.json y manda el ping SMTP', async () => {
  const fx = await fixture();
  const server = await listen(fx.deps);
  try {
    fx.deps.config.bridge.dryRun = false;
    fx.deps.config.smtp = {
      host: 'smtp.test', port: 587, user: 'bridge@test', pass: 'x', to: 'neon@test', tag: 'T', secure: false,
    };
    const mails = [];
    fx.deps.dispatcher = createDispatcher({
      config: fx.deps.config,
      sessions: fx.deps.sessions,
      hub: fx.deps.hub,
      sendMail: async (mail) => {
        mails.push(mail);
        return { delivered: true };
      },
      sleep: async () => {},
    });

    await api(server.base, '/api/messages', {
      method: 'POST',
      body: {
        id: 'CMD-RET', from: 'NEON-ORQ', to: 'LOCAL-1', project: 'alfa',
        title: 'Cerrar lote', body: 'hazlo',
      },
    });
    const returned = await api(server.base, '/api/messages/CMD-RET/return', {
      method: 'POST',
      body: { note: 'falta el .done del lote' },
    });
    assert.equal(returned.status, 200);
    assert.equal(returned.json.data.message.status, 'returned');

    const file = path.join(fx.drive, 'alfa', 'inbox', 'RET-CMD-RET.json');
    assert.equal(existsSync(file), true);
    const saved = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(saved.originalId, 'CMD-RET');
    assert.equal(saved.status, 'returned');
    assert.equal(saved.title, 'Cerrar lote');
    assert.equal(saved.note, 'falta el .done del lote');
    assert.ok(saved.returnedAt);
    assert.equal(mails.length, 1);
    assert.equal(mails[0].subject, '[T] alfa/RET-CMD-RET');
    assert.match(mails[0].text, /falta el \.done del lote/);
  } finally {
    await server.close();
    await fx.drop();
  }
});

test('message.send inyecta la cabecera [BRIDGE-AGENTES ...] y se puede apagar', async () => {
  const storeData = {
    sessions: [{
      id: 'LOCAL-1', tool: 'OpenCode Go', model: 'm', role: 'EJECUTOR', phase: 'P2',
      repo: 'C:\\repo', terminal: 'wezterm:pane:55', paneId: '55', animal: 'frog', enabled: true,
    }],
  };
  const store = {
    read: async () => ({ sessions: storeData.sessions }),
    update: async (mutator) => mutator(storeData),
  };
  const calls = [];
  const dispatcher = createDispatcher({
    config: { bridge: { dryRun: false, includeBridgeContext: true }, smtp: {} },
    sessions: store,
    exec: async (args, options) => {
      calls.push({ args, options });
      return { code: 0, stdout: '', stderr: '', argv: ['wezterm', ...args] };
    },
    sleep: async () => {},
  });
  const plan = await dispatcher.dispatch({
    id: 'MSG-H', from: 'NEON-ORQ', to: 'LOCAL-1', project: 'alfa', body: 'hola',
  });
  assert.equal(plan.delivered, true);
  const input = calls.find((call) => call.args[1] === 'send-text').options.input;
  assert.match(input, /^hola/);
  assert.match(input, /\[BRIDGE-AGENTES \| project=alfa \| session=LOCAL-1 \| replyTo=NEON-ORQ\]/);
  assert.match(input, /bridge_send_message con from="LOCAL-1", to="NEON-ORQ", project="alfa"/);

  const off = createDispatcher({
    config: { bridge: { dryRun: false, includeBridgeContext: false }, smtp: {} },
    sessions: store,
    exec: async (args) => ({ code: 0, stdout: '', stderr: '', argv: ['wezterm', ...args] }),
    sleep: async () => {},
  });
  const plain = await off.dispatch({ id: 'MSG-N', from: 'NEON-ORQ', to: 'LOCAL-1', project: 'alfa', body: 'sin' });
  assert.doesNotMatch(plain.prompt, /BRIDGE-AGENTES/);
});

test('BRIDGE_ACCESS_TOKEN exige PIN a peticiones remotas (HTTP y login)', async () => {
  const fx = await fixture();
  fx.deps.config.bridge.accessToken = 'pin-secreto';
  const server = await listen(fx.deps);
  const remote = { 'x-forwarded-for': '203.0.113.9' };
  try {
    const blocked = await fetch(`${server.base}/api/messages`, { headers: remote });
    assert.equal(blocked.status, 401);

    const page = await fetch(`${server.base}/`, { headers: remote });
    assert.equal(page.status, 401);
    assert.match(await page.text(), /PIN \/ TOKEN/);

    const allowed = await fetch(`${server.base}/api/messages`, {
      headers: { ...remote, 'x-bridge-token': 'pin-secreto' },
    });
    assert.equal(allowed.status, 200);

    const login = await fetch(`${server.base}/access`, {
      method: 'POST',
      headers: { ...remote, 'content-type': 'application/x-www-form-urlencoded' },
      body: 'token=pin-secreto',
      redirect: 'manual',
    });
    assert.equal(login.status, 303);
    const cookie = String(login.headers.get('set-cookie') || '');
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /bridge_access=pin-secreto/);

    const withCookie = await fetch(`${server.base}/api/messages`, {
      headers: { ...remote, cookie: 'bridge_access=pin-secreto' },
    });
    assert.equal(withCookie.status, 200);

    // Las peticiones estrictamente locales siguen pasando sin PIN.
    const local = await fetch(`${server.base}/api/messages`);
    assert.equal(local.status, 200);
  } finally {
    await server.close();
    await fx.drop();
  }
});
