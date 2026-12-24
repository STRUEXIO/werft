/*
 * Werft Service Worker (Paket P10): installierbar und ohne Netz neu ladbar.
 *
 * - Seite (Navigation): zuerst Netz, sonst die zuletzt gespeicherte index.html – so kommt jede neue Version sofort an.
 * - /assets/*: tragen einen Inhalts-Hash, also zuerst Cache (unveränderlich).
 * - /api/*: NIE im Service Worker – Daten kommen aus dem gespeicherten Query-Stand der angemeldeten Person
 *   (platform/persist.ts), Änderungen aus dem Ausgangskorb. So landen keine Antworten fremder Konten im Cache.
 */
const SHELL = 'werft-shell-v1';
/** Seite aus dem Netz nur so lange abwarten – danach die gespeicherte Fassung zeigen (schwaches Netz, Handy) */
const NAV_TIMEOUT = 2500;
// Liste aller Assets eines Builds: /asset-list.json (siehe vite.config.ts)
const STATIC = ['/', '/theme-boot.js', '/manifest.webmanifest', '/favicon.svg', '/icon-192.png', '/icon-512.png'];

/** Asset-Adressen aus einer index.html (Skripte, Styles, modulepreload) */
function assetsOf(html) {
  return [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
}

/** Alle Assets dieses Builds (asset-list.json, Audit F13) – auch die getrennt geladenen Teile */
async function buildAssets() {
  try {
    const res = await fetch('/asset-list.json', { cache: 'no-store' });
    return res.ok ? await res.json() : [];
  } catch {
    return [];
  }
}

/** Große, selten gebrauchte Teile (PDF-Vorschau) erst bei Bedarf laden – dann bleiben sie im Cache */
const onDemand = (p) => /\/assets\/pdf[.-]/.test(p);

/**
 * Neue Seite merken. Beim Installieren und Öffnen nur die Teile der Startseite holen – nicht alle ~500 Teile des
 * Builds auf einmal (das hat am Handy das erste Laden ausgebremst). Den Rest holt `warm()` später einzeln.
 * Meldet geöffneten Fenstern eine neue Version, wenn sich die Seite geändert hat.
 */
async function refreshShell(given, servedOld) {
  const cache = await caches.open(SHELL);
  const res = given || (await fetch('/', { cache: 'no-store' }));
  if (!res.ok) return;
  const html = await res.clone().text();
  const before = await cache.match('/');
  const changed = !!before && (await before.text()) !== html;
  await cache.put('/', res);
  await Promise.all(assetsOf(html).map(async (u) => (await cache.match(u)) || cache.add(u).catch(() => {})));
  if (changed && servedOld && servedOld()) for (const client of await self.clients.matchAll({ type: 'window' })) client.postMessage({ type: 'werft:update' });
}

let warming = false;
/** Übrige Teile des Builds im Hintergrund, eins nach dem anderen (offline verfügbar, ohne das Netz zu verstopfen) */
async function warm() {
  if (warming) return;
  warming = true;
  try {
    const cache = await caches.open(SHELL);
    const html = await (await cache.match('/'))?.text();
    const keep = [...new Set([...(html ? assetsOf(html) : []), ...(await buildAssets())])];
    if (keep.length <= 1) return;
    for (const u of keep) {
      if (onDemand(u) || (await cache.match(u))) continue;
      await cache.add(u).catch(() => {});
    }
    // Alte Assets entfernen, die dieser Build nicht mehr kennt
    for (const req of await cache.keys()) {
      const p = new URL(req.url).pathname;
      if (p.startsWith('/assets/') && !keep.includes(p)) await cache.delete(req);
    }
  } finally {
    warming = false;
  }
}

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'werft:warm') event.waitUntil(warm());
});

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      await Promise.all(STATIC.slice(1).map((u) => cache.add(u).catch(() => {})));
      await refreshShell().catch(() => {});
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key !== SHELL) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  if (req.mode === 'navigate') {
    // Zuerst Netz – antwortet es nicht rasch, die gespeicherte Seite zeigen und im Hintergrund aktualisieren
    // (neue Version meldet `werft:update`). Ohne gespeicherte Seite wird auf das Netz gewartet.
    const network = fetch(req);
    let usedCache = false;
    event.waitUntil(
      network
        .then((res) => (res.ok ? refreshShell(res.clone(), () => usedCache) : undefined))
        .catch(() => {}),
    );
    event.respondWith(
      (async () => {
        const cached = await (await caches.open(SHELL)).match('/');
        if (!cached) {
          try {
            return await network;
          } catch {
            return new Response('Offline', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } });
          }
        }
        const timeout = new Promise((resolve) => setTimeout(() => resolve(null), NAV_TIMEOUT));
        try {
          const res = await Promise.race([network, timeout]);
          if (res && res.ok) return res;
        } catch {
          // Netz weg – gespeicherte Seite
        }
        usedCache = true;
        return cached;
      })(),
    );
    return;
  }

  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/project-photos/v1/')) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(SHELL);
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) await cache.put(req, res.clone());
        return res;
      })(),
    );
    return;
  }

  if (STATIC.includes(url.pathname)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(SHELL);
        const hit = await cache.match(req);
        const fresh = fetch(req)
          .then((res) => (res.ok ? cache.put(req, res.clone()).then(() => res) : res))
          .catch(() => hit);
        return hit || fresh;
      })(),
    );
  }
});

/*
 * Push (Paket P23): Der Server schickt nur Art, Titel, Projekt und Ziel – kein Kommentartext. Ein Hinweis je
 * Benachrichtigung (`tag`), Klick öffnet das Ziel im vorhandenen Fenster oder in einem neuen.
 */
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: 'Werft', body: event.data ? event.data.text() : '' };
  }
  event.waitUntil(
    self.registration.showNotification(data.title || 'Werft', {
      body: data.body || '',
      tag: data.tag,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      data: { url: data.url || '/' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const path = (event.notification.data && event.notification.data.url) || '/';
  const target = new URL(path, self.location.origin);
  if (target.origin !== self.location.origin) return;
  event.waitUntil(
    (async () => {
      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const win = wins.find((w) => new URL(w.url).origin === self.location.origin);
      if (win) {
        await win.focus();
        // Die App navigiert selbst (kein Neuladen, Ausgangskorb bleibt)
        win.postMessage({ type: 'werft:open', url: target.pathname + target.search });
        return;
      }
      await self.clients.openWindow(target.href);
    })(),
  );
});
