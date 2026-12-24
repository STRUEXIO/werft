import { expect, it } from 'vitest';
import type { PageDto } from '@werft/contracts';
import { pageDrop } from './pageDrop.js';
const pages = [
  { id: 'a', parentId: null, position: 'a' }, { id: 'b', parentId: null, position: 'b' },
  { id: 'c', parentId: null, position: 'c' }, { id: 'child', parentId: 'a', position: 'a' },
  { id: 'grandchild', parentId: 'child', position: 'a' },
].map(p => ({ ...p, version: 1, projectId: 'project', archivedAt: null })) as PageDto[];
it('ordnet vor/nach Geschwistern ein; angrenzende Positionen bleiben unverändert', () => {
  expect(pageDrop(pages, 'c', { targetId: 'a', place: 'before' })).toEqual({ parentId: null, beforeId: 'a' });
  expect(pageDrop(pages, 'a', { targetId: 'b', place: 'after' })).toEqual({ parentId: null, beforeId: 'c' });
  expect(pageDrop(pages, 'a', { targetId: 'b', place: 'before' })).toBeNull();
  expect(pageDrop(pages, 'c', { targetId: 'b', place: 'after' })).toBeNull();
});
it('ordnet ganze Zweige ein/aus und verhindert Kreise an jedem Zielbereich', () => {
  expect(pageDrop(pages, 'a', { targetId: 'b', place: 'inside' })).toEqual({ parentId: 'b', beforeId: null });
  expect(pageDrop(pages, 'child', { targetId: null, place: 'inside' })).toEqual({ parentId: null, beforeId: null });
  for (const targetId of ['a', 'child', 'grandchild']) for (const place of ['before', 'inside', 'after'] as const) expect(pageDrop(pages, 'a', { targetId, place })).toBeNull();
});
it('weist verschwundene, ungespeicherte, archivierte und projektfremde Ziele zurück', () => {
  expect(pageDrop(pages, 'a', { targetId: 'missing', place: 'inside' })).toBeNull();
  for (const patch of [{ version: 0 }, { archivedAt: '2026-11-05' }, { projectId: 'other' }]) expect(pageDrop(pages.map(p => p.id === 'b' ? { ...p, ...patch } : p), 'a', { targetId: 'b', place: 'inside' })).toBeNull();
  expect(pageDrop(pages.map(p => ({ ...p, version: 0 })), 'a', { targetId: 'b', place: 'inside' })).toBeNull();
});
