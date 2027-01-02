import { expect, it } from 'vitest';
import type { SearchContentHit } from '@werft/contracts';
import { documentHash, documentTarget, uniquePage } from './documentTarget.js';

const hit: SearchContentHit = { id: 'one', kind: 'file', projectId: 'p', projectName: 'Test', tool: 'files',
  title: 'Book', taskKey: null, containerId: null, areaId: null, at: '', completed: null, documentVersion: 3, excerpt: 'Sensitive' };

it('binds preview positions to the file and version without copying terms into links', () => {
  const hash = documentHash(hit, 'Sensitive').slice(1);
  expect(hash).not.toContain('Sensitive');
  expect(documentTarget(hash, 'one', 3)).toBe('Sensitive');
  expect(documentTarget(hash, 'one', 4)).toBeUndefined();
  expect(documentTarget(hash, 'two', 3)).toBeUndefined();
  expect(documentTarget(documentHash({ ...hit, documentPage: 70 }, 'x').slice(1), 'one', 3)).toBe(70);
});

it('requires a unique converted page and bounds scanning', async () => {
  const signal = new AbortController().signal;
  const read = async (n: number) => n === 2 ? 'Total  Cost' : 'Other';
  expect(await uniquePage(3, 'total cost', read, signal)).toBe(2);
  expect(await uniquePage(3, 'other', read, signal)).toBe(0);
  expect(await uniquePage(81, 'total cost', read, signal)).toBe(0);
  await expect(uniquePage(3, 'cost', read, AbortSignal.abort())).rejects.toThrow();
});
