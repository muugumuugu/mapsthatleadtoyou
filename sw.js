const CACHE_NAME = "map-picker-shell-v3";
const TILE_CACHE = "map-tiles-v1";
const SHELL_FILES = [
  "./landing.html",
  "./index.html",
  "./navigator.html",
  "./manifest.json",
  "./app-icon.svg",
  "./offline-storage.js",
  "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js",
  "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css",
  "https://unpkg.com/turf@6/turf.min.js",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_FILES))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  const isTileRequest = url.pathname.match(/\/\d+\/\d+\/\d+/);
  const isShellFile = SHELL_FILES.some((f) => req.url.includes(f.replace("./", "")));

  // App shell: network-first (get updates), fall back to cache
  if (isShellFile || url.pathname.endsWith(".html") || url.pathname.endsWith(".js")) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (!res.ok) throw new Error("Network response was not ok");
          const resClone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, resClone)).catch(() => {});
          return res;
        })
        .catch(() => caches.match(req) || new Response("Offline", { status: 503 }))
    );
    return;
  }

  // Tile requests: cache-first (tiles don't change)
  if (isTileRequest) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req)
          .then((res) => {
            if (res.ok) {
              const resClone = res.clone();
              caches.open(TILE_CACHE).then((cache) => cache.put(req, resClone)).catch(() => {});
            }
            return res;
          })
          .catch(() => new Response("Tile not available offline", { status: 503 }));
      })
    );
    return;
  }

  // Everything else: try network, fall back to cache
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const resClone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, resClone)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
