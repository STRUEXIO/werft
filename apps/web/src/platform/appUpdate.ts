import { useSyncExternalStore } from 'react';

let outdated = false;
const listeners = new Set<() => void>();
export function markAppOutdated() {
  if (outdated) return;
  outdated = true;
  listeners.forEach(fn => fn());
}
/** Reload with the newest build. The marker makes the service worker (`sw.js`) skip its cached page once. */
export async function reloadApp() {
  try {
    if (navigator.serviceWorker?.controller) await (await caches.open('werft-shell-v1')).put('/__werft/fresh', new Response('1'));
  } catch {
    // Without cache storage there is no cached page to skip.
  }
  location.reload();
}
export const useAppOutdated = () => useSyncExternalStore(fn => { listeners.add(fn); return () => { listeners.delete(fn); }; }, () => outdated);

/** Only import failures get the reload fallback; application errors remain errors. */
export function isModuleLoadError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Loading (?:CSS )?chunk .+ failed|Unable to preload CSS/i.test(message);
}

/** Compare the actual loaded entry with the server manifest, independent of service-worker updates. */
export async function checkAppBuild(entry: string | readonly string[], fetcher: typeof fetch = fetch): Promise<boolean> {
  try {
    const response = await fetcher('/asset-list.json', { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
    if (!response.ok) return false;
    const assets: unknown = await response.json();
    if (!Array.isArray(assets) || !assets.length || !assets.every(x => typeof x === 'string' && x.startsWith('/assets/'))) return false;
    const loaded = typeof entry === 'string' ? [entry] : entry;
    return loaded.some(file => !assets.includes(file));
  } catch {
    // Offline and failed deployments are not evidence of a newer build.
    return false;
  }
}

export function startAppUpdateMonitor() {
  const elements = document.querySelectorAll<HTMLScriptElement | HTMLLinkElement>('script[type="module"][src],link[rel="stylesheet"][href]');
  const loaded = [...elements].map(element => new URL(element instanceof HTMLScriptElement ? element.src : element.href, location.href))
    .filter(url => url.origin === location.origin && url.pathname.startsWith('/assets/')).map(url => url.pathname);
  if (!loaded.length) return () => {};
  let running = false;
  let stopped = false;
  const check = async () => {
    if (running || stopped || document.visibilityState === 'hidden') return;
    running = true;
    try { if (await checkAppBuild(loaded) && !stopped) markAppOutdated(); }
    finally { running = false; }
  };
  const onCheck = () => { void check(); };
  window.addEventListener('focus', onCheck);
  window.addEventListener('online', onCheck);
  window.addEventListener('vite:preloadError', onCheck);
  document.addEventListener('visibilitychange', onCheck);
  const timer = setInterval(onCheck, 60_000);
  onCheck();
  return () => {
    stopped = true;
    clearInterval(timer);
    window.removeEventListener('focus', onCheck);
    window.removeEventListener('online', onCheck);
    window.removeEventListener('vite:preloadError', onCheck);
    document.removeEventListener('visibilitychange', onCheck);
  };
}
