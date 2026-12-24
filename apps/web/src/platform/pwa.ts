import { markAppOutdated } from './appUpdate.js';

/**
 * Sign in Service Worker (package P10) – only in the built state, not in the Vite development server. If a new
 * version comes, a message offers reloading (open changes are preserved in the starting basket).
 */
export function registerServiceWorker() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController) markAppOutdated();
  });
  // P23: Click on a push message with the window open – navigate the app instead of reloading
  navigator.serviceWorker.addEventListener('message', (e) => {
    const d = e.data as { type?: string; url?: string } | null;
    // Page came from memory (weak network), now there is a newer version
    if (d?.type === 'werft:update') markAppOutdated();
    if (d?.type === 'werft:open' && typeof d.url === 'string' && d.url.startsWith('/')) void import('../app/router.js').then(({ router }) => router.navigate({ href: d.url! }));
  });
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch((e) => console.warn('Service Worker', e));
    // Other parts will be stored later and individually (offline) – not at start, not in data saving mode
    const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;
    if (!saveData)
      setTimeout(() => {
        void navigator.serviceWorker.ready.then((reg) => reg.active?.postMessage({ type: 'werft:warm' }));
      }, 6_000);
  });
}
