'use strict';

import { WebSocketServer } from 'ws';
import { verifyAccess } from '../middlewares/access-auth.js';

export function createHub() {
  const listeners = new Set();
  return {
    publish(event) {
      for (const listener of listeners) listener(event);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export function attachWebSocket(server, hub, options = {}) {
  const token = options.token || '';
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    verifyClient: (info, done) => {
      if (verifyAccess(info.req, token)) {
        done(true);
        return;
      }
      if (token) done(false, 401, 'Acceso remoto: token requerido');
      else done(false, 403, 'Acceso remoto bloqueado: BRIDGE_ACCESS_TOKEN no configurado');
    },
  });
  wss.on('connection', (socket) => {
    socket.send(JSON.stringify({ type: 'hello', data: { ok: true } }));
  });
  hub.subscribe((event) => {
    const payload = JSON.stringify(event);
    for (const client of wss.clients) {
      if (client.readyState === 1) client.send(payload);
    }
  });
  return wss;
}
