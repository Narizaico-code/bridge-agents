'use strict';

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createDispatcher } from '../src/dispatcher.js';
import { api, listen, makeDeps, repoRoot } from '../test-helpers/harness.js';

function sessionBody(id, repo) {
  return {
    id,
    tool: 'OpenCode Go',
    model: 'opencode-go/deepseek-v4.1-flash',
    role: 'EJECUTOR',
    phase: 'P0',
    repo,
    terminal: 'WezTerm #1',
    animal: 'frog',
    state: 'waiting',
    activity: 'Esperando brief',
  };
}

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-p003-'));
  const deps = makeDeps(root);
  const server = await listen(deps);
  return {
    root,
    deps,
    server,
    base: server.base,
    async close() {
      await server.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test('las sesiones descubiertas nacen deshabilitadas y el filtro enabled/repo funciona', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-p003-disc-'));
  const project = path.join(root, 'claude', 'C--repo-uno');
  await mkdir(project, { recursive: true });
  await writeFile(path.join(project, 'abc.jsonl'), JSON.stringify({
    cwd: 'C:\\repo\\uno',
    modelId: 'claude-sonnet-5-6',
    entrypoint: 'cli',
  }));

  const deps = makeDeps(root);
  const server = await listen(deps);
  try {
    const manual = await api(server.base, '/api/sessions', {
      method: 'POST',
      body: sessionBody('MANUAL-1', 'C:\\otro\\dos'),
    });
    assert.equal(manual.status, 201);
    assert.equal(manual.json.data.session.enabled, true);

    const visible = await api(server.base, '/api/sessions');
    assert.equal(visible.json.data.sessions.some((item) => item.id === 'claude:abc'), false);
    assert.equal(visible.json.data.sessions.find((item) => item.id === 'MANUAL-1').enabled, true);

    const all = await api(server.base, '/api/sessions?includeDisabled=true');
    const discovered = all.json.data.sessions.find((item) => item.id === 'claude:abc');
    assert.equal(discovered.enabled, false);

    const filtered = await api(server.base, '/api/sessions?includeDisabled=true&repo=OTRO');
    assert.deepEqual(filtered.json.data.sessions.map((item) => item.id), ['MANUAL-1']);

    const enabled = await api(server.base, `/api/sessions/${encodeURIComponent('claude:abc')}`, {
      method: 'PATCH',
      body: { enabled: true },
    });
    assert.equal(enabled.status, 200);
    assert.equal(enabled.json.data.session.enabled, true);

    const after = await api(server.base, '/api/sessions');
    assert.equal(after.json.data.sessions.some((item) => item.id === 'claude:abc'), true);

    const disabled = await api(server.base, '/api/sessions/MANUAL-1', {
      method: 'PATCH',
      body: { enabled: false },
    });
    assert.equal(disabled.json.data.session.enabled, false);
    const hidden = await api(server.base, '/api/sessions');
    assert.equal(hidden.json.data.sessions.some((item) => item.id === 'MANUAL-1'), false);
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('el catálogo de Model IDs sale de configs/models.json vía GET /api/config', async () => {
  const raw = JSON.parse(await readFile(path.join(repoRoot, 'configs', 'models.json'), 'utf8'));
  const fx = await fixture();
  try {
    const res = await api(fx.base, '/api/config');
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.data.models, raw);
    assert.ok(res.json.data.models['OpenCode Go'].some((item) => item.id === 'opencode-go/deepseek-v4.1-flash'));
    assert.ok(res.json.data.models['Grok Build'].some((item) => item.id === 'grok-4.7-xhigh'));
    assert.ok(res.json.data.models['Claude Code'].some((item) => item.id === 'claude-sonnet-5-6'));
    assert.ok(res.json.data.models['Gemini Neon'].some((item) => item.id === 'gemini-4-neon'));
  } finally {
    await fx.close();
  }
});

test('dispatchToWezTerm usa send-text con paneId mockeado y sin terminal real', async () => {
  const calls = [];
  const store = { read: async () => ({ sessions: [{ id: 'S-1', paneId: '77', enabled: true }] }) };
  const dispatcher = createDispatcher({
    config: { bridge: { dryRun: false, spawnDelayMs: 0 }, smtp: {} },
    sessions: store,
    exec: async (args, options) => {
      calls.push({ args, options });
      return { code: 0, stdout: '', stderr: '', argv: ['wezterm', ...args] };
    },
    sleep: async () => {},
  });

  const plan = await dispatcher.dispatch({ id: 'MSG-W1', to: 'S-1', body: 'hola vivo', note: 'sin bloat' });
  assert.equal(plan.channel, 'wezterm');
  assert.equal(plan.delivered, true);
  assert.equal(plan.paneId, '77');
  // P3-05: primero el snapshot del pane, luego texto limpio + Enter.
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[0].args, ['cli', 'get-text', '--pane-id', '77', '--start-line', '-80']);
  const sends = calls.filter((call) => call.args[1] === 'send-text');
  assert.equal(sends.length, 2);
  assert.deepEqual(sends[0].args, ['cli', 'send-text', '--pane-id', '77', '--no-paste']);
  assert.deepEqual(sends[1].args, ['cli', 'send-text', '--pane-id', '77', '--no-paste']);
  assert.equal(sends[0].options.dryRun, false);
  assert.match(sends[0].options.input, /hola vivo/);
  assert.match(sends[0].options.input, /Nota humana: sin bloat/);
  assert.equal(sends[0].options.input.includes('\r'), false);
  // Segundo send-text: el Enter explícito tras el delay.
  assert.equal(sends[1].options.input, '\r');
});

test('session.spawn lanza wezterm cli spawn, captura paneId y registra la sesión habilitada', async () => {
  const calls = [];
  const data = { sessions: [] };
  const store = {
    read: async () => ({ sessions: data.sessions }),
    update: async (mutator) => {
      const next = await mutator(data);
      data.sessions = next.sessions;
      return next;
    },
  };
  const dispatcher = createDispatcher({
    config: { bridge: { dryRun: false, spawnDelayMs: 0 }, smtp: {} },
    sessions: store,
    exec: async (args, options) => {
      calls.push({ args, options });
      return { code: 0, stdout: args[1] === 'spawn' ? '4242\n' : '', stderr: '', argv: ['wezterm', ...args] };
    },
    sleep: async () => {},
  });

  const plan = await dispatcher.dispatch({
    id: 'CMD-1',
    kind: 'session.spawn',
    to: 'LOCAL-1',
    spawn: {
      tool: 'OpenCode Go',
      model: 'opencode-go/deepseek-v4.1-flash',
      role: 'EJECUTOR',
      phase: 'P0',
      repo: 'C:\\repo',
      animal: 'frog',
      initialPrompt: 'arranca el lote',
    },
  });

  assert.equal(plan.channel, 'wezterm');
  assert.equal(plan.delivered, true);
  assert.equal(plan.paneId, '4242');
  assert.equal(plan.initialPromptSent, true);

  const spawnCall = calls.find((call) => call.args[1] === 'spawn');
  assert.deepEqual(spawnCall.args.slice(0, -1), [
    'cli', 'spawn', '--cwd', 'C:\\repo', '--', 'cmd.exe', '/k', 'opencode', 'mini', '--model',
    'opencode-go/deepseek-v4.1-flash', '--prompt',
  ]);
  // P3-01: el prompt inicial lleva la cabecera automática del puente.
  assert.match(spawnCall.args.at(-1), /^arranca el lote/);
  assert.match(spawnCall.args.at(-1), /\[BRIDGE-AGENTES \| project= \| session=LOCAL-1 \| replyTo=\]/);
  // OpenCode recibe el prompt en el arranque: no hace falta send-text posterior.
  assert.equal(calls.some((call) => call.args[1] === 'send-text'), false);

  assert.equal(data.sessions.length, 1);
  assert.equal(data.sessions[0].id, 'CMD-1');
  assert.equal(data.sessions[0].enabled, true);
  assert.equal(data.sessions[0].paneId, '4242');
  assert.equal(data.sessions[0].tool, 'OpenCode Go');
  assert.equal(data.sessions[0].model, 'opencode-go/deepseek-v4.1-flash');
});

test('aprobar hacia NEON-ORQ escribe inbox y dispara SMTP mockeado; el toggle pausa el trigger', async () => {
  const fx = await fixture();
  try {
    const mails = [];
    const inboxFile = path.join(fx.deps.config.bridge.driveDir, 'inbox', 'MSG-SMTP.json');
    fx.deps.config.bridge.dryRun = false;
    fx.deps.config.smtp = {
      host: 'smtp.test',
      port: 587,
      user: 'bridge@test',
      pass: 'secret',
      to: 'neon@test',
      tag: 'BRIDGE-TEST',
      secure: false,
    };
    fx.deps.dispatcher = createDispatcher({
      config: fx.deps.config,
      sessions: fx.deps.sessions,
      hub: fx.deps.hub,
      exec: async () => ({ code: 0, stdout: '', stderr: '', argv: [] }),
      sleep: async () => {},
      isTriggerActive: () => fx.deps.trigger.active,
      sendMail: async (options) => {
        assert.equal(existsSync(inboxFile), true);
        mails.push(options);
        return { delivered: true };
      },
    });

    const created = await api(fx.base, '/api/messages', {
      method: 'POST',
      body: { id: 'MSG-SMTP', from: 'LOCAL-1', to: 'NEON-ORQ', title: 'Reporte', body: 'listo' },
    });
    assert.equal(created.status, 201);

    const approved = await api(fx.base, '/api/messages/MSG-SMTP/approve', { method: 'POST', body: {} });
    assert.equal(approved.status, 200);
    assert.equal(approved.json.data.message.delivery.channel, 'gmail');
    assert.equal(approved.json.data.message.delivery.delivered, true);
    assert.equal(mails.length, 1);
    assert.equal(mails[0].subject, '[BRIDGE-TEST] MSG-SMTP');
    assert.equal(mails[0].to, 'neon@test');
    assert.doesNotMatch(mails[0].text, /[\r\n]/);

    const off = await api(fx.base, '/api/trigger/toggle', { method: 'POST', body: {} });
    assert.equal(off.status, 200);
    assert.equal(off.json.data.active, false);
    const config = await api(fx.base, '/api/config');
    assert.equal(config.json.data.triggerActive, false);

    await api(fx.base, '/api/messages', {
      method: 'POST',
      body: { id: 'MSG-PAUSED', from: 'LOCAL-1', to: 'NEON-ORQ', body: 'no debe sonar' },
    });
    const paused = await api(fx.base, '/api/messages/MSG-PAUSED/approve', { method: 'POST', body: {} });
    assert.equal(paused.status, 200);
    assert.equal(paused.json.data.message.delivery.delivered, false);
    assert.match(paused.json.data.message.delivery.reason, /pausado/i);
    assert.equal(mails.length, 1);
  } finally {
    await fx.close();
  }
});

test('BRIDGE_DRY_RUN evita tocar WezTerm y SMTP reales', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-p003-dry-'));
  const deps = makeDeps(root);
  const server = await listen(deps);
  try {
    await api(server.base, '/api/sessions', {
      method: 'POST',
      body: { ...sessionBody('DRY-1', 'C:\\repo'), terminal: 'pane:91' },
    });
    const created = await api(server.base, '/api/messages', {
      method: 'POST',
      body: { id: 'MSG-DRY', from: 'NEON-ORQ', to: 'DRY-1', body: 'no tocar terminal' },
    });
    assert.equal(created.status, 201);
    const approved = await api(server.base, '/api/messages/MSG-DRY/approve', { method: 'POST', body: {} });
    assert.equal(approved.status, 200);
    assert.equal(approved.json.data.message.delivery.dryRun, true);
    assert.equal(approved.json.data.message.delivery.delivered, false);
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
