/* Warranty Vault service worker. Scoped to its own folder (registered as ./sw.js).
   App shell: network first with a short timeout, falling back to the cache, so it works offline
   and picks up new versions when online. The pinned JSZip file is immutable, so it is served cache first.
   Bump VERSION when the shell changes. */
const VERSION = 'v2';
const CACHE = 'warranty-vault-' + VERSION;
const JSZIP = 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js';
const SHELL = ['./', './index.html', './core.js', './db.js', './app.js', './manifest.webmanifest',
  './icons/favicon.svg', './icons/icon-192.png', './icons/icon-512.png', './icons/icon-maskable-512.png', './icons/apple-touch-icon.png'];
// The shared Drive sync module on the hub. Best effort: if it can't be fetched, the app still installs and works without sync.
const SYNC = ['/sync/v1/tuna-sync.js', '/sync/v1/config.js'];

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(SHELL);
    // Backups need JSZip offline too. A failure here (offline install) must not block the app.
    try { await cache.add(new Request(JSZIP, { mode: 'cors', credentials: 'omit' })); } catch (err) {}
    await Promise.all(SYNC.map(u => cache.add(u).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('warranty-vault-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

function fromNetwork(req, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    fetch(req).then(res => { clearTimeout(timer); resolve(res); }, err => { clearTimeout(timer); reject(err); });
  });
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.href === JSZIP) {
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(JSZIP);
      if (hit) return hit;
      const res = await fetch(new Request(JSZIP, { mode: 'cors', credentials: 'omit' }));
      if (res.ok) cache.put(JSZIP, res.clone());
      return res;
    })());
    return;
  }
  if (url.origin !== location.origin) return;
  const inScope = url.pathname.startsWith(new URL(self.registration.scope).pathname);
  const isSync = url.pathname.startsWith('/sync/v1/') && !url.pathname.endsWith('.html'); // network first too, so config changes arrive
  if (!inScope && !isSync) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fromNetwork(req, 3500);
      if (res.ok) cache.put(req, res.clone());
      return res;
    } catch (err) {
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      if (req.mode === 'navigate') return (await cache.match('./index.html')) || (await cache.match('./'));
      return Response.error();
    }
  })());
});
