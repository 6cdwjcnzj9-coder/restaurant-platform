/* يحفظ ملفات المنصة على الجهاز لتفتح بدون إنترنت. مع الاتصال تُجلب أحدث نسخة دائماً. */
var CACHE = 'rp-shell-v10';
var SHELL = ['./', 'index.html', 'calc.js', 'db.js', 'config.js', 'manifest.webmanifest', 'apple-touch-icon.png', 'favicon.png', 'icon-192.png', 'icon-512.png',
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.1/dist/umd/supabase.js'];
var CDN = /^https:\/\/(cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com|fonts\.googleapis\.com|fonts\.gstatic\.com)\//;

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return Promise.all(SHELL.map(function (u) { return c.add(new Request(u, { cache: 'reload' })).catch(function () {}); }));
  }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (ks) {
    return Promise.all(ks.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

function fromCache(req) {
  return caches.match(req, { ignoreSearch: true }).then(function (r) {
    return r || (req.mode === 'navigate' ? caches.match('index.html', { ignoreSearch: true }) : undefined);
  });
}
self.addEventListener('fetch', function (e) {
  var req = e.request, url = req.url;
  if (req.method !== 'GET') return;
  var same = url.indexOf(self.registration.scope) === 0;
  if (!same && !CDN.test(url)) return; // طلبات قاعدة البيانات لا تمر من هنا
  e.respondWith(new Promise(function (resolve) {
    var done = false;
    var t = setTimeout(function () { fromCache(req).then(function (r) { if (r && !done) { done = true; resolve(r); } }); }, 4000);
    fetch(req).then(function (res) {
      if (res && (res.ok || res.type === 'opaque')) { var cp = res.clone(); caches.open(CACHE).then(function (c) { c.put(req, cp); }); }
      clearTimeout(t); if (!done) { done = true; resolve(res); }
    }, function () {
      clearTimeout(t);
      fromCache(req).then(function (r) { if (!done) { done = true; resolve(r || Response.error()); } });
    });
  }));
});
