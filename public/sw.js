const CACHE_NAME = "little-moments-v5";
const SHELL_URLS = ["/", "/styles.css", "/app.js", "/timeline-dates.js", "/manifest.webmanifest"];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(SHELL_URLS)));
  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  const pathname = new URL(event.request.url).pathname;
  // Media and thumbnails must always pass through the authenticated Worker.
  // Never cache authorization-sensitive responses in CacheStorage.
  if (pathname.startsWith("/api/thumbnail/")) {
    event.respondWith(fetch(event.request));
    return;
  }
  if (pathname.startsWith("/api/media/")) {
    event.respondWith(fetch(event.request));
    return;
  }
  if (pathname.startsWith("/api/")) return;
  if (["/app.js", "/styles.css", "/timeline-dates.js", "/index.html", "/manifest.webmanifest"].includes(pathname) || pathname === "/") {
    event.respondWith(
      fetch(event.request).then(response => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy));
        }
        return response;
      }).catch(() => caches.match(event.request))
    );
    return;
  }
  event.respondWith(
    caches.match(event.request).then(cached =>
      cached || fetch(event.request).then(response => {
        if (response.ok && response.type === "basic") {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy));
        }
        return response;
      })
    )
  );
});
