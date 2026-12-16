const CACHE = "cr2tojpg-shell-v2";
const PAGES = [
  "/",
  "/how-to-use",
  "/faq",
  "/about",
  "/privacy",
  "/terms",
  "/cr2-to-jpg-mac",
  "/cr2-to-jpg-windows",
  "/batch-cr2-to-jpg",
  "/cr2-to-png",
  "/favicon.svg",
  "/manifest.webmanifest",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(PAGES))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/assets/") || url.pathname.endsWith(".wasm")) {
    event.respondWith(cacheFirst(event.request));
    return;
  }
  if (event.request.mode === "navigate" || PAGES.includes(url.pathname)) {
    event.respondWith(networkFirst(event.request));
  }
});

async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) {
    const cache = await caches.open(CACHE);
    cache.put(request, response.clone());
  }
  return response;
}

async function networkFirst(request) {
  try {
    const response = await fetch(request);
    if (response.ok) {
      const cache = await caches.open(CACHE);
      cache.put(request, response.clone());
    }
    return response;
  } catch (error) {
    // Offline: fall back to the home page in the same language (/fr, /de, ...).
    const lang = /^\/([a-z]{2})(\/|$)/.exec(new URL(request.url).pathname)?.[1];
    const cached = (await caches.match(request)) || (lang && (await caches.match(`/${lang}`))) || (await caches.match("/"));
    if (cached) return cached;
    throw error;
  }
}
