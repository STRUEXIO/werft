import { describe, expect, it } from 'vitest';
import type { TaskDto } from '@werft/contracts';
import { compareTasks } from './realtime.js';

const task = (id: string, position: string, listId = 'l1') => ({ id, position, listId }) as TaskDto;

describe('compareTasks', () => {
  it('sortiert Positionen byteweise wie der Server (a1 < a1V < a2)', () => {
    const items = [task('3', 'a2'), task('2', 'a1V'), task('1', 'a1')].sort(compareTasks);
    expect(items.map((x) => x.position)).toEqual(['a1', 'a1V', 'a2']);
  });
  it('Großbuchstaben vor Kleinbuchstaben (COLLATE "C"), Gleichstand nach ID', () => {
    const items = [task('b', 'a0'), task('a', 'a0'), task('c', 'Zz')].sort(compareTasks);
    expect(items.map((x) => x.id)).toEqual(['c', 'a', 'b']);
  });
});

describe('patchLive (Etappe D, Ursache p13)', () => {
  it('überschreibt keine Änderung durch eine gleichzeitig laufende Abfrage', async () => {
    const { patchLive } = await import('./realtime.js');
    const { queryClient } = await import('./queries.js');
    const key = ['p', 'x', 'talk'] as const;
    let calls = 0;
    let release!: (v: { n: number }) => void;
    const fn = () => {
      calls++;
      return calls === 1 ? new Promise<{ n: number }>((r) => (release = r)) : Promise.resolve({ n: 1 });
    };
    const { QueryObserver } = await import('@tanstack/react-query');
    // wie in der App: die Anzeige beobachtet den Zähler, die erste Abfrage läuft noch
    const unsubscribe = new QueryObserver(queryClient, { queryKey: key, queryFn: fn }).subscribe(() => undefined);
    await new Promise((r) => setTimeout(r, 0));
    patchLive<{ n: number }>(key, (old) => (old ? { n: old.n + 1 } : old));
    release({ n: 0 }); // alter Stand aus der laufenden Abfrage
    await new Promise((r) => setTimeout(r, 20));
    unsubscribe();
    expect(queryClient.getQueryData(key)).toEqual({ n: 1 });
    expect(calls).toBe(2);
  });
});
