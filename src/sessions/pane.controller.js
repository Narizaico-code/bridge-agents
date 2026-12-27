'use strict';

import { httpError } from '../../helpers/safe-path.js';
import { stripAnsi } from '../startup-classifier.js';
import { enterDelayMs, getPaneText, runWezTerm, sendText } from '../wezterm.js';

export const DEFAULT_PANE_LINES = 35;
export const MAX_PANE_LINES = 200;
export const MAX_PANE_INPUT = 200;
export const PANE_ACTIONS = ['enter', 'yes', 'no', 'ctrl_c', 'up', 'down', 'left', 'right', 'esc'];
const ACTION_INPUT = {
  enter: '', yes: 'y', no: 'n', ctrl_c: '\x03',
  up: '\x1b[A', down: '\x1b[B', left: '\x1b[D', right: '\x1b[C', esc: '\x1b',
};
const RAW_KEY_ACTIONS = ['ctrl_c', 'up', 'down', 'left', 'right', 'esc'];
const PANE_ID_RE = /^\d+$/;

export function paneSendKeysArgs(paneId) {
  return ['cli', 'send-text', '--pane-id', String(paneId), '--no-paste'];
}

// Reutiliza el paneId guardado o el que vive en el label `wezterm:pane:<id>`.
export function paneIdFromSession(session) {
  const direct = String(session?.paneId || '').trim();
  if (PANE_ID_RE.test(direct)) return direct;
  const match = String(session?.terminal || '').trim().match(/(?:^|:)pane:(\d+)$/i);
  return match ? match[1] : '';
}

export function clampPaneLines(value) {
  const number = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(number)) return DEFAULT_PANE_LINES;
  return Math.min(MAX_PANE_LINES, Math.max(1, number));
}

// O3 (juez) · El delay del Enter sale de bridge.enterDelayMs (que ya lee
// BRIDGE_ENTER_DELAY_MS) con default 250 ms, igual que el resto del puente:
// enviar Y+ENTER/N+ENTER sin pausa rompe el bracketed paste de las TUIs.
export function paneEnterDelayMs(deps = {}) {
  return enterDelayMs({ enterDelayMs: deps.config?.bridge?.enterDelayMs });
}

function paneIo(deps = {}) {
  const injected = deps.pane || {};
  const bridge = deps.config?.bridge || {};
  const dryRun = bridge.dryRun !== false;
  return {
    getText: injected.getText || ((paneId, options) => getPaneText(paneId, options)),
    sendText: injected.sendText || ((paneId, text) => sendText(paneId, text, {
      dryRun,
      enterDelayMs: paneEnterDelayMs(deps),
      timeout: 15000,
    })),
    sendKeys: injected.sendKeys || ((paneId, keys) => runWezTerm(
      paneSendKeysArgs(paneId),
      { dryRun, input: keys, timeout: 15000 },
    )),
  };
}

async function findSession(deps, id) {
  if (!deps.sessions?.read) throw httpError(500, 'Almacén de sesiones no disponible');
  const data = await deps.sessions.read();
  const session = (data.sessions || []).find((item) => item.id === id);
  if (!session) throw httpError(404, 'Sesión no encontrada');
  return session;
}

function lastLines(text, lines) {
  const clean = stripAnsi(text).replace(/\r/g, '');
  const parts = clean.split('\n');
  if (parts.length && parts[parts.length - 1] === '') parts.pop();
  return parts.slice(-lines).join('\n');
}

// P3-08 · GET /api/sessions/:id/pane: últimas ~35 líneas limpias del pane.
export async function readSessionPane(deps, req, res) {
  const session = await findSession(deps, req.params.id);
  const paneId = paneIdFromSession(session);
  const lines = clampPaneLines(req.query.lines);
  const fetchedAt = new Date().toISOString();
  const payload = {
    ok: false, sessionId: session.id, paneId, lines, text: '', fetchedAt, error: '',
  };
  if (!paneId) {
    payload.error = 'La sesión no tiene un pane WezTerm válido';
    res.json({ success: true, message: 'Pane de la sesión', data: payload });
    return;
  }
  const io = paneIo(deps);
  try {
    const result = await io.getText(paneId, { startLine: -MAX_PANE_LINES });
    payload.ok = result?.ok !== false;
    payload.error = result?.error || '';
    payload.text = payload.ok ? lastLines(result?.text, lines) : '';
  } catch (error) {
    payload.error = error?.message || String(error);
  }
  res.json({ success: true, message: 'Pane de la sesión', data: payload });
}

// P3-08 · POST /api/sessions/:id/pane/input: teclas rápidas o texto corto.
export async function sendSessionPaneInput(deps, req, res) {
  const session = await findSession(deps, req.params.id);
  const paneId = paneIdFromSession(session);
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
  const hasText = body.text !== undefined && body.text !== null;
  if (action && hasText) throw httpError(400, 'Envía action o text, no ambos');
  if (action && !PANE_ACTIONS.includes(action)) {
    throw httpError(400, `action inválida: usa ${PANE_ACTIONS.join(', ')}`);
  }
  if (!action && !hasText) throw httpError(400, 'Envía action o text');
  if (hasText && typeof body.text !== 'string') throw httpError(400, 'text debe ser texto');
  if (hasText && !body.text.trim()) throw httpError(400, 'text vacío');
  if (hasText && body.text.length > MAX_PANE_INPUT) {
    throw httpError(400, `text supera ${MAX_PANE_INPUT} caracteres`);
  }
  const label = action || 'text';
  const payload = { ok: false, action: label, paneId, error: '' };
  if (!paneId) {
    payload.error = 'La sesión no tiene un pane WezTerm válido';
    res.json({ success: true, message: 'Entrada enviada al pane', data: payload });
    return;
  }
  const io = paneIo(deps);
  try {
    if (action && RAW_KEY_ACTIONS.includes(action)) await io.sendKeys(paneId, ACTION_INPUT[action]);
    else if (action) await io.sendText(paneId, ACTION_INPUT[action]);
    else if (body.submit === true) await io.sendText(paneId, body.text);
    else await io.sendKeys(paneId, body.text);
    payload.ok = true;
  } catch (error) {
    payload.error = error?.message || String(error);
  }
  res.json({ success: true, message: 'Entrada enviada al pane', data: payload });
}
