// Caption Picker — Service Worker
// Handles push notifications and offline caching

const CACHE = "caption-picker-v5";
const ASSETS = ["/", "/index.html", "/manifest.json"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (e) => {
  e.respondWith(
    caches.match(e.request).then((cached) => cached || fetch(e.request))
  );
});

// ── PUSH RECEIVED ──
self.addEventListener("push", (e) => {
  if (!e.data) return;
  const data = e.data.json();

  if (data.type === "new_caption") {
    e.waitUntil(
      self.registration.showNotification("📸 Caption needed!", {
        body: "A new photo is ready — pick the best caption",
        icon: "/icon-192.png",
        badge: "/badge-72.png",
        image: data.photoUrl,
        vibrate: [200, 100, 200],
        tag: "caption-picker",
        requireInteraction: true,
        data: {
          photoUrl: data.photoUrl,
          captions: data.captions,
        },
        actions: [
          { action: "open", title: "Pick caption →" },
          { action: "dismiss", title: "Later" },
        ],
      })
    );
  }
});

// ── NOTIFICATION CLICK ──
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  if (e.action === "dismiss") return;

  const notifData = e.notification.data;

  e.waitUntil(
    clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((list) => {
        for (const client of list) {
          if (client.url.includes(self.location.origin) && "focus" in client) {
            client.postMessage({ type: "show_caption", ...notifData });
            return client.focus();
          }
        }
        return clients.openWindow("/");
      })
  );
});
