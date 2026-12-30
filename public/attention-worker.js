self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('push', event => {
  let payload;
  try { payload = event.data?.json(); }
  catch { return; }
  if (payload?.type !== 'attention') return;
  event.waitUntil(self.registration.showNotification('Citas por Whats', {
    body: 'Hay una conversación que pide atención.',
    icon: '/app-icon-192.png',
    tag: 'piden-atencion',
  }));
});

self.addEventListener('notificationclick', event => {
  if (event.notification.tag !== 'piden-atencion') return;
  event.notification.close();
  const target = new URL('/dashboard#atencion', self.location.origin);
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = windows.find(client => {
      const url = new URL(client.url);
      return url.origin === target.origin && url.pathname === target.pathname;
    });
    if (existing) {
      try {
        const navigated = await existing.navigate(target.href);
        if (navigated) return navigated.focus();
      } catch { /* The original window may have closed. */ }
    }
    return self.clients.openWindow(target.href);
  })());
});
