import { expect, it } from 'vitest';
import type { PageDto } from '@werft/contracts';
import { pageDrop } from './pageDrop.js';
const pages = [
  { id: 'a', parentId: null, position: 'a' }, { id: 'b', parentId: null, position: 'b' },
  { id: 'c', parentId: null, position: 'c' }, { id: 'child', parentId: 'a', position: 'a' },
  { id: 'grandchild', parentId: 'child', position: 'a' },
].map(p => ({ ...p, version: 1, projectId: 'project', archivedAt: null })) as PageDto[];
it('classifies before/after siblings; adjacent positions remain unchanged', () => {
  expect(pageDrop(pages, 'c', { targetId: 'a', place: 'before' })).toEqual({ parentId: null, beforeId: 'a' });
  expect(pageDrop(pages, 'a', { targetId: 'b', place: 'after' })).toEqual({ parentId: null, beforeId: 'c' });
  expect(pageDrop(pages, 'a', { targetId: 'b', place: 'before' })).toBeNull();
  expect(pageDrop(pages, 'c', { targetId: 'b', place: 'after' })).toBeNull();
});
it('arranges entire branches and prevents circles at each target area', () => {
  expect(pageDrop(pages, 'a', { targetId: 'b', place: 'inside' })).toEqual({ parentId: 'b', beforeId: null });
  expect(pageDrop(pages, 'child', { targetId: null, place: 'inside' })).toEqual({ parentId: null, beforeId: null });
  for (const targetId of ['a', 'child', 'grandchild']) for (const place of ['before', 'inside', 'after'] as const) expect(pageDrop(pages, 'a', { targetId, place })).toBeNull();
});
it('rejects disappeared, unrecorded, archived and project-external targets', () => {
  expect(pageDrop(pages, 'a', { targetId: 'missing', place: 'inside' })).toBeNull();
  for (const patch of [{ version: 0 }, { archivedAt: '2026-11-05' }, { projectId: 'other' }]) expect(pageDrop(pages.map(p => p.id === 'b' ? { ...p, ...patch } : p), 'a', { targetId: 'b', place: 'inside' })).toBeNull();
  expect(pageDrop(pages.map(p => ({ ...p, version: 0 })), 'a', { targetId: 'b', place: 'inside' })).toBeNull();
});
