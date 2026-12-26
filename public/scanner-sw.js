/* ============================================================
   ENTRA: scanner-sw.js
   Keeps a copy of the scanner page on the phone, so it opens
   without a signal. Online, the newest version is always used.
   It never keeps an answer from /api.
   ============================================================ */
const BOX = 'entra-scanner-v1';
const FILES = ['/scanner', '/assets/site.css', '/assets/env.js', '/assets/entra.js', '/assets/gate.js', '/assets/pages/scanner.js', '/assets/vendor/supabase.js',
  '/assets/vendor/html5-qrcode.min.js', '/assets/fonts/space-grotesk.woff2', '/assets/fonts/space-grotesk-ext.woff2', '/assets/favicon.svg', '/manifest.webmanifest'];

self.addEventListener('install', (e) => { e.waitUntil(caches.open(BOX).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((n) => n.startsWith('entra-scanner-') && n !== BOX).map((n) => caches.delete(n)))).then(() => self.clients.claim())); });

self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  const page = e.request.mode === 'navigate', key = page ? '/scanner' : u.pathname;
  if (page && u.pathname !== '/scanner') return;
  e.respondWith((async () => {
    const box = await caches.open(BOX), kept = await box.match(key);
    // With a weak signal the copy opens after two seconds instead of a blank screen.
    const net = fetch(e.request).then((r) => { if (r.ok && r.type === 'basic' && !r.redirected && FILES.includes(key)) box.put(key, r.clone()); return r; });
    if (!kept) return net;
    net.catch(() => null);
    return Promise.race([net.catch(() => kept.clone()), new Promise((ok) => setTimeout(() => ok(kept.clone()), 2000))]);
  })());
});
