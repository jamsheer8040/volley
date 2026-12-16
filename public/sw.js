// Saves only the public files listed here. Bookings, payments, tickets, staff pages and scan results
// always come from the server, and are never saved on the phone.
// Change the version whenever a listed file changes.
const version = 'finser-1';
const publicFiles = ['/offline.html', '/sasc-logo.webp', '/icons/app-192.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(version).then((cache) => cache.addAll(publicFiles.map((file) => new Request(file, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((names) => Promise.all(names.filter((name) => name !== version).map((name) => caches.delete(name)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const { request } = event, url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (publicFiles.includes(url.pathname)) {
    event.respondWith(caches.match(url.pathname).then((saved) => saved ?? fetch(request)));
  } else if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(async () => (await caches.match('/offline.html')) ?? Response.error()));
  }
});
