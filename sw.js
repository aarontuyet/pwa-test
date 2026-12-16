/* ArtGuru service worker.
 *
 * Strategy by content type (see docs/ARTGURU_INITIAL_ASSESSMENT.md section 15):
 *   - App shell (HTML, manifest, icons): network-first, 3 s timeout, then cache. Keeps releases fresh.
 *   - /assets/* (hashed filenames): cache-first. A changed file always has a new name.
 *   - /data/*.json (curated data): stale-while-revalidate.
 *   - /images/* (local images): cache-first, capped. "Pinned" images (Settings > offline) are never evicted.
 *   - api.wellcomecollection.org JSON: network-first, small capped cache for brief offline use.
 *   - External images (IIIF) are NOT cached here. The browser HTTP cache handles them.
 * Updates: a new worker waits until the page asks it to take over (no surprise reloads during a session).
 */
const BUILD = "20261216-1432";
const PRECACHE = ["./index.html","./manifest.webmanifest","./icons/icon-192.png","./icons/icon-512.png","./assets/index-C5piCoPr.js","./assets/index-DiUkRNDN.css","./assets/inter-latin-wght-normal-B-_oQOMI.woff2","./assets/newsreader-latin-wght-italic-Bxi8ein9.woff2","./assets/newsreader-latin-wght-normal-CCVVNp6i.woff2","./data/films.json","./data/library.json","./data/quote-images.json","./data/quotes.json"];
const PREFIX = "artguru-";
const SHELL = `${PREFIX}shell-${BUILD}`;
const DATA = `${PREFIX}data-${BUILD}`;
const IMAGES = `${PREFIX}images`;
const API = `${PREFIX}api`;
const PINNED = `${PREFIX}pinned`;
const KEEP = new Set([SHELL, DATA, IMAGES, API, PINNED]);
const IMAGE_CAP = 200;
const API_CAP = 60;
const NETWORK_TIMEOUT_MS = 3000;

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const shell = await caches.open(SHELL);
      const data = await caches.open(DATA);
      // Core files only. A single failure must not block installation.
      await Promise.allSettled(
        PRECACHE.map((url) => (url.includes("/data/") ? data : shell).add(new Request(url, { cache: "reload" })))
      );
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((n) => (n.startsWith(PREFIX) && !KEEP.has(n)) || n.startsWith("pwa-studio-"))
          .map((n) => caches.delete(n))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener("message", (event) => {
  if (event.data === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET" || req.headers.has("range")) return;
  const url = new URL(req.url);
  const scope = new URL(self.registration.scope);

  if (url.hostname === "api.wellcomecollection.org") {
    event.respondWith(networkFirst(req, API, 6000, API_CAP));
    return;
  }
  if (url.origin !== scope.origin) return;

  const path = url.pathname.slice(scope.pathname.length);
  if (path.startsWith("assets/")) event.respondWith(cacheFirst(req, SHELL));
  else if (path.startsWith("data/")) event.respondWith(staleWhileRevalidate(req, DATA));
  else if (path.startsWith("images/")) event.respondWith(cacheFirst(req, IMAGES, IMAGE_CAP));
  else if (req.mode === "navigate") event.respondWith(navigate(req, scope));
  else event.respondWith(networkFirst(req, SHELL, NETWORK_TIMEOUT_MS));
});

async function trim(cacheName, max) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i]);
}

async function cacheFirst(req, cacheName, cap) {
  const hit = await caches.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) {
    const cache = await caches.open(cacheName);
    await cache.put(req, res.clone());
    if (cap) trim(cacheName, cap);
  }
  return res;
}

async function staleWhileRevalidate(req, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req);
  const refresh = fetch(req)
    .then((res) => { if (res.ok) cache.put(req, res.clone()); return res; })
    .catch(() => null);
  if (hit) { refresh.catch(() => {}); return hit; }
  return (await refresh) || Response.error();
}

async function networkFirst(req, cacheName, timeoutMs, cap) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req);
  const net = fetch(req).then((res) => {
    if (res.ok) { cache.put(req, res.clone()).then(() => cap && trim(cacheName, cap)); }
    return res;
  });
  if (!hit) return net;
  return Promise.race([
    net.catch(() => hit),
    new Promise((resolve) => setTimeout(() => resolve(hit), timeoutMs)),
  ]);
}

async function navigate(req, scope) {
  const url = new URL(req.url);
  const isHome = url.pathname === scope.pathname || url.pathname.endsWith("/index.html");
  const key = isHome ? new Request(new URL("index.html", scope).href) : req;
  const cache = await caches.open(SHELL);
  const hit = await cache.match(key);
  const net = fetch(req).then((res) => {
    if (res.ok) cache.put(key, res.clone());
    return res;
  });
  const fallback = async () => hit || (await cache.match(new Request(new URL("index.html", scope).href))) || Response.error();
  if (!hit) return net.catch(fallback);
  return Promise.race([
    net.catch(fallback),
    new Promise((resolve) => setTimeout(() => resolve(hit), NETWORK_TIMEOUT_MS)),
  ]);
}
