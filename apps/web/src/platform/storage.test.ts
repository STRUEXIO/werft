import { describe, expect, it, vi } from 'vitest';

/** 0.315.1: Safari with blocked website data (iPad) – Settings apply at least as long as the page is open */
describe('Storage without browser storage', () => {
  it('keeps the last reading in the memory of the page, but reports that it is not permanent', async () => {
    const data = new Map<string, string>();
    let blocked = true;
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (blocked) throw new Error('SecurityError');
        data.set(k, v);
      },
      removeItem: (k: string) => data.delete(k),
    });
    const { storage } = await import('./storage.js');
    expect(storage.ok).toBe(false);
    expect(storage.set('werft.view.p1', 'board')).toBe(false);
    expect(storage.get('werft.view.p1')).toBe('board');
    storage.remove('werft.view.p1');
    expect(storage.get('werft.view.p1')).toBeUndefined();
    expect(storage.set('werft.view.p1', 'tabelle')).toBe(false);
    // As soon as the browser saves again, the stored
    blocked = false;
    expect(storage.set('werft.view.p1', 'liste')).toBe(true);
    expect(storage.get('werft.view.p1')).toBe('liste');
    expect(data.get('werft.view.p1')).toBe('"liste"');
    vi.unstubAllGlobals();
  });
});
