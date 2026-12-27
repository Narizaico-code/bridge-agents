'use strict';

import { readFile } from 'node:fs/promises';
import readline from 'node:readline';
import { loadEnv } from '../configs/load-env.js';
import { resolveInside } from '../helpers/safe-path.js';
import { ID_RE } from '../src/messages/message.model.js';

loadEnv();

const API = (process.env.BRIDGE_API_URL || 'http://127.0.0.1:4310').replace(/\/$/, '');
const PROTOCOLS = new Set(['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']);

const attachmentSchema = {
  type: 'object',
  properties: {
    path: { type: 'string', description: 'Ruta relativa dentro del repositorio' },
    content: { type: 'string', description: 'Texto embebido del adjunto' },
    readFromRepo: { type: 'boolean', description: 'Si es true, el servidor lee path dentro de repoRoot' },
  },
  required: ['path'],
};

const batchSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Slug del lote (letras, números, guiones o guion bajo)' },
    expected: { type: 'integer', minimum: 1, description: 'Respuestas esperadas antes de liberar el lote' },
    timeoutMin: { type: 'number', description: 'Minutos de espera antes de liberar por timeout (default 45)' },
  },
  required: ['id', 'expected'],
};

const TOOLS = [
  {
    name: 'bridge_send_message',
    description: 'Encola un mensaje en la aduana (kind message.send). Queda pending hasta aprobación humana. Con readFromRepo lee el texto desde repoRoot y rechaza rutas que salen de esa carpeta.',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Id de la sesión origen' },
        to: { type: 'string', description: 'Id de la sesión destino' },
        project: { type: 'string', description: 'Slug del proyecto destino (letras, números y guiones)' },
        phase: { type: 'string', enum: ['P0', 'P1', 'P2'] },
        title: { type: 'string' },
        body: { type: 'string' },
        writeToRepoFirst: { type: 'boolean' },
        repoRoot: { type: 'string', description: 'Carpeta raíz para adjuntos con readFromRepo' },
        batch: batchSchema,
        batchId: { type: 'string', description: 'Id del lote ya abierto al que pertenece esta respuesta' },
        urgent: { type: 'boolean', description: 'Si es true, SALTA la barrera batch y dispara correo inmediato; usalo solo para bloqueos criticos. Dejalo en false en reportes normales de cierre dentro de un lote.' },
        attachments: { type: 'array', items: attachmentSchema },
      },
      required: ['from', 'to'],
    },
  },
  {
    name: 'bridge_request_session',
    description: 'Pide abrir una sesión nueva (kind session.spawn). La API valida tool y model contra configs/models.json y el pedido queda retenido en la aduana.',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string' },
        project: { type: 'string', description: 'Slug del proyecto (se deriva del repo si se omite)' },
        phase: { type: 'string', enum: ['P0', 'P1', 'P2'] },
        title: { type: 'string' },
        body: { type: 'string' },
        batch: batchSchema,
        batchId: { type: 'string', description: 'Id del lote ya abierto al que pertenece este pedido' },
        urgent: { type: 'boolean', description: 'Envía el ping de inmediato aunque el lote siga abierto' },
        spawn: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            tool: { type: 'string', description: 'Nombre exacto de la herramienta en configs/models.json' },
            model: { type: 'string', description: 'Model ID exacto de esa herramienta' },
            role: { type: 'string' },
            repo: { type: 'string' },
            animal: { type: 'string' },
            effort: { type: 'string', description: 'Variante de esfuerzo para OpenCode (ej. max)' },
            ephemeral: { type: 'boolean', description: 'Sesión de un solo uso: se archiva al recibir el reporte final' },
            initialPrompt: { type: 'string', maxLength: 32000 },
          },
          required: ['tool', 'model'],
        },
      },
      required: ['from', 'spawn'],
    },
  },
  {
    name: 'bridge_check_status',
    description: 'Consulta un mensaje por messageId (pending, approved, returned o rejected; incluye la nota humana si fue devuelto) o, con listSessions true, las sesiones habilitadas.',
    inputSchema: {
      type: 'object',
      properties: {
        messageId: { type: 'string' },
        listSessions: { type: 'boolean' },
      },
    },
  },
];

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function ok(id, result) {
  send({ jsonrpc: '2.0', id, result });
}

function fail(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

function clean(obj) {
  const out = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

async function api(pathname, options = {}) {
  const res = await fetch(`${API}${pathname}`, {
    method: options.method || 'GET',
    headers: options.body ? { 'content-type': 'application/json' } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let json = {};
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = { message: text.slice(0, 200) };
    }
  }
  if (!res.ok || json.success === false) {
    const details = Array.isArray(json.errors)
      ? json.errors.map((error) => error.message).filter(Boolean).join('; ')
      : '';
    throw new Error(details || json.message || `HTTP ${res.status}`);
  }
  return json;
}

function pending(json) {
  const message = json?.data?.message;
  if (!message?.id) throw new Error('La API no devolvió el mensaje');
  return { id: message.id, status: message.status };
}

async function attachmentsOf(args) {
  if (args.attachments == null) return undefined;
  if (!Array.isArray(args.attachments)) throw new Error('attachments debe ser una lista');
  const out = [];
  for (const item of args.attachments) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.path !== 'string') {
      throw new Error('adjunto inválido');
    }
    const rel = item.path.replaceAll('\\', '/');
    if (item.readFromRepo === true) {
      if (typeof args.repoRoot !== 'string' || !args.repoRoot.trim()) {
        throw new Error('repoRoot es obligatorio cuando readFromRepo es true');
      }
      const target = resolveInside(args.repoRoot, item.path);
      out.push({ path: rel, content: await readFile(target, 'utf8') });
      continue;
    }
    if (typeof item.content !== 'string') throw new Error('content debe ser texto');
    out.push({ path: rel, content: item.content });
  }
  return out;
}

async function sendMessage(args) {
  const json = await api('/api/messages', {
    method: 'POST',
    body: clean({
      from: args.from,
      to: args.to,
      project: args.project,
      kind: 'message.send',
      phase: args.phase,
      title: args.title,
      body: args.body,
      writeToRepoFirst: args.writeToRepoFirst,
      batch: args.batch,
      batchId: args.batchId,
      urgent: args.urgent,
      attachments: await attachmentsOf(args),
    }),
  });
  return pending(json);
}

function destination(spawn) {
  const id = typeof spawn.id === 'string' ? spawn.id.trim() : '';
  return ID_RE.test(id) ? id : 'ADUANA';
}

async function requestSession(args) {
  const spawn = args.spawn && typeof args.spawn === 'object' && !Array.isArray(args.spawn) ? args.spawn : null;
  if (!spawn) throw new Error('spawn es obligatorio');
  const json = await api('/api/messages', {
    method: 'POST',
    body: clean({
      from: args.from,
      to: destination(spawn),
      project: args.project,
      kind: 'session.spawn',
      phase: args.phase,
      title: args.title,
      body: args.body,
      batch: args.batch,
      batchId: args.batchId,
      urgent: args.urgent,
      spawn,
    }),
  });
  return pending(json);
}

async function checkStatus(args) {
  const messageId = typeof args.messageId === 'string' ? args.messageId.trim() : '';
  const wantsSessions = args.listSessions === true;
  if (!messageId && !wantsSessions) throw new Error('Indica messageId o listSessions: true');

  const out = {};
  if (wantsSessions) {
    const json = await api('/api/sessions');
    out.sessions = json.data?.sessions || [];
  }
  if (messageId) {
    const json = await api('/api/messages');
    const message = (json.data?.messages || []).find((item) => item.id === messageId);
    if (!message) throw new Error('Mensaje no encontrado');
    out.id = message.id;
    out.status = message.status;
    if (message.status === 'returned') out.note = typeof message.note === 'string' ? message.note : '';
  }
  return out;
}

function toolResult(data) {
  return {
    content: [{ type: 'text', text: JSON.stringify(data) }],
    structuredContent: data,
  };
}

async function callTool(id, params) {
  const name = params?.name;
  const args = params?.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
    ? params.arguments
    : {};
  if (typeof name !== 'string' || !name) {
    fail(id, -32602, 'Invalid params');
    return;
  }

  let run;
  if (name === 'bridge_send_message') run = () => sendMessage(args);
  else if (name === 'bridge_request_session') run = () => requestSession(args);
  else if (name === 'bridge_check_status') run = () => checkStatus(args);
  else {
    fail(id, -32602, `Herramienta desconocida: ${name}`);
    return;
  }

  try {
    ok(id, toolResult(await run()));
  } catch (err) {
    console.error(`MCP ${name}: ${err.message}`);
    ok(id, { isError: true, content: [{ type: 'text', text: err.message || 'Error' }] });
  }
}

function initializeResult(params) {
  const requested = params?.protocolVersion;
  return {
    protocolVersion: PROTOCOLS.has(requested) ? requested : '2025-11-25',
    capabilities: { tools: { listChanged: false } },
    serverInfo: { name: 'bridge-agentes', version: '0.1.0' },
    instructions: 'Cada llamada queda retenida en la aduana humana hasta que alguien la apruebe, devuelva o rechace.',
  };
}

async function handle(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.method !== 'string') {
    const id = msg && typeof msg === 'object' && !Array.isArray(msg) && Object.prototype.hasOwnProperty.call(msg, 'id')
      ? msg.id
      : null;
    fail(id, -32600, 'Invalid Request');
    return;
  }

  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id');
  if (!hasId) return;

  if (msg.method === 'initialize') {
    ok(msg.id, initializeResult(msg.params));
    return;
  }
  if (msg.method === 'ping') {
    ok(msg.id, {});
    return;
  }
  if (msg.method === 'tools/list') {
    ok(msg.id, { tools: TOOLS });
    return;
  }
  if (msg.method === 'tools/call') {
    await callTool(msg.id, msg.params);
    return;
  }
  fail(msg.id, -32601, `Method not found: ${msg.method}`);
}

async function onLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    fail(null, -32700, 'Parse error');
    return;
  }
  try {
    await handle(msg);
  } catch (err) {
    console.error(`MCP: ${err.message}`);
    const id = msg && typeof msg === 'object' && !Array.isArray(msg) ? msg.id : null;
    if (id != null) fail(id, -32603, 'Error interno');
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let chain = Promise.resolve();
rl.on('line', (line) => {
  chain = chain.then(() => onLine(line), () => onLine(line));
});
rl.on('close', () => {
  process.exit(0);
});
