// Civilion Home service worker: lets the app open fast and be installed.
// Data (bills, chat, photos) always comes live from the server; only the app shell is cached.
const CACHE = 'civilion-shell-v4';
const BASE = new URL('./', self.location).pathname; // "/" or "/civilion-home/"

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll([BASE, BASE + 'manifest.webmanifest'])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;

  // Page navigations: try network, fall back to cached shell when offline
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).catch(() => caches.match(BASE)));
    return;
  }
  // Built assets have hashed names: cache-first is safe
  if (url.pathname.startsWith(BASE + 'assets/') || url.pathname.startsWith(BASE + 'icons/')) {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(req, copy));
      return res;
    })));
  }
});

// Phone notifications sent by the 'notify' function
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'Civilion Home', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Civilion Home', {
    body: d.body || '',
    icon: BASE + 'icons/icon-192.png',
    badge: BASE + 'icons/icon-192.png',
    // lead alerts and client chat messages each stay on the phone; other kinds replace the previous one
    tag: d.tag && !/^(lead|chat_client)/.test(String(d.tag)) ? d.tag : undefined,
    renotify: !!d.tag && !/^(lead|chat_client)/.test(String(d.tag)),
    data: { url: d.url || BASE, title: d.title || '' },
    // client alerts (not staff /admin ones) get a "Reply in chat" button (Android / desktop Chrome)
    actions: d.url && !d.url.includes('/admin') ? [{ action: 'reply', title: 'Reply in chat' }] : [],
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const data = e.notification.data || {};
  const url = e.action === 'reply'
    ? self.location.origin + BASE + 'chat?draft=' + encodeURIComponent(`About "${data.title || ''}": `)
    : data.url || BASE;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const open = list.find((c) => c.url.startsWith(self.location.origin + BASE));
    if (open) { open.navigate(url).catch(() => {}); return open.focus(); }
    return self.clients.openWindow(url);
  }));
});
