const CACHE_NAME = "green-karaoke-132";
const APP_SHELL = [
  "./",
  "./index.html",
  "./style.css",
  "./app.js?v=130",
  "./lyrics-engine.js?v=4",
  "./manifest.webmanifest"
];

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(APP_SHELL);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter(key => key.startsWith("green-karaoke-") && key !== CACHE_NAME)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;

  let url;
  try { url = new URL(request.url); }
  catch (_) { return; }

  // Gestione esclusiva delle risorse same-origin. Tutte le API, CDN,
  // YouTube e richieste cross-origin restano completamente fuori dal SW.
  if (url.origin !== self.location.origin) return;

  // Le richieste Range devono raggiungere il server senza risposte cache parziali.
  if (request.headers.has("range")) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const isNavigation = request.mode === "navigate";

    try {
      // Network-first: evita di servire HTML/CSS/JS obsoleti quando online.
      const response = await fetch(request);
      if (response && response.ok && response.type === "basic") {
        try { await cache.put(request, response.clone()); }
        catch (cacheError) { /* una cache non disponibile non deve bloccare la pagina */ }
      }
      return response;
    } catch (networkError) {
      const cached = await cache.match(request);
      if (cached) return cached;

      if (isNavigation) {
        const shell = await cache.match("./index.html");
        if (shell) return shell;
      }

      // Mai rigettare respondWith: restituisci uno stato HTTP esplicito.
      return new Response("Risorsa non disponibile: connessione assente e nessuna copia in cache.", {
        status: 503,
        statusText: "Service Unavailable",
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }
      });
    }
  })());
});
