'use strict';

import { timingSafeEqual } from 'node:crypto';

export const ACCESS_COOKIE = 'bridge_access';

export function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    if (name) out[name] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return out;
}

function sameSecret(provided, expected) {
  const a = Buffer.from(String(provided || ''));
  const b = Buffer.from(String(expected || ''));
  if (!a.length || a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function loopback(ip) {
  const clean = String(ip || '').trim().replace(/^::ffff:/i, '');
  return clean === '127.0.0.1' || clean === '::1';
}

// ngrok/Tailscale llegan como 127.0.0.1 + X-Forwarded-For remoto: se exige
// token en cuanto la petición no es estrictamente local.
export function isLocalRequest(req) {
  if (!loopback(req.socket?.remoteAddress)) return false;
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return !forwarded || loopback(forwarded);
}

export function tokenFromRequest(req) {
  const header = String(req.headers.authorization || '');
  const bearer = /^Bearer\s+(.+)$/i.exec(header);
  if (bearer) return bearer[1].trim();
  const direct = req.headers['x-bridge-token'];
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  return parseCookies(req.headers.cookie)[ACCESS_COOKIE] || '';
}

export function credentialsOk(req, token) {
  return sameSecret(tokenFromRequest(req), token);
}

export function verifyAccess(req, token) {
  if (isLocalRequest(req)) return true;
  if (!token) return false;
  return credentialsOk(req, token);
}

function wantsJson(req) {
  const accept = String(req.headers.accept || '');
  return req.path.startsWith('/api/') || req.path === '/ws' || accept.includes('application/json');
}

export function loginPage(error = '') {
  return `<!DOCTYPE html>
<html lang="es"><head><meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>ADUANA // ACCESO</title>
<style>
  html,body{margin:0;height:100%;background:#000;color:#fff;font-family:Consolas,monospace;}
  body{display:flex;align-items:center;justify-content:center;padding:18px;}
  .box{width:100%;max-width:380px;background:#fff;color:#000;border:4px solid #ffe600;padding:20px;}
  h1{margin:0 0 4px;font-size:20px;letter-spacing:1px;}
  p{margin:0 0 16px;font-size:12px;}
  label{display:block;font-size:11px;font-weight:700;margin-bottom:6px;text-transform:uppercase;}
  input{width:100%;box-sizing:border-box;border:3px solid #000;padding:14px;font-size:18px;font-family:inherit;}
  button{width:100%;margin-top:12px;min-height:52px;border:3px solid #000;background:#ffe600;color:#000;
    font-weight:700;font-size:15px;font-family:inherit;cursor:pointer;}
  .err{margin-top:12px;background:#000;color:#fff;border-left:6px solid #ff0044;padding:8px;font-size:12px;}
</style></head>
<body><div class="box">
  <h1>ADUANA // PIN</h1>
  <p>Acceso remoto al puente. Escribe el token configurado en BRIDGE_ACCESS_TOKEN.</p>
  <form method="POST" action="/access">
    <label for="token">PIN / TOKEN</label>
    <input id="token" name="token" type="password" autocomplete="current-password" autofocus />
    <button type="submit">ENTRAR</button>
  </form>
  ${error ? `<div class="err">${error}</div>` : ''}
</div></body></html>`;
}

function blockedPage() {
  return `<!DOCTYPE html>
<html lang="es"><head><meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>ADUANA // ACCESO BLOQUEADO</title>
<style>
  html,body{margin:0;height:100%;background:#000;color:#fff;font-family:Consolas,monospace;}
  body{display:flex;align-items:center;justify-content:center;padding:18px;}
  .box{width:100%;max-width:420px;background:#fff;color:#000;border:4px solid #ff0044;padding:20px;}
  h1{margin:0 0 8px;font-size:18px;letter-spacing:1px;}
  p{margin:0 0 10px;font-size:12px;line-height:1.5;}
  code{background:#000;color:#ffe600;padding:2px 4px;}
</style></head>
<body><div class="box">
  <h1>ADUANA // ACCESO BLOQUEADO</h1>
  <p>Acceso remoto bloqueado: <code>BRIDGE_ACCESS_TOKEN</code> no está configurado.</p>
  <p>Sin token solo se permite el acceso desde loopback local (127.0.0.1 / ::1). Define un token en <code>.env</code> y reinicia la Aduana.</p>
</div></body></html>`;
}

function denyNoToken(req, res) {
  if (wantsJson(req)) {
    res.status(403).json({
      success: false,
      message: 'Acceso remoto bloqueado: BRIDGE_ACCESS_TOKEN no configurado',
      errors: [{ field: 'authorization', message: 'Sin token solo se permite loopback local' }],
    });
    return;
  }
  res.status(403).type('html').send(blockedPage());
}

export function accessAuth({ token, cookieName = ACCESS_COOKIE } = {}) {
  return (req, res, next) => {
    if (!token) {
      if (isLocalRequest(req)) return next();
      denyNoToken(req, res);
      return;
    }

    if (req.path === '/access') {
      if (req.method === 'GET') {
        res.status(200).type('html').send(loginPage());
        return;
      }
      const provided = typeof req.body?.token === 'string'
        ? req.body.token.trim()
        : tokenFromRequest(req);
      if (!sameSecret(provided, token)) {
        res.status(401).type('html').send(loginPage('PIN incorrecto.'));
        return;
      }
      res.setHeader(
        'Set-Cookie',
        `${cookieName}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${
          req.secure ? '; Secure' : ''
        }`,
      );
      res.redirect(303, '/');
      return;
    }

    if (isLocalRequest(req)) return next();
    if (credentialsOk(req, token)) {
      // Recuerda el PIN en el teléfono para las siguientes peticiones.
      if (!parseCookies(req.headers.cookie)[cookieName]) {
        res.setHeader(
          'Set-Cookie',
          `${cookieName}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${
            req.secure ? '; Secure' : ''
          }`,
        );
      }
      return next();
    }
    if (wantsJson(req)) {
      res.status(401).json({
        success: false,
        message: 'Acceso remoto: token requerido',
        errors: [{ field: 'authorization', message: 'Envía X-Bridge-Token o Authorization: Bearer' }],
      });
      return;
    }
    res.status(401).type('html').send(loginPage());
  };
}
