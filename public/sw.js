// Service worker: shows reminder pushes sent by the `notify` edge function.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let m = {};
  try { m = event.data.json(); } catch { m = { title: 'Glasswing', body: event.data?.text() || '' }; }
  event.waitUntil(self.registration.showNotification(m.title || 'Glasswing', {
    body: m.body || '', tag: m.tag, renotify: true, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png',
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = all.find(c => c.url.includes(self.registration.scope));
    if (open) return open.focus();
    return self.clients.openWindow(self.registration.scope);
  })());
});
