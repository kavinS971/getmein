// GetMeIn Admin service worker: makes the admin installable as an app.
// Admin data is never cached; when offline, pages show a short notice instead.
const OFFLINE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Offline — GetMeIn Admin</title>
<body style="font-family:system-ui,sans-serif;background:#faf7f1;color:#123528;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center;padding:24px">
<div><h2>You're offline</h2><p>Connect to the internet to manage your store.</p>
<button onclick="location.reload()" style="background:#123528;color:#fff;border:0;border-radius:999px;padding:12px 26px;font-size:1rem">Try again</button></div></body>`;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', e => {
  if (e.request.mode !== 'navigate') return;
  e.respondWith(fetch(e.request).catch(() =>
    new Response(OFFLINE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
});
