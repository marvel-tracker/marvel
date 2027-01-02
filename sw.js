// ההתראות הוסרו. הקובץ רק מבטל את עצמו במכשירים שכבר נרשמו
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(
    self.registration.pushManager.getSubscription()
        .then((sub) => sub && sub.unsubscribe())
        .catch(() => {})
        .then(() => self.registration.unregister())
));
