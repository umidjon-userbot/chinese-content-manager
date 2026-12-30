// Service worker: hamma narsa network-first (yangi versiya darhol ko'rinadi), oflaynda — kesh.
const CACHE = 'ccm-v37';
const ASSETS = [
  './',
  'index.html',
  'css/style.css',
  'js/app.js',
  'js/storage.js',
  'js/validator.js',
  'js/formatter.js',
  'js/calendar.js',
  'js/utils.js',
  'js/telegram.js',
  'js/github.js',
  'js/auth.js',
  'js/bridge.js',
  'js/series-tool.js',
  'js/series-form.js',
  'js/schedule.js',
  'js/easy.js',
  'js/buttons.js',
  'js/instagram.js',
  'js/series-edit.js',
  'manifest.json',
  'prompts/content_prompt.md',
  'assets/icons/icon.svg',
  'assets/icons/icon-192.png',
  'assets/icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.includes('/data/')) {
    // Network-first: oflaynda oxirgi saqlangan nusxa
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(url.pathname, copy));
          }
          return res;
        })
        .catch(() => caches.match(url.pathname)),
    );
    return;
  }

  event.respondWith(
    fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' })
      .then(async (res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(url.pathname, copy));
          return res;
        }
        // Pages qayta joylanayotganda fayl bir lahza 404 bo'lishi mumkin — keshdagi nusxa bilan ishlaymiz
        const old = await caches.match(req, { ignoreSearch: true }) || await caches.match(url.pathname);
        return old || res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }).then((m) => m || caches.match(url.pathname))),
  );
});
