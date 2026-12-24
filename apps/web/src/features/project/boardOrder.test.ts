import type { TaskDto } from '@werft/contracts';
import { describe, expect, it } from 'vitest';
import { boardCompare, dropIndex } from './boardOrder.js';

const task = (id: string, listId: string, position: string, boardPosition: string | null) => ({ id, listId, position, boardPosition }) as TaskDto;

describe('Boardreihenfolge (ADR 0172)', () => {
  it('sortiert nach Boardposition, unabhängig von der Liste; Altbestand danach in Listenreihenfolge', () => {
    const idx = new Map([
      ['L1', 0],
      ['L2', 1],
    ]);
    const xs = [task('a', 'L1', 'a0', 'a2'), task('b', 'L2', 'a0', 'a1'), task('c', 'L2', 'a1', null), task('d', 'L1', 'a5', null), task('e', 'L1', 'a1', 'a1')];
    expect(xs.sort(boardCompare(idx)).map((x) => x.id)).toEqual(['b', 'e', 'a', 'd', 'c']);
  });

  it('Einfügestelle aus der Geometrie: Lücken treffen genau, oberhalb/unterhalb an die Ränder', () => {
    const centers = [100, 160, 220];
    expect(dropIndex(centers, 40)).toBe(0);
    expect(dropIndex(centers, 130)).toBe(1); // Lücke zwischen erster und zweiter Karte
    expect(dropIndex(centers, 161)).toBe(2); // untere Hälfte der zweiten
    expect(dropIndex(centers, 500)).toBe(3);
    expect(dropIndex([], 10)).toBe(0);
  });
});
