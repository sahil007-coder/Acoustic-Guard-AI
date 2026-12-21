// Minimal PWA Service Worker (enables installation without interfering with live audio APIs)
self.addEventListener("install", (event) => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  // Always bypass cache for real-time audio inference & logs
  if (event.request.url.includes("/api/")) {
    return;
  }
  event.respondWith(fetch(event.request));
});
