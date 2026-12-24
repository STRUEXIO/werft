import { describe, expect, it } from 'vitest';
import type { AreaDto } from '@werft/contracts';
import { areaSiblings, sidebarTree } from './areaOrder.js';

const areas = [
  { id: 'a', parentId: null, position: 'a0', name: 'Technik' },
  { id: 'b', parentId: null, position: 'a2', name: 'Programm' },
  { id: 'child', parentId: 'a', position: 'a0', name: 'Zelte' },
] as AreaDto[];

describe('Reihenfolge der Bereichsleiste', () => {
  it('Allgemein steht ohne Vorgabe am Ende, Unterbereiche bleiben bei ihren Eltern', () => {
    expect(sidebarTree(areas).map(a => [a.id, a.depth])).toEqual([['a', 0], ['child', 1], ['b', 0], ['allgemein', 0]]);
    expect(areaSiblings(areas, 'a').map(a => a.id)).toEqual(['child']);
  });
  it('Allgemein lässt sich zwischen oder vor Hauptbereiche setzen, ohne die Daten umzusortieren', () => {
    expect(sidebarTree(areas, 'a1').map(a => a.id)).toEqual(['a', 'child', 'allgemein', 'b']);
    expect(sidebarTree(areas, 'Zz').map(a => a.id)).toEqual(['allgemein', 'a', 'child', 'b']);
    expect(areas.map(a => a.id)).toEqual(['a', 'b', 'child']);
  });
});
