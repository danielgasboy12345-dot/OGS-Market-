/* ============================================================================
 * OGS Market — Secure Service Worker (Phase 27)
 * ============================================================================
 * Strict caching policy:
 * - NEVER caches /api/*, authentication, payments, checkout, private customer
 *   records, admin routes, non-GET requests, or requests with Authorization.
 * - Navigation requests use Network-First with /offline.html fallback so users
 *   never run stale application code during live transactions.
 * - Public static assets use Stale-While-Revalidate / Cache-First.
 * - Updates wait for explicit SKIP_WAITING confirmation from the UI.
 */

const CACHE_VERSION = "ogs-pwa-v1";
const SHELL_CACHE = `${CACHE_VERSION}-shell`;
const STATIC_CACHE = `${CACHE_VERSION}-static`;
const MAX_STATIC_ENTRIES = 60;

const PRECACHE_URLS = [
  "/offline.html",
  "/manifest.webmanifest",
  "/icon.svg",
  "/pwa-192x192.png",
  "/pwa-512x512.png",
  "/pwa-maskable-512x512.png",
  "/apple-touch-icon.png",
];

const PRIVATE_PATH_PREFIXES = [
  "/api/",
  "/admin",
  "/account",
  "/dashboard",
  "/checkout",
  "/cart",
  "/auth",
  "/signin",
  "/reset-password",
  "/unsubscribe",
];

const SENSITIVE_HOST_PATTERNS = [
  "identitytoolkit.googleapis.com",
  "securetoken.googleapis.com",
  "firestore.googleapis.com",
  "firebasestorage.googleapis.com",
  "flutterwave.com",
  "ravepay.co",
];

function isSensitiveRequest(request, url) {
  if (request.method !== "GET") return true;
  if (request.headers.has("authorization")) return true;
  const host = url.hostname.toLowerCase();
  if (SENSITIVE_HOST_PATTERNS.some((p) => host.includes(p))) return true;
  if (url.origin === self.location.origin) {
    const p = url.pathname.toLowerCase();
    if (PRIVATE_PATH_PREFIXES.some((prefix) => p.startsWith(prefix))) {
      return true;
    }
  }
  return false;
}

function isCacheableStaticAsset(url) {
  if (url.origin === self.location.origin) {
    if (PRECACHE_URLS.includes(url.pathname)) return true;
    if (/\.(js|mjs|css|woff2?|png|jpe?g|webp|avif|svg|ico)$/i.test(url.pathname)) {
      return !url.pathname.startsWith("/api/");
    }
  }
  if (
    url.hostname === "fonts.googleapis.com" ||
    url.hostname === "fonts.gstatic.com"
  ) {
    return true;
  }
  return false;
}

async function trimCache(cacheName, maxEntries) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  if (keys.length > maxEntries) {
    const toDelete = keys.slice(0, keys.length - maxEntries);
    await Promise.all(toDelete.map((k) => cache.delete(k)));
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(PRECACHE_URLS)),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((name) => !name.startsWith(CACHE_VERSION))
          .map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
  if (event.data && event.data.type === "CLEAR_RUNTIME_CACHES") {
    event.waitUntil(
      caches.keys().then((names) =>
        Promise.all(
          names
            .filter((n) => n.includes("-static"))
            .map((n) => caches.delete(n)),
        ),
      ),
    );
  }
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  // Only handle http(s)
  if (url.protocol !== "http:" && url.protocol !== "https:") return;

  // Hard security bypass for API, auth, payments, admin, private pages, non-GET
  if (isSensitiveRequest(request, url)) {
    if (request.mode === "navigate") {
      event.respondWith(
        fetch(request).catch(async () => {
          const offline = await caches.match("/offline.html");
          return offline || new Response("Offline — internet connection required.", { status: 503 });
        }),
      );
    }
    return;
  }

  // Navigation requests: Network-First so stale code never breaks live transactions
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          return response;
        })
        .catch(async () => {
          const offline = await caches.match("/offline.html");
          return offline || new Response("Offline", { status: 503 });
        }),
    );
    return;
  }

  // Public static assets & Google Fonts: Cache-First for fonts, Stale-While-Revalidate for app assets
  if (isCacheableStaticAsset(url)) {
    const isFont = url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com";
    if (isFont) {
      event.respondWith(
        caches.open(STATIC_CACHE).then(async (cache) => {
          const cached = await cache.match(request);
          if (cached) return cached;
          const net = await fetch(request);
          if (net && (net.ok || net.type === "opaque")) {
            cache.put(request, net.clone());
            void trimCache(STATIC_CACHE, MAX_STATIC_ENTRIES);
          }
          return net;
        }),
      );
      return;
    }

    event.respondWith(
      caches.open(STATIC_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        const fetchPromise = fetch(request)
          .then((net) => {
            if (net && net.ok && !net.headers.get("cache-control")?.includes("no-store")) {
              cache.put(request, net.clone());
              void trimCache(STATIC_CACHE, MAX_STATIC_ENTRIES);
            }
            return net;
          })
          .catch(() => cached);
        return cached || fetchPromise;
      }),
    );
  }
});

// Secure Push Notification Handler (requires live VAPID provider on server to trigger)
self.addEventListener("push", (event) => {
  let payload = {
    title: "OGS Market",
    body: "You have a new update on your account.",
    url: "/",
    tag: "ogs-general",
  };
  try {
    if (event.data) {
      const parsed = event.data.json();
      if (parsed && typeof parsed === "object") {
        payload = {
          title: String(parsed.title || payload.title).slice(0, 80),
          body: String(parsed.body || payload.body).slice(0, 220),
          url: typeof parsed.url === "string" && parsed.url.startsWith("/") ? parsed.url : "/",
          tag: String(parsed.tag || payload.tag).slice(0, 48),
        };
      }
    }
  } catch {
    // Fallback to safe generic payload
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: "/pwa-192x192.png",
      badge: "/pwa-192x192.png",
      tag: payload.tag,
      data: { url: payload.url },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const rawUrl = event.notification?.data?.url;
  const safePath = typeof rawUrl === "string" && rawUrl.startsWith("/") && !rawUrl.startsWith("//") ? rawUrl : "/";
  const targetUrl = new URL(safePath, self.location.origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clientsArr) => {
      for (const client of clientsArr) {
        if (client.url.startsWith(self.location.origin) && "focus" in client) {
          if ("navigate" in client) {
            void client.navigate(targetUrl);
          }
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    }),
  );
});
