'use strict';

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { defaultEffortFor, effortsFor, loadModels, resolveModelEffort } from '../configs/models.js';
import { createDispatcher } from '../src/dispatcher.js';
import { buildLaunchCommand } from '../src/launch-plan.js';
import { buildStatusPayload } from '../src/status-publisher.js';
import { api, listen, makeDeps } from '../test-helpers/harness.js';

function memorySessions(initial = []) {
  const data = { sessions: initial };
  return {
    data,
    read: async () => ({ sessions: data.sessions }),
    update: async (mutator) => {
      const next = await mutator(data);
      data.sessions = next.sessions || data.sessions;
      return next;
    },
  };
}

function spawnBody(id, spawn) {
  return {
    id,
    from: 'NEON-ORQ',
    to: 'ADUANA',
    kind: 'session.spawn',
    project: 'alfa',
    spawn: {
      role: 'EJECUTOR',
      phase: 'P2',
      repo: 'C:\\repo',
      animal: 'frog',
      ...spawn,
    },
  };
}

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-p307-'));
  const deps = makeDeps(root);
  const server = await listen(deps);
  return {
    root,
    deps,
    server,
    async close() {
      await server.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test('P3-07 · todo modelo del catálogo declara efforts y defaultEffort válidos y salen por /api/config', async () => {
  const models = loadModels();
  let total = 0;
  for (const [tool, list] of Object.entries(models)) {
    for (const item of list) {
      total += 1;
      assert.ok(Array.isArray(item.efforts), `${tool}/${item.id} sin efforts`);
      assert.ok(item.efforts.length > 0, `${tool}/${item.id} con efforts vacío`);
      assert.ok(item.efforts.every((value) => typeof value === 'string' && value === value.trim()),
        `${tool}/${item.id} con efforts no textuales`);
      assert.equal(typeof item.defaultEffort, 'string', `${tool}/${item.id} sin defaultEffort textual`);
      assert.ok(item.efforts.includes(item.defaultEffort),
        `${tool}/${item.id} defaultEffort ${item.defaultEffort} fuera de efforts`);
      assert.equal(effortsFor(models, tool, item.id).length, item.efforts.length);
      assert.equal(defaultEffortFor(models, tool, item.id), item.defaultEffort);
    }
  }
  assert.ok(total >= 18);

  const fx = await fixture();
  try {
    const config = await api(fx.server.base, '/api/config');
    assert.equal(config.status, 200);
    const exposed = config.json.data.models;
    assert.deepEqual(Object.keys(exposed), Object.keys(models));
    for (const [tool, list] of Object.entries(models)) {
      for (const expected of list) {
        const found = exposed[tool].find((item) => item.id === expected.id);
        assert.ok(found, `${tool}/${expected.id} no sale en /api/config`);
        assert.deepEqual(found.efforts, expected.efforts);
        assert.equal(found.defaultEffort, expected.defaultEffort);
      }
    }
  } finally {
    await fx.close();
  }
});

test('P3-07 · session.spawn rechaza efforts fuera del catálogo y aplica defaultEffort', async () => {
  const fx = await fixture();
  try {
    const rejected = [
      ['CMD-P307-LOW', 'opencode-go/deepseek-v4.1-flash', 'low'],
      ['CMD-P307-MAX-HY4', 'opencode-go/hy4-flash', 'max'],
      ['CMD-P307-MAX-MUSE', 'opencode-go/muse-spark-1.3-contributor', 'max'],
    ];
    for (const [id, model, effort] of rejected) {
      const res = await api(fx.server.base, '/api/messages', {
        method: 'POST',
        body: spawnBody(id, { tool: 'OpenCode Go', model, effort }),
      });
      assert.equal(res.status, 400, `${model} aceptó ${effort}`);
      assert.ok(res.json.errors.some((error) => error.field === 'spawn.effort'),
        `${model}/${effort} sin error spawn.effort`);
      assert.match(res.json.errors.find((error) => error.field === 'spawn.effort').message, /effort/i);
    }

    const hy4 = await api(fx.server.base, '/api/messages', {
      method: 'POST',
      body: spawnBody('CMD-P307-HIGH', {
        tool: 'OpenCode Go', model: 'opencode-go/hy4-flash', effort: 'high',
      }),
    });
    assert.equal(hy4.status, 201);
    assert.equal(hy4.json.data.message.spawn.effort, 'high');

    const muse = await api(fx.server.base, '/api/messages', {
      method: 'POST',
      body: spawnBody('CMD-P307-XHIGH', {
        tool: 'OpenCode Go', model: 'opencode-go/muse-spark-1.3-contributor', effort: 'xhigh',
      }),
    });
    assert.equal(muse.status, 201);
    assert.equal(muse.json.data.message.spawn.effort, 'xhigh');

    const byDefault = await api(fx.server.base, '/api/messages', {
      method: 'POST',
      body: spawnBody('CMD-P307-DEFAULT', {
        tool: 'OpenCode Go', model: 'opencode-go/hy4-flash',
      }),
    });
    assert.equal(byDefault.status, 201);
    assert.equal(byDefault.json.data.message.spawn.effort, 'high');
    assert.equal(resolveModelEffort(loadModels(), 'OpenCode Go', 'opencode-go/hy4-flash', '').effort, 'high');
  } finally {
    await fx.close();
  }
});

test('P3-07 · creación y edición de sesión validan effort contra el modelo', async () => {
  const fx = await fixture();
  try {
    const created = await api(fx.server.base, '/api/sessions', {
      method: 'POST',
      body: {
        id: 'S-P307',
        tool: 'OpenCode Go',
        model: 'opencode-go/hy4-flash',
        role: 'EJECUTOR',
        phase: 'P2',
        repo: 'C:\\repo',
        terminal: 'WezTerm',
        animal: 'frog',
        state: 'waiting',
        activity: 'prueba de effort',
      },
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.data.session.effort, 'high');

    const bad = await api(fx.server.base, '/api/sessions/S-P307', {
      method: 'PATCH',
      body: { effort: 'max' },
    });
    assert.equal(bad.status, 400);
    assert.match(bad.json.message, /effort/i);

    const good = await api(fx.server.base, '/api/sessions/S-P307', {
      method: 'PATCH',
      body: { effort: 'low' },
    });
    assert.equal(good.status, 200);
    assert.equal(good.json.data.session.effort, 'low');

    const cleared = await api(fx.server.base, '/api/sessions/S-P307', {
      method: 'PATCH',
      body: { effort: '' },
    });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.json.data.session.effort, 'high');
  } finally {
    await fx.close();
  }
});

test('P3-07 · comando de arranque usa #effort en OpenCode y --effort en Claude/Grok', () => {
  assert.deepEqual(
    buildLaunchCommand('OpenCode Go', 'opencode-go/hy4-flash', 'high'),
    ['opencode', 'mini', '--model', 'opencode-go/hy4-flash#high'],
  );
  const without = buildLaunchCommand('OpenCode Go', 'opencode-go/hy4-flash', '');
  assert.equal(without.includes('opencode-go/hy4-flash'), true);
  assert.equal(without.join(' ').includes('#'), false);

  assert.deepEqual(
    buildLaunchCommand('Claude Code', 'claude-sonnet-5-6', 'high', 'arranca'),
    ['claude', '--model', 'claude-sonnet-5-6', '--effort', 'high', 'arranca'],
  );
  assert.deepEqual(
    buildLaunchCommand('Grok Build', 'grok-4.7-xhigh', 'xhigh'),
    ['grok', '--model', 'grok-4.7-xhigh', '--effort', 'xhigh'],
  );
  assert.deepEqual(
    buildLaunchCommand('Grok Build', 'grok-4.7', ''),
    ['grok', '--model', 'grok-4.7'],
  );
});

test('P3-07 · el effort queda en sessions.json y en status.json al lanzar', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-p307-store-'));
  const store = memorySessions();
  try {
    const dispatcher = createDispatcher({
      config: { bridge: { dryRun: true, spawnDelayMs: 0, includeBridgeContext: false }, smtp: {} },
      sessions: store,
      sleep: async () => {},
    });
    const plan = await dispatcher.dispatch({
      id: 'CMD-P307-STORE',
      kind: 'session.spawn',
      to: 'ADUANA',
      project: 'alfa',
      spawn: {
        id: 'S-P307-STORE',
        tool: 'OpenCode Go',
        model: 'opencode-go/hy4-flash',
        role: 'EJECUTOR',
        phase: 'P2',
        repo: root,
        animal: 'frog',
        effort: 'high',
      },
    });
    assert.equal(plan.delivered, false);
    assert.equal(plan.dryRun, true);
    assert.equal(plan.session.effort, 'high');
    assert.equal(store.data.sessions[0].effort, 'high');
    assert.match(store.data.sessions[0].activity, /effort: high/);

    const status = buildStatusPayload({ sessions: store.data.sessions });
    assert.equal(status.sessions[0].effort, 'high');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('P3-07 — opencode-go/kimi-k3.2-flash expone efforts reales y valida en Aduana', async () => {
  const models = loadModels();
  assert.deepEqual(effortsFor(models, 'OpenCode Go', 'opencode-go/kimi-k3.2-flash'), ['low', 'high', 'max']);
  assert.equal(defaultEffortFor(models, 'OpenCode Go', 'opencode-go/kimi-k3.2-flash'), 'high');

  const fx = await fixture();
  try {
    const rejected = await api(fx.server.base, '/api/messages', {
      method: 'POST',
      body: spawnBody('CMD-K32-MEDIUM', {
        tool: 'OpenCode Go', model: 'opencode-go/kimi-k3.2-flash', effort: 'medium',
      }),
    });
    assert.equal(rejected.status, 400);
    assert.ok(rejected.json.errors.some((error) => error.field === 'spawn.effort'));

    const byDefault = await api(fx.server.base, '/api/messages', {
      method: 'POST',
      body: spawnBody('CMD-K32-DEFAULT', {
        tool: 'OpenCode Go', model: 'opencode-go/kimi-k3.2-flash',
      }),
    });
    assert.equal(byDefault.status, 201);
    assert.equal(byDefault.json.data.message.spawn.effort, 'high');

    for (const effort of ['low', 'max']) {
      const accepted = await api(fx.server.base, '/api/messages', {
        method: 'POST',
        body: spawnBody(`CMD-K32-${effort.toUpperCase()}`, {
          tool: 'OpenCode Go', model: 'opencode-go/kimi-k3.2-flash', effort,
        }),
      });
      assert.equal(accepted.status, 201, `rechazó effort ${effort}`);
      assert.equal(accepted.json.data.message.spawn.effort, effort);
    }
  } finally {
    await fx.close();
  }
});

test('P3-07 — opencode-go/subq-savant-1.5 y 1.4 exponen efforts reales y validan en Aduana', async () => {
  const models = loadModels();
  for (const model of ['opencode-go/subq-savant-1.5', 'opencode-go/subq-savant-1.4']) {
    assert.deepEqual(effortsFor(models, 'OpenCode Go', model), ['low', 'high', 'max']);
    assert.equal(defaultEffortFor(models, 'OpenCode Go', model), 'high');
  }

  const fx = await fixture();
  try {
    for (const [tag, model] of [['S15', 'opencode-go/subq-savant-1.5'], ['S14', 'opencode-go/subq-savant-1.4']]) {
      const rejected = await api(fx.server.base, '/api/messages', {
        method: 'POST',
        body: spawnBody(`CMD-${tag}-MEDIUM`, {
          tool: 'OpenCode Go', model, effort: 'medium',
        }),
      });
      assert.equal(rejected.status, 400, `${model} aceptó medium`);
      assert.ok(rejected.json.errors.some((error) => error.field === 'spawn.effort'));

      const byDefault = await api(fx.server.base, '/api/messages', {
        method: 'POST',
        body: spawnBody(`CMD-${tag}-DEFAULT`, {
          tool: 'OpenCode Go', model,
        }),
      });
      assert.equal(byDefault.status, 201);
      assert.equal(byDefault.json.data.message.spawn.effort, 'high');

      for (const effort of ['low', 'max']) {
        const accepted = await api(fx.server.base, '/api/messages', {
          method: 'POST',
          body: spawnBody(`CMD-${tag}-${effort.toUpperCase()}`, {
            tool: 'OpenCode Go', model, effort,
          }),
        });
        assert.equal(accepted.status, 201, `${model} rechazó effort ${effort}`);
        assert.equal(accepted.json.data.message.spawn.effort, effort);
      }
    }
  } finally {
    await fx.close();
  }
});
