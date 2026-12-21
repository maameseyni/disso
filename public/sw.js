/*
 * Service worker : garde l'application en cache pour qu'elle s'ouvre vite,
 * même avec un réseau faible. Les discussions ne passent JAMAIS par ce cache
 * (elles passent par la WebSocket, que le service worker ne voit pas).
 */
const CACHE = 'disso-v113';
const SHELL = [
  '/',
  '/index.html',
  '/styles.css',
  '/fonts/fraunces-disso.woff2',
  '/fonts/sora-latin.woff2',
  '/fonts/manrope-latin.woff2',
  '/flags.js',
  '/app.js',
  '/filter.js',
  '/voice.js',
  '/pitch-worklet.js',
  '/theme.js',
  '/manifest.webmanifest',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Réseau d'abord (pour avoir la dernière version), cache si pas de réseau.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname === '/ws') return;
  // Jamais de cache pour l'API ni pour l'administration
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/admin')) return;
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req).then((hit) => hit || caches.match('/index.html')))
  );
});
