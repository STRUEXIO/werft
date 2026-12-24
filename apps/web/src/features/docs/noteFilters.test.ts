import { expect, it } from 'vitest';
import type { PageDto } from '@werft/contracts';
import { emptyNoteFilters, filterNotes } from './noteFilters.js';

const pages = [
  { id: 'old', title: 'Jour fixe', areaId: null, noteDate: '2026-10-05', tags: ['Team'] },
  { id: 'new', title: 'Planung', areaId: null, noteDate: '2026-11-05', tags: ['Team', 'Plan'] },
  { id: 'none', title: 'Ablage', areaId: null, noteDate: null, tags: [] },
  { id: 'other', title: 'Teamwissen', areaId: 'other', noteDate: '2026-11-06', tags: ['Team'] },
] as PageDto[];
const run = (f: Partial<typeof emptyNoteFilters>) => filterNotes(pages, { ...emptyNoteFilters, ...f }, id => id === null).map(p => p.id);
it('sucht auch Tags, kombiniert Datumsgrenzen inklusiv und respektiert den Bereich', () => {
  expect(run({ search: ' team ' })).toEqual(['old', 'new']);
  expect(run({ tag: 'TEAM', from: '2026-11-05', until: '2026-11-05' })).toEqual(['new']);
  expect(run({ from: '2026-11-06', until: '2026-11-05' })).toEqual([]);
});
it('sortiert chronologisch, undatierte zuletzt, ohne die Baumreihenfolge zu verändern', () => {
  expect(run({ order: 'newest' })).toEqual(['new', 'old', 'none']);
  expect(run({ order: 'oldest' })).toEqual(['old', 'new', 'none']);
  expect(run({})).toEqual(['old', 'new', 'none']);
});
