const CACHE="green-karaoke-131";
const FILES=["./","./index.html","./style.css","./app.js","./app.js?v=129","./lyrics-engine.js","./lyrics-engine.js?v=3","./manifest.webmanifest"];

self.addEventListener("install",event=>{
  event.waitUntil(
    caches.open(CACHE)
      .then(cache=>cache.addAll(FILES))
      .then(()=>self.skipWaiting())
  );
});

self.addEventListener("activate",event=>{
  event.waitUntil(
    caches.keys()
      .then(keys=>Promise.all(keys
        .filter(key=>key.startsWith("green-karaoke-")&&key!==CACHE)
        .map(key=>caches.delete(key))))
      .then(()=>self.clients.claim())
  );
});

self.addEventListener("fetch",event=>{
  const request=event.request;
  const url=new URL(request.url);

  // Le API esterne (Karalyr, LRCLIB, YouTube) devono essere richieste
  // direttamente dalla pagina: il SW non deve intercettare CORS/preflight.
  if(request.method!=="GET" || url.origin!==self.location.origin) return;

  event.respondWith((async()=>{
    const cached=await caches.match(request);
    if(cached) return cached;

    try{
      const response=await fetch(request);
      if(response && response.ok && response.type==="basic"){
        const cache=await caches.open(CACHE);
        cache.put(request,response.clone()).catch(()=>{});
      }
      return response;
    }catch(error){
      if(request.mode==="navigate"){
        const fallback=await caches.match("./index.html");
        if(fallback) return fallback;
      }
      throw error;
    }
  })());
});
