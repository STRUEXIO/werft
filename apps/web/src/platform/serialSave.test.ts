import { describe, expect, it, vi } from 'vitest';
import { classifyStatus, SerialSaver, type SaveFailure, type SerialState } from './serialSave.js';

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

describe('SerialSaver', () => {
  it('speichert nie zwei Stände gleichzeitig und speichert Neueres mit der bestätigten Revision nach', async () => {
    const calls: { value: string; revision: number }[] = [];
    const pending: ReturnType<typeof deferred<number>>[] = [];
    const states: SerialState[] = [];
    const s = new SerialSaver<string>({
      send: (value, revision) => {
        calls.push({ value, revision });
        const d = deferred<number>();
        pending.push(d);
        return d.promise;
      },
      classify: () => 'error',
      onState: (st) => states.push(st),
      delayMs: 0,
    });
    s.reset('a', 1);
    s.change('ab');
    const f = s.flush();
    s.change('abc'); // während des ersten Speicherns
    expect(calls).toEqual([{ value: 'ab', revision: 1 }]);
    pending[0]!.resolve(2);
    await new Promise((r) => setTimeout(r, 0));
    expect(calls[1]).toEqual({ value: 'abc', revision: 2 });
    expect(states.some((x) => x.kind === 'saved')).toBe(false); // noch nicht alles gespeichert
    pending[1]!.resolve(3);
    await f;
    expect(s.dirty).toBe(false);
    expect(s.revision).toBe(3);
    expect(states.at(-1)).toEqual({ kind: 'saved' });
  });

  it('blockiert bei Konflikt und verliert die Eingabe nicht', async () => {
    let fail = true;
    const s = new SerialSaver<string>({
      send: async (_v, r) => {
        if (fail) throw new Error('409');
        return r + 1;
      },
      classify: () => 'conflict',
      onState: () => {},
      delayMs: 0,
    });
    s.reset('x', 5);
    s.change('mein Text');
    await s.flush();
    expect(s.dirty).toBe(true);
    fail = false;
    await s.unblock(7);
    expect(s.dirty).toBe(false);
    expect(s.revision).toBe(8);
  });

  it('offline: versucht selbst erneut und speichert, sobald das Netz wieder da ist', async () => {
    vi.useFakeTimers();
    try {
      let down = true;
      const sent: string[] = [];
      const s = new SerialSaver<string>({
        send: async (v, r) => {
          sent.push(v);
          if (down) throw new Error('offline');
          return r + 1;
        },
        classify: () => 'offline',
        onState: () => {},
        delayMs: 0,
      });
      s.reset('', 1);
      s.change('Text');
      await vi.advanceTimersByTimeAsync(1);
      expect(s.dirty).toBe(true);
      down = false;
      await vi.advanceTimersByTimeAsync(2000);
      expect(s.dirty).toBe(false);
      expect(s.revision).toBe(2);
      expect(sent).toEqual(['Text', 'Text']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('hold: wiederhergestellter Entwurf wird erst nach einer Entscheidung gespeichert', async () => {
    const sent: string[] = [];
    const s = new SerialSaver<string>({ send: async (v, r) => (sent.push(v), r + 1), classify: () => 'error', onState: () => {}, delayMs: 0 });
    s.reset('Server', 3);
    s.hold('Entwurf');
    await s.flush();
    expect(sent).toEqual([]);
    expect(s.dirty).toBe(true);
    await s.unblock(5);
    expect(sent).toEqual(['Entwurf']);
    expect(s.revision).toBe(6);
  });

  describe('Nachprüfung 0.167.1 R02: „Erneut versuchen“ sendet wirklich erneut', () => {
    const make = (fail: () => unknown) => {
      const sent: string[] = [];
      const states: string[] = [];
      let n = 0;
      const s = new SerialSaver<string>({
        send: async (v, r) => {
          sent.push(v);
          n++;
          const e = fail();
          if (e) throw e;
          return r + 1;
        },
        classify: (e) => (e as { kind: SaveFailure }).kind,
        onState: (x) => states.push(x.kind === 'failed' ? `failed:${x.reason}` : x.kind),
        delayMs: 0,
      });
      s.reset('', 1);
      return { s, sent, states, count: () => n };
    };

    it('vorübergehender Fehler, dann Wiederholen: 1 → 2 Versuche, aktueller Text auf dem Server', async () => {
      let down = true;
      const { s, sent, states } = make(() => (down ? { kind: 'error' } : null));
      s.change('Erste Fassung');
      await s.flush();
      expect(sent).toEqual(['Erste Fassung']);
      expect(states.at(-1)).toBe('failed:error');
      down = false;
      await s.retry();
      expect(sent).toEqual(['Erste Fassung', 'Erste Fassung']);
      expect(s.dirty).toBe(false);
      expect(states.at(-1)).toBe('saved');
    });

    it('nach dem Fehler weitertippen: Wiederholen speichert die NEUESTE Eingabe', async () => {
      let down = true;
      const { s, sent } = make(() => (down ? { kind: 'error' } : null));
      s.change('alt');
      await s.flush();
      s.change('neu');
      await s.flush(); // gesperrt: kein stilles Weitersenden nach einem Fehler
      expect(sent).toEqual(['alt']);
      down = false;
      await s.retry();
      expect(sent).toEqual(['alt', 'neu']);
      expect(s.dirty).toBe(false);
    });

    it('Doppelklick: ein laufender Versuch wird nicht verdoppelt; erneuter Fehler hält den Entwurf', async () => {
      let release!: () => void;
      let mode: 'error' | 'wait' = 'error';
      const sent: string[] = [];
      const s = new SerialSaver<string>({
        send: async (v, r) => {
          sent.push(v);
          if (mode === 'error') throw { kind: 'error' };
          await new Promise<void>((res) => (release = res));
          throw { kind: 'error' };
        },
        classify: (e) => (e as { kind: SaveFailure }).kind,
        onState: () => {},
        delayMs: 0,
      });
      s.reset('', 1);
      s.change('Text');
      await s.flush();
      mode = 'wait';
      const a = s.retry();
      const b = s.retry();
      expect(a).toBe(b);
      release();
      await a;
      expect(sent).toEqual(['Text', 'Text']);
      expect(s.dirty).toBe(true);
      expect(s.blockedBy).toBe('error');
    });

    it('Konflikt, Rechteentzug, Löschen und abgelehnte Eingabe werden nicht still wiederholt', async () => {
      for (const kind of ['conflict', 'forbidden', 'gone', 'invalid'] as const) {
        const { s, count } = make(() => ({ kind }));
        s.change('x');
        await s.flush();
        await s.retry();
        expect(count(), kind).toBe(1);
        expect(s.blockedBy).toBe(kind);
      }
    });

    it('Briefing Arbeitsalltag A1: abgelehnte Eingabe korrigieren → wieder speicherbar (ohne Wiederholen-Knopf)', async () => {
      let reject = true;
      const { s, sent } = make(() => (reject ? { kind: 'invalid' } : null));
      s.change('zu lang');
      await s.flush();
      expect(s.blockedBy).toBe('invalid');
      reject = false;
      s.change('passt');
      await s.flush();
      expect(sent).toEqual(['zu lang', 'passt']);
      expect(s.dirty).toBe(false);
    });

    it('classifyStatus: nur 5xx/408/429 sind vorübergehend', () => {
      expect(classifyStatus(503)).toBe('error');
      expect(classifyStatus(429)).toBe('error');
      expect(classifyStatus(422)).toBe('invalid');
      expect(classifyStatus(403)).toBe('forbidden');
      expect(classifyStatus(404)).toBe('gone');
      expect(classifyStatus(409, 'version_conflict')).toBe('conflict');
      expect(classifyStatus(0)).toBe('offline');
    });
  });
});
