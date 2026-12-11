// عامل خدمة: يخزّن ملفات الواجهة الثابتة فقط ويستقبل إشعارات الجوال الفورية (Web Push).
const CACHE = 'fajr-shell-v17';
const SHELL = ['/', '/css/app.css', '/js/app.js', '/js/api.js', '/js/dom.js', '/js/push.js', '/js/scanner.js', '/icons/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname === '/manifest.webmanifest') return;
  // الشبكة أولًا ثم الكاش عند انقطاع الاتصال
  e.respondWith(
    fetch(e.request).then((res) => {
      if (res.ok && /\.(js|css|woff2|png|html)$|^\/$/.test(url.pathname)) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
      }
      return res;
    }).catch(() => caches.match(e.request))
  );
});

// استقبال إشعارات الجوال الفورية (تصل مع نغمة التنبيه والاهتزاز الافتراضيين للجهاز)
self.addEventListener('push', (e) => {
  let data = {};
  try {
    data = e.data ? e.data.json() : {};
  } catch {
    data = { title: 'إعلان جديد', body: e.data ? e.data.text() : '' };
  }
  const title = data.title || 'إعلان جديد';
  const options = {
    body: data.body || '',
    icon: data.icon || '/icons/icon-192.png',
    badge: data.badge || '/icons/icon-192.png',
    tag: data.tag || 'fajr-announcement',
    renotify: true,
    silent: false,
    vibrate: [200, 100, 200],
    dir: 'rtl',
    lang: 'ar',
    data: { url: data.url || '/#/me', link_url: data.link_url || null, id: data.id || null },
  };
  e.waitUntil(self.registration.showNotification(title, options));
});

// عند الضغط على الإشعار: يفتح التطبيق مباشرة على صفحة المشترك (فتظهر نافذة الإعلان)
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const targetUrl = new URL(e.notification.data?.url || '/#/me', self.location.origin).href;
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if (client.url.startsWith(self.location.origin) && 'focus' in client) {
          if ('navigate' in client && client.url !== targetUrl) {
            client.navigate(targetUrl).catch(() => {});
          }
          return client.focus();
        }
      }
      return self.clients.openWindow(targetUrl);
    })
  );
});
