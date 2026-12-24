import { describe, expect, it } from 'vitest';
import type { AreaDto } from '@werft/contracts';
import { areaSiblings, sidebarTree } from './areaOrder.js';

const areas = [
  { id: 'a', parentId: null, position: 'a0', name: 'Technik' },
  { id: 'b', parentId: null, position: 'a2', name: 'Programm' },
  { id: 'child', parentId: 'a', position: 'a0', name: 'Zelte' },
] as AreaDto[];

describe('Sequence of the area strip', () => {
  it('Generally stands without prescription at the end, sub-areas remain with their parents', () => {
    expect(sidebarTree(areas).map(a => [a.id, a.depth])).toEqual([['a', 0], ['child', 1], ['b', 0], ['allgemein', 0]]);
    expect(areaSiblings(areas, 'a').map(a => a.id)).toEqual(['child']);
  });
  it('Generally, you can put between or in front of main areas without sorting the data', () => {
    expect(sidebarTree(areas, 'a1').map(a => a.id)).toEqual(['a', 'child', 'allgemein', 'b']);
    expect(sidebarTree(areas, 'Zz').map(a => a.id)).toEqual(['allgemein', 'a', 'child', 'b']);
    expect(areas.map(a => a.id)).toEqual(['a', 'b', 'child']);
  });
});
