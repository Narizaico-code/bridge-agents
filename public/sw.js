// Service worker mínimo: solo habilita la instalación como app independiente.
// No cachea nada: cada petición va directo a la red para no servir datos viejos
// de la aduana (cola, sesiones y telemetría cambian todo el tiempo).
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  event.respondWith(fetch(event.request));
});
