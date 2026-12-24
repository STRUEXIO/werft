import { markAppOutdated } from './appUpdate.js';

/**
 * Service Worker anmelden (Paket P10) – nur im gebauten Stand, nicht im Vite-Entwicklungsserver. Kommt eine neue
 * Version, bietet ein Hinweis das Neuladen an (offene Änderungen bleiben im Ausgangskorb erhalten).
 */
export function registerServiceWorker() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController) markAppOutdated();
  });
  // P23: Klick auf eine Push-Nachricht bei offenem Fenster – in der App navigieren statt neu zu laden
  navigator.serviceWorker.addEventListener('message', (e) => {
    const d = e.data as { type?: string; url?: string } | null;
    // Seite kam aus dem Speicher (schwaches Netz), inzwischen gibt es eine neuere Fassung
    if (d?.type === 'werft:update') markAppOutdated();
    if (d?.type === 'werft:open' && typeof d.url === 'string' && d.url.startsWith('/')) void import('../app/router.js').then(({ router }) => router.navigate({ href: d.url! }));
  });
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch((e) => console.warn('Service Worker', e));
    // Übrige Teile erst später und einzeln vorhalten (offline) – nicht beim Start, nicht im Datensparmodus
    const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;
    if (!saveData)
      setTimeout(() => {
        void navigator.serviceWorker.ready.then((reg) => reg.active?.postMessage({ type: 'werft:warm' }));
      }, 6_000);
  });
}
