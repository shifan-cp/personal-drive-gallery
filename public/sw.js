const CACHE_NAME = "little-moments-v43";
const SHELL_URLS = ["/", "/styles.css", "/app.js", "/shared/timeline-dates.js", "/shared/upload-validation.js", "/ui/upload-panel.js", "/manifest.webmanifest",
  "/ui/experience.js", "/install.js", "/ui/thumbnails.js", "/ui/offline.js", "/favicon.ico", "/apple-touch-icon.png", "/icon-32.png", "/icon-96.png", "/icon-192.png", "/icon-512.png", "/icon-maskable.png"];

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(SHELL_URLS);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith("little-moments-") && name !== CACHE_NAME)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  const { origin, pathname, search } = new URL(event.request.url);
  if (origin !== self.location.origin) return;
  // Never cache authorization-sensitive responses. Preserve authenticated byte ranges.
  if (pathname.startsWith("/api/thumbnail/") || pathname.startsWith("/api/media/")) {
    event.respondWith(fetch(event.request));
    return;
  }
  // Only static application files are eligible. OAuth callbacks and login
  // redirects may carry account details in the URL even after a successful GET.
  const shell = SHELL_URLS.includes(pathname) || pathname === "/index.html" || pathname === "/play-movie.js";
  if (!shell) return;
  if (search && !(/^\?v=[\w.-]+$/.test(search) && /\.(js|css)$/.test(pathname))) return;
  const key = pathname === "/index.html" ? "/" : pathname;
  const network = fetch(event.request);
  event.waitUntil(network.then(async result => {
    if (result.status !== 200 || result.redirected || result.headers.get("cache-control")?.includes("no-store")) return;
    const copy = result.clone();
    await (await caches.open(CACHE_NAME)).put(key, copy);
  }).catch(() => {}));
  event.respondWith(network.catch(async error => {
    const cached = await (await caches.open(CACHE_NAME)).match(key);
    if (cached) return cached;
    throw error;
  }));
});
