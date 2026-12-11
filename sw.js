importScripts("./notification-history.js");
const CACHE = "svitlo-pwa-static-v19";
const DATA_CACHE = "svitlo-pwa-data-v2";
const FILES = [
  "./index.html", "./styles.css", "./app.js", "./schedule.js", "./address.js", "./web-push.js",
  "./api-config.js", "./location-icons.js", "./notification-history.js",
  "./manifest.webmanifest", "./icons/icon-180.png", "./icons/icon-192.png", "./icons/icon-512.png",
].map(path => new URL(path, self.registration.scope).href);
const SHELL = FILES[0];
const DATA_PREFIXES = ["./data/", "./assets/icons/"].map(path => new URL(path, self.registration.scope).pathname);

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(cache =>
    cache.addAll(FILES.map(url => new Request(url, { cache: "reload" })))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => (key.startsWith("svitlo-pwa-static-") && key !== CACHE) ||
      (key.startsWith("svitlo-pwa-data-") && key !== DATA_CACHE))
    .map(key => caches.delete(key)))).then(() => self.clients.claim()));
});

async function networkFirst(request, key) {
  const cache = await caches.open(CACHE);
  let response;
  try {
    response = await fetch(request, { cache: "no-cache" });
    if (response.ok) {
      try { await cache.put(key, response.clone()); } catch { /* Storage can be full. */ }
      return response;
    }
  } catch { /* Offline, fall back to the last successful response. */ }
  return (await cache.match(key)) || response || Response.error();
}

self.addEventListener("fetch", event => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin === self.location.origin &&
      (url.pathname === "/api/addresses" || DATA_PREFIXES.some(path => url.pathname.startsWith(path)))) {
    event.respondWith((async () => {
      const cache = await caches.open(DATA_CACHE);
      const cached = await cache.match(request);
      const stamp = cached?.headers.get("X-Svitlo-Cached-At");
      const addressData = url.pathname === "/api/addresses" ||
        url.pathname.startsWith(new URL("./data/addresses/", self.registration.scope).pathname);
      if (cached && (!addressData || Date.now() - Number(stamp) < 86400000)) return cached;
      try {
        const response = await fetch(request);
        if (!response.ok) return cached ?? response;
        const copy = response.clone();
        const headers = new Headers(copy.headers);
        headers.set("X-Svitlo-Cached-At", String(Date.now()));
        try { await cache.put(request, new Response(copy.body, { headers })); } catch { /* storage can be full */ }
        return response;
      } catch (error) {
        if (cached) return cached;
        throw error;
      }
    })());
  } else if (request.mode === "navigate" &&
      url.origin === self.location.origin &&
      (url.pathname === new URL(self.registration.scope).pathname || url.pathname === new URL(SHELL).pathname)) {
    event.respondWith(networkFirst(request, SHELL));
  } else if (FILES.includes(request.url)) {
    event.respondWith(networkFirst(request, request));
  }
});

self.addEventListener("push", event => {
  let data;
  try { data = event.data?.json(); } catch { data = null; }
  const title = data?.title || "Світло Львів";
  const body = data?.body || "Відкрийте «Світло», щоб переглянути графік.";
  event.waitUntil((async () => {
    const entry = await self.svitloNotificationHistory.record({ title, body, tag: data?.tag }).catch(() => null);
    await self.registration.showNotification(title, {
      body, icon: "./icons/icon-192.png", tag: data?.tag, data: entry,
    });
    if (entry) {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of windows) client.postMessage({ type: "notification-history-changed" });
    }
  })());
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil((async () => {
    const scope = self.registration.scope;
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const existing = windows.find(client => client.url.startsWith(scope));
    const entry = event.notification.data;
    if (entry?.locationId && entry?.entryId) {
      const url = new URL(scope);
      url.searchParams.set("notification-location", entry.locationId);
      url.searchParams.set("notification-entry", entry.entryId);
      const client = existing ? await existing.navigate(url.href).catch(() => null) : null;
      if (client) await client.focus();
      else await self.clients.openWindow(url.href);
      return;
    }
    if (existing) await existing.focus();
    else await self.clients.openWindow(scope);
  })());
});
