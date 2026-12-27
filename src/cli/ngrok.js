'use strict';

import { spawn } from 'node:child_process';
import { findBinaryOnPath } from './doctor.js';

export const NGROK_API_URL = 'http://127.0.0.1:4040/api/tunnels';
export const NGROK_ACTIVATE_HINT =
  'ngrok no disponible; actívalo con: winget install --id Ngrok.Ngrok --exact y ngrok config add-authtoken <token>';

const tunnelCache = new Map();

export function isNgrokDisabled(env = process.env) {
  return String(env?.BRIDGE_NGROK ?? '').trim().toLowerCase() === 'false';
}

export function isNgrokForced(env = process.env) {
  return String(env?.BRIDGE_NGROK ?? '').trim().toLowerCase() === 'true';
}

function tunnelAddressMatches(addr, port) {
  if (!addr) return false;
  const text = String(addr).trim();
  if (text === String(port)) return true;
  try {
    const parsed = new URL(text.includes('://') ? text : `http://${text}`);
    if (Number(parsed.port) === Number(port)) return true;
  } catch {
    // sigue con la comparación textual
  }
  return new RegExp(`[:/]${port}(?:/|$)`).test(text);
}

// Extrae la public_url https del primer túnel cuyo backend apunte al puerto.
export function findNgrokTunnelUrl(data, port) {
  const tunnels = Array.isArray(data?.tunnels) ? data.tunnels : [];
  const matches = tunnels.filter((tunnel) => {
    const addr = tunnel?.config?.addr ?? tunnel?.addr;
    return tunnelAddressMatches(addr, port);
  });
  const secure = matches.find((tunnel) => /^https:\/\//i.test(String(tunnel?.public_url || '')));
  const chosen = secure || matches.find((tunnel) => /^https?:\/\//i.test(String(tunnel?.public_url || '')));
  return chosen ? String(chosen.public_url) : null;
}

export async function fetchNgrokTunnels(options = {}) {
  const apiUrl = options.apiUrl || NGROK_API_URL;
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 800;
  const fetchImpl = options.fetchImpl || options.fetch || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    return { ok: false, tunnels: [], error: 'fetch no disponible' };
  }
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      try { controller.abort(); } catch { /* sin abort */ }
      reject(new Error('timeout ngrok API'));
    }, Math.max(1, timeoutMs));
  });
  const request = (async () => {
    const response = await fetchImpl(apiUrl, { signal: controller.signal });
    if (response && Array.isArray(response.tunnels)) {
      return { ok: true, tunnels: response.tunnels, data: response };
    }
    if (!response?.ok) {
      return { ok: false, tunnels: [], error: `HTTP ${response?.status ?? 'error'}` };
    }
    const data = await response.json();
    return { ok: true, tunnels: Array.isArray(data?.tunnels) ? data.tunnels : [], data };
  })();
  try {
    return await Promise.race([request, timeout]);
  } catch (error) {
    request.catch(() => {});
    return { ok: false, tunnels: [], error: error?.message || String(error) };
  } finally {
    clearTimeout(timer);
  }
}

export function findNgrokExecutable(options = {}) {
  if (typeof options.commandExists === 'function') {
    const found = options.commandExists('ngrok');
    return typeof found === 'string' ? found || null : found ? 'ngrok' : null;
  }
  if (typeof options.runner === 'function') {
    const platform = options.platform || process.platform;
    const command = platform === 'win32' ? 'where' : 'which';
    try {
      const res = options.runner(command, ['ngrok']);
      const line = String(res?.stdout || '').split(/\r?\n/).map((item) => item.trim()).find(Boolean);
      if (res?.ok && line) return line;
    } catch {
      // cae a la búsqueda portable
    }
  }
  if (options.findExecutable) {
    try {
      return options.findExecutable('ngrok') || null;
    } catch {
      return null;
    }
  }
  return findBinaryOnPath('ngrok', {
    platform: options.platform || process.platform,
    env: options.env || process.env,
  });
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function safeUnref(child) {
  try {
    if (child && typeof child.unref === 'function') child.unref();
  } catch {
    // proceso ya cerrado
  }
}

function normalizeProbe(probe) {
  if (!probe) return { ok: false, tunnels: [] };
  if (Array.isArray(probe)) return { ok: true, tunnels: probe, data: { tunnels: probe } };
  if (typeof probe !== 'object') return { ok: false, tunnels: [] };
  if ('ok' in probe) {
    const tunnels = Array.isArray(probe.tunnels)
      ? probe.tunnels
      : Array.isArray(probe.data?.tunnels) ? probe.data.tunnels : [];
    return { ...probe, tunnels, data: probe.data || { tunnels } };
  }
  if (Array.isArray(probe.tunnels)) return { ok: true, tunnels: probe.tunnels, data: probe };
  return { ok: false, tunnels: [] };
}

function errorMessageFor(result, output) {
  const line = result.status === 'disabled'
    ? ''
    : result.status === 'error'
      ? `Acceso remoto (ngrok) no disponible: ${result.reason || 'revisa ngrok config add-authtoken <token>'}. Actívalo con: winget install --id Ngrok.Ngrok --exact y ngrok config add-authtoken <token>`
      : NGROK_ACTIVATE_HINT;
  if (line && output && typeof output.write === 'function') output.write(`${line}\n`);
  return line || null;
}

// Intenta reutilizar un túnel activo o lanzar `ngrok http <port>` en segundo
// plano. Nunca lanza excepciones hacia el arranque del servidor.
export async function ensureNgrokTunnel(options = {}) {
  const port = Number(options.port || options.config?.port || 4310);
  const env = options.env || process.env;
  const output = options.output || null;
  const rawReadTunnels = options.readTunnels || options.getTunnels
    || ((opts) => fetchNgrokTunnels(opts));
  const readTunnels = async (opts) => normalizeProbe(await rawReadTunnels(opts));
  const sleep = options.sleep || defaultSleep;
  const pollIntervalMs = Number.isFinite(options.pollIntervalMs) ? options.pollIntervalMs : 350;
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 6000;
  const spawnImpl = options.spawnImpl || options.spawn || spawn;

  if (isNgrokDisabled(env)) {
    return { ok: false, status: 'disabled', url: null, message: null, printed: null };
  }

  const first = await readTunnels({ timeoutMs: options.apiTimeoutMs || 800 });
  const existing = first?.ok ? findNgrokTunnelUrl(first.data || { tunnels: first.tunnels }, port) : null;
  if (existing) {
    const message = `Acceso remoto (ngrok): ${existing}`;
    if (output && typeof output.write === 'function') output.write(`${message}\n`);
    return { ok: true, status: 'reused', url: existing, message, printed: message };
  }

  const executable = findNgrokExecutable(options);
  const forced = isNgrokForced(env);
  if (!executable && !forced) {
    const result = {
      ok: false,
      status: 'not-installed',
      url: null,
      reason: 'ngrok no está instalado en PATH',
      message: NGROK_ACTIVATE_HINT,
    };
    result.printed = errorMessageFor(result, output);
    return result;
  }

  let child;
  try {
    child = spawnImpl(options.ngrokCommand || 'ngrok', ['http', String(port)], {
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
    });
    safeUnref(child);
  } catch (error) {
    const result = {
      ok: false,
      status: 'error',
      url: null,
      reason: error?.message || String(error),
      message: NGROK_ACTIVATE_HINT,
      child: null,
    };
    result.printed = errorMessageFor(result, output);
    return result;
  }

  if (child && typeof child.on === 'function') {
    child.on('error', () => {
      // El fallo real se refleja en el polling sin tumbar el servidor.
    });
  }

  const deadline = Date.now() + Math.max(pollIntervalMs, timeoutMs);
  let lastError = null;
  while (Date.now() <= deadline) {
    if (pollIntervalMs > 0) await sleep(pollIntervalMs);
    const probe = await readTunnels({ timeoutMs: options.apiTimeoutMs || 800 });
    if (!probe?.ok) {
      lastError = probe?.error || lastError;
      continue;
    }
    const url = findNgrokTunnelUrl(probe.data || { tunnels: probe.tunnels }, port);
    if (url) {
      const message = `Acceso remoto (ngrok): ${url}`;
      if (output && typeof output.write === 'function') output.write(`${message}\n`);
      return { ok: true, status: 'started', url, message, printed: message, child };
    }
  }

  const result = {
    ok: false,
    status: 'error',
    url: null,
    reason: lastError || 'ngrok no publicó el túnel a tiempo (revisa ngrok config add-authtoken <token>)',
    message: NGROK_ACTIVATE_HINT,
    child,
  };
  result.printed = errorMessageFor(result, output);
  return result;
}

// Resuelve el enlace desde la API local de ngrok con caché corta para que
// `/api/config` nunca bloquee el servidor.
export async function getNgrokUrl(options = {}) {
  const port = Number(options.port || 4310);
  const cacheTtlMs = Number.isFinite(options.cacheTtlMs) ? options.cacheTtlMs : 5000;
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 400;
  if (isNgrokDisabled(options.env || process.env)) return null;
  const now = Date.now();
  const cached = tunnelCache.get(port);
  if (cached && cached.expires > now) return cached.url;
  const probe = await fetchNgrokTunnels({ fetchImpl: options.fetchImpl, timeoutMs });
  const url = probe.ok ? findNgrokTunnelUrl(probe.data || { tunnels: probe.tunnels }, port) : null;
  tunnelCache.set(port, { url, expires: now + cacheTtlMs });
  return url;
}

export function clearNgrokCache() {
  tunnelCache.clear();
}

// Arranque desde index.js: envuelve ensureNgrokTunnel e imprime una sola línea.
export async function startServerNgrok(options = {}) {
  const result = await ensureNgrokTunnel(options);
  if (!result.ok && result.status !== 'disabled' && !result.printed && options.output) {
    options.output.write(`${result.message || NGROK_ACTIVATE_HINT}\n`);
  }
  return result;
}

export function createNgrokManager(options = {}) {
  let state = null;
  let pending = null;
  return {
    async start() {
      if (!pending) pending = ensureNgrokTunnel(options).then((result) => {
        state = result;
        return result;
      });
      return pending;
    },
    getUrlSync() {
      return state?.url || null;
    },
    async getUrl() {
      if (state?.url) return state.url;
      if (isNgrokDisabled(options.env || process.env)) return null;
      try {
        const cached = typeof options.getUrlImpl === 'function'
          ? await options.getUrlImpl()
          : await getNgrokUrl({
            port: options.port,
            env: options.env,
            fetchImpl: options.fetchImpl,
            timeoutMs: 400,
          });
        return cached || null;
      } catch {
        return null;
      }
    },
  };
}
