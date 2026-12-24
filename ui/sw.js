// Keeps the app itself on the phone, so that it opens at once and without a connection. Answers of the API are never stored here.
const V = 'axiom-__HASH__', FILES = ['/', '/app.js?v=__HASH__', '/app.css?v=__HASH__', '/know.js?v=__HASH__', '/icon.svg', '/manifest.webmanifest'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(V).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((x) => x !== V).map((x) => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (e.request.mode === 'navigate') {
    if (u.pathname !== '/') return;
    // The newest page when the network answers soon, otherwise the stored one.
    e.respondWith(Promise.race([fetch(e.request), new Promise((_, no) => setTimeout(no, 3500))]).catch(() => caches.match('/').then((r) => r || fetch(e.request))));
  } else if (FILES.includes(u.pathname + u.search)) e.respondWith(caches.match(e.request).then((r) => r || fetch(e.request)));
});
