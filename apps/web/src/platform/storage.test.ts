import { describe, expect, it, vi } from 'vitest';

/** 0.315.1: Safari mit gesperrten Website-Daten (iPad) – Einstellungen gelten wenigstens, solange die Seite offen ist */
describe('storage ohne Browserspeicher', () => {
  it('hält den letzten Stand im Speicher der Seite, meldet aber, dass er nicht dauerhaft ist', async () => {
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
    // sobald der Browser wieder speichert, gilt das Gespeicherte
    blocked = false;
    expect(storage.set('werft.view.p1', 'liste')).toBe(true);
    expect(storage.get('werft.view.p1')).toBe('liste');
    expect(data.get('werft.view.p1')).toBe('"liste"');
    vi.unstubAllGlobals();
  });
});
