// קבלת התראות. בכוונה לא שומר שום קובץ, כדי שהאתר תמיד יהיה עדכני
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => {
    let m = {};
    try { m = e.data.json(); } catch (_) {}
    e.waitUntil(self.registration.showNotification(m.title || 'מארוול', {
        body: m.body || '', icon: 'images/icon-192.png', badge: 'images/icon-192.png', tag: m.tag || undefined, data: { url: './' }
    }));
});
self.addEventListener('notificationclick', (e) => {
    e.notification.close();
    e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
        const open = list.find((c) => c.url.startsWith(self.registration.scope));
        return open ? open.focus() : self.clients.openWindow(self.registration.scope);
    }));
});
