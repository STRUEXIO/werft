import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkAppBuild, isModuleLoadError, startAppUpdateMonitor } from './appUpdate.js';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
describe('build detection', () => {
  it('compares the loaded entry and bypasses stale HTTP caches', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify(['/assets/current.js'])));
    expect(await checkAppBuild('/assets/old.js', fetcher)).toBe(true);
    expect(fetcher).toHaveBeenCalledWith('/asset-list.json', expect.objectContaining({ cache: 'no-store' }));
    fetcher.mockResolvedValue(new Response(JSON.stringify(['/assets/current.js'])));
    expect(await checkAppBuild('/assets/current.js', fetcher)).toBe(false);
  });
  it.each([[], {}, ['https://other.test/script.js'], ['not-an-asset'], null])('does not treat an invalid manifest as an update: %j', async value => {
    expect(await checkAppBuild('/assets/old.js', vi.fn().mockResolvedValue(new Response(JSON.stringify(value))))).toBe(false);
  });
  it('does not mistake offline, an HTTP failure or HTML fallback for a new build', async () => {
    for (const fetcher of [vi.fn().mockRejectedValue(new TypeError('offline')), vi.fn().mockResolvedValue(new Response('', { status: 503 })), vi.fn().mockResolvedValue(new Response('<html>'))]) {
      expect(await checkAppBuild('/assets/old.js', fetcher)).toBe(false);
    }
  });
  it('detects a CSS-only build change even when the JavaScript entry stays identical', async () => {
    expect(await checkAppBuild(['/assets/current.js', '/assets/old.css'], vi.fn().mockResolvedValue(new Response('["/assets/current.js","/assets/new.css"]')))).toBe(true);
  });
  it('checks on return, reconnection, import failure and a timer without a service worker; cleans up', async () => {
    vi.useFakeTimers();
    const win = new EventTarget();
    class Script { src = 'https://werft.test/assets/current.js'; }
    vi.stubGlobal('HTMLScriptElement', Script);
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible', querySelectorAll: () => [new Script()] });
    const fetcher = vi.fn().mockImplementation(async () => new Response('["/assets/current.js"]'));
    vi.stubGlobal('window', win); vi.stubGlobal('document', doc); vi.stubGlobal('location', { href: 'https://werft.test/', origin: 'https://werft.test' }); vi.stubGlobal('fetch', fetcher);
    const stop = startAppUpdateMonitor();
    await vi.advanceTimersByTimeAsync(0);
    for (const event of ['focus', 'online', 'vite:preloadError']) { win.dispatchEvent(new Event(event)); await vi.advanceTimersByTimeAsync(0); }
    doc.dispatchEvent(new Event('visibilitychange')); await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetcher).toHaveBeenCalledTimes(6);
    doc.visibilityState = 'hidden'; await vi.advanceTimersByTimeAsync(60_000);
    expect(fetcher).toHaveBeenCalledTimes(6);
    stop(); doc.visibilityState = 'visible'; win.dispatchEvent(new Event('focus')); await vi.advanceTimersByTimeAsync(60_000);
    expect(fetcher).toHaveBeenCalledTimes(6);
  });
});

describe('module load failures', () => {
  it.each(['Failed to fetch dynamically imported module: https://werft.test/assets/SwitcherBody-old.js', 'Importing a module script failed.', 'error loading dynamically imported module', 'Unable to preload CSS for /assets/detail.css', 'Loading chunk 2 failed.'])('recognizes browser import failures: %s', message => {
    expect(isModuleLoadError(new TypeError(message))).toBe(true);
  });
  it('does not disguise unrelated errors as an outdated build', () => {
    expect(isModuleLoadError(new Error('Cannot read properties of undefined'))).toBe(false);
    expect(isModuleLoadError(new TypeError('Failed to fetch'))).toBe(false);
    expect(isModuleLoadError(null)).toBe(false);
  });
});
