'use strict';

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { api, listen, makeDeps, repoRoot } from '../test-helpers/harness.js';

const SERVER = path.join(repoRoot, 'mcp', 'server.js');
const SECRET = 'NO-LEER-SECRETO';

let root;
let repo;
let server;
let mcp;

function sessionBody(id) {
  return {
    id,
    tool: 'Grok Build',
    model: 'grok-4.7',
    role: 'EJECUTOR',
    phase: 'P2',
    repo,
    terminal: 'WezTerm #1',
    animal: 'fox',
    state: 'idle',
    activity: 'En aduana',
  };
}

function startMcp(base) {
  const child = spawn(process.execPath, [SERVER], {
    cwd: repoRoot,
    env: { ...process.env, BRIDGE_API_URL: base },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let buffer = '';
  let stderr = '';
  const waiters = new Map();
  const stdoutLines = [];
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).replace(/\r$/, '');
      buffer = buffer.slice(nl + 1);
      if (!line.trim()) continue;
      stdoutLines.push(line);
      const msg = JSON.parse(line);
      const waiter = waiters.get(msg.id);
      if (!waiter) continue;
      waiters.delete(msg.id);
      waiter.resolve(msg);
    }
  });
  let seq = 0;
  return {
    child,
    stdoutLines,
    stderr: () => stderr,
    request(method, params) {
      const id = ++seq;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`sin respuesta a ${method}`)), 20000);
        waiters.set(id, {
          resolve: (msg) => {
            clearTimeout(timer);
            resolve(msg);
          },
        });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    },
    notify(method) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`);
    },
  };
}

function toolData(response) {
  assert.equal(response.error, undefined);
  assert.notEqual(response.result?.isError, true);
  return JSON.parse(response.result.content[0].text);
}

function toolError(response) {
  assert.equal(response.error, undefined);
  assert.equal(response.result.isError, true);
  return response.result.content[0].text;
}

before(async () => {
  assert.equal(existsSync(SERVER), true);
  root = await mkdtemp(path.join(os.tmpdir(), 'bridge-mcp-'));
  repo = path.join(root, 'repo');
  await mkdir(path.join(repo, 'notes'), { recursive: true });
  await writeFile(path.join(repo, 'notes', 'brief.txt'), 'texto-del-repo', 'utf8');
  await writeFile(path.join(root, 'secret.txt'), SECRET, 'utf8');
  server = await listen(makeDeps(root));
  mcp = startMcp(server.base);
});

after(async () => {
  if (mcp?.child && mcp.child.exitCode == null) {
    mcp.child.stdin.end();
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        mcp.child.kill();
        resolve();
      }, 1000);
      mcp.child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  await server?.close();
  if (root) await rm(root, { recursive: true, force: true });
});

test('initialize y tools/list hablan JSON-RPC por stdio', async () => {
  const init = await mcp.request('initialize', {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'bridge-test', version: '0.0.0' },
  });
  assert.equal(init.jsonrpc, '2.0');
  assert.equal(init.result.protocolVersion, '2025-03-26');
  assert.equal(init.result.serverInfo.name, 'bridge-agentes');
  assert.ok(init.result.capabilities.tools);
  mcp.notify('notifications/initialized');

  const listed = await mcp.request('tools/list', {});
  const names = listed.result.tools.map((tool) => tool.name).sort();
  assert.deepEqual(names, ['bridge_check_status', 'bridge_request_session', 'bridge_send_message']);
  for (const tool of listed.result.tools) {
    assert.equal(tool.inputSchema.type, 'object');
    assert.equal(typeof tool.description, 'string');
  }
  const send = listed.result.tools.find((tool) => tool.name === 'bridge_send_message');
  for (const field of ['from', 'to', 'phase', 'title', 'body', 'writeToRepoFirst', 'attachments', 'repoRoot']) {
    assert.ok(send.inputSchema.properties[field], field);
  }
  const attachment = send.inputSchema.properties.attachments.items.properties;
  assert.ok(attachment.path && attachment.content && attachment.readFromRepo);
  const spawn = listed.result.tools.find((tool) => tool.name === 'bridge_request_session');
  for (const field of ['id', 'tool', 'model', 'role', 'repo', 'animal', 'initialPrompt']) {
    assert.ok(spawn.inputSchema.properties.spawn.properties[field], field);
  }
  const status = listed.result.tools.find((tool) => tool.name === 'bridge_check_status');
  assert.ok(status.inputSchema.properties.messageId);
  assert.ok(status.inputSchema.properties.listSessions);

  const missing = await mcp.request('tools/call', { name: 'bridge_nope', arguments: {} });
  assert.equal(missing.error.code, -32602);
});

test('bridge_send_message encola message.send, lee el repo y bloquea ..\\', async () => {
  const sent = await mcp.request('tools/call', {
    name: 'bridge_send_message',
    arguments: {
      from: 'CLAUDE-1',
      to: 'GROK-1',
      phase: 'P2',
      title: 'Nota',
      body: 'hola aduana',
      writeToRepoFirst: true,
      attachments: [{ path: 'docs/nota.txt', content: 'contenido embebido' }],
    },
  });
  const queued = toolData(sent);
  assert.equal(queued.status, 'pending');
  assert.match(queued.id, /^MSG-/);

  const read = await mcp.request('tools/call', {
    name: 'bridge_send_message',
    arguments: {
      from: 'CLAUDE-1',
      to: 'GROK-1',
      phase: 'P2',
      title: 'Desde repo',
      body: 'adjunto leido',
      repoRoot: repo,
      attachments: [{ path: 'notes/brief.txt', readFromRepo: true }],
    },
  });
  const readId = toolData(read).id;

  const escaped = await mcp.request('tools/call', {
    name: 'bridge_send_message',
    arguments: {
      from: 'CLAUDE-1',
      to: 'GROK-1',
      title: 'Traversal',
      repoRoot: repo,
      attachments: [{ path: '..\\secret.txt', readFromRepo: true }],
    },
  });
  assert.match(toolError(escaped), /sale del repositorio/);

  const bare = await mcp.request('tools/call', {
    name: 'bridge_send_message',
    arguments: {
      from: 'CLAUDE-1',
      to: 'GROK-1',
      title: 'Sin raiz',
      attachments: [{ path: 'notes/brief.txt', readFromRepo: true }],
    },
  });
  assert.match(toolError(bare), /repoRoot/);

  const list = await api(server.base, '/api/messages');
  const messages = list.json.data.messages;
  const embedded = messages.find((item) => item.id === queued.id);
  const fromRepo = messages.find((item) => item.id === readId);
  assert.equal(embedded.kind, 'message.send');
  assert.equal(embedded.status, 'pending');
  assert.equal(embedded.writeToRepoFirst, true);
  assert.equal(embedded.attachments[0].content, 'contenido embebido');
  assert.equal(fromRepo.attachments[0].path, 'notes/brief.txt');
  assert.equal(fromRepo.attachments[0].content, 'texto-del-repo');
  assert.equal(messages.some((item) => item.title === 'Traversal' || item.title === 'Sin raiz'), false);
  assert.equal(JSON.stringify(messages).includes(SECRET), false);
  assert.equal(mcp.stderr().includes(SECRET), false);
});

test('bridge_request_session retiene el spawn valido y rechaza el modelo invalido', async () => {
  const ok = await mcp.request('tools/call', {
    name: 'bridge_request_session',
    arguments: {
      from: 'NEON-ORQ',
      phase: 'P2',
      title: 'Abrir lote',
      body: 'implementa el puente',
      spawn: {
        id: 'SES-P2',
        tool: 'Grok Build',
        model: 'grok-4.7-xhigh',
        role: 'EJECUTOR',
        repo: 'C:\\Users\\dev\\Proyectos\\bridge-agentes',
        animal: 'fox',
        initialPrompt: 'lee la hoja de ruta',
      },
    },
  });
  const queued = toolData(ok);
  assert.equal(queued.status, 'pending');

  const badTool = await mcp.request('tools/call', {
    name: 'bridge_request_session',
    arguments: {
      from: 'NEON-ORQ',
      title: 'tool-invalida',
      spawn: { id: 'SES-BAD', tool: 'Nope', model: 'nope', role: 'EJECUTOR', repo: repo },
    },
  });
  assert.match(toolError(badTool), /no existe en configs\/models\.json/);

  const badModel = await mcp.request('tools/call', {
    name: 'bridge_request_session',
    arguments: {
      from: 'NEON-ORQ',
      title: 'model-invalido',
      spawn: { tool: 'Grok Build', model: 'grok-no-existe', role: 'EJECUTOR', repo: repo },
    },
  });
  assert.match(toolError(badModel), /no pertenece al catálogo/);

  const list = await api(server.base, '/api/messages');
  const order = list.json.data.messages.find((item) => item.id === queued.id);
  assert.equal(order.kind, 'session.spawn');
  assert.equal(order.status, 'pending');
  assert.equal(order.to, 'SES-P2');
  assert.equal(order.spawn.model, 'grok-4.7-xhigh');
  assert.equal(order.spawn.initialPrompt, 'lee la hoja de ruta');
  assert.equal(list.json.data.messages.some((item) => item.title === 'tool-invalida' || item.title === 'model-invalido'), false);
});

test('bridge_check_status lee la aduana y las sesiones habilitadas', async () => {
  const sent = await mcp.request('tools/call', {
    name: 'bridge_send_message',
    arguments: { from: 'CLAUDE-1', to: 'GROK-1', phase: 'P2', title: 'Estado', body: 'pendiente' },
  });
  const id = toolData(sent).id;

  const pending = toolData(await mcp.request('tools/call', {
    name: 'bridge_check_status',
    arguments: { messageId: id },
  }));
  assert.equal(pending.status, 'pending');
  assert.equal(Object.hasOwn(pending, 'note'), false);

  const returned = await api(server.base, `/api/messages/${id}/return`, {
    method: 'POST',
    body: { note: 'cambia el titulo' },
  });
  assert.equal(returned.status, 200);
  const back = toolData(await mcp.request('tools/call', {
    name: 'bridge_check_status',
    arguments: { messageId: id },
  }));
  assert.equal(back.status, 'returned');
  assert.equal(back.note, 'cambia el titulo');

  const rejectedSend = toolData(await mcp.request('tools/call', {
    name: 'bridge_send_message',
    arguments: { from: 'CLAUDE-1', to: 'GROK-1', body: 'rechazo' },
  }));
  assert.equal((await api(server.base, `/api/messages/${rejectedSend.id}/reject`, { method: 'POST', body: { note: 'no' } })).status, 200);
  const rejected = toolData(await mcp.request('tools/call', {
    name: 'bridge_check_status',
    arguments: { messageId: rejectedSend.id },
  }));
  assert.equal(rejected.status, 'rejected');
  assert.equal(Object.hasOwn(rejected, 'note'), false);

  const approvedSend = toolData(await mcp.request('tools/call', {
    name: 'bridge_send_message',
    arguments: { from: 'CLAUDE-1', to: 'GROK-1', body: 'apruebo' },
  }));
  assert.equal((await api(server.base, `/api/messages/${approvedSend.id}/approve`, { method: 'POST' })).status, 200);
  const approved = toolData(await mcp.request('tools/call', {
    name: 'bridge_check_status',
    arguments: { messageId: approvedSend.id },
  }));
  assert.equal(approved.status, 'approved');

  assert.equal((await api(server.base, '/api/sessions', { method: 'POST', body: sessionBody('ON-1') })).status, 201);
  assert.equal((await api(server.base, '/api/sessions', { method: 'POST', body: sessionBody('OFF-1') })).status, 201);
  assert.equal((await api(server.base, '/api/sessions/OFF-1', { method: 'PATCH', body: { enabled: false } })).status, 200);

  const sessions = toolData(await mcp.request('tools/call', {
    name: 'bridge_check_status',
    arguments: { listSessions: true },
  }));
  const ids = sessions.sessions.map((item) => item.id);
  assert.ok(ids.includes('ON-1'));
  assert.equal(ids.includes('OFF-1'), false);
  assert.equal(sessions.sessions.every((item) => item.enabled === true), true);

  const missing = await mcp.request('tools/call', {
    name: 'bridge_check_status',
    arguments: { messageId: 'MSG-NO-EXISTE' },
  });
  assert.match(toolError(missing), /no encontrado/);
});

test('stdout solo contiene frames JSON-RPC', () => {
  assert.ok(mcp.stdoutLines.length >= 4);
  for (const line of mcp.stdoutLines) {
    const msg = JSON.parse(line);
    assert.equal(msg.jsonrpc, '2.0');
    assert.equal(line.includes('\n'), false);
  }
  assert.equal(mcp.stderr().includes('"jsonrpc"'), false);
  assert.equal(mcp.stdoutLines.join('\n').includes(SECRET), false);
});
