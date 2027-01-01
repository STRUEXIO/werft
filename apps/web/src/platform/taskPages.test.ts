import { describe, expect, it } from 'vitest';
import { QueryClient, type InfiniteData } from '@tanstack/react-query';
import type { TaskDto, TaskPageDto } from '@werft/contracts';
import { shareTaskPages } from './taskPages.js';

type Pages = InfiniteData<TaskPageDto, string>;
const task = (id: string) => ({ id, version: 1, title: id, assigneeIds: ['a'] }) as TaskDto;
const pages = (...groups: TaskDto[][]): Pages => ({
  pages: groups.map((items, i) => ({ items, cursor: i, next: i + 1 < groups.length ? 'more' : null })),
  pageParams: groups.map((_, i) => i ? 'more' : ''),
});

describe('Task list cache', () => {
  it('keeps task identity across page boundaries after a live insertion and removal', () => {
    const client = new QueryClient();
    const key = ['p', 'one', 'tasks', 'open'];
    const a = task('a'), b = task('b'), c = task('c');
    const before = pages([a, b], [c]);
    client.setQueryDefaults(key, { structuralSharing: shareTaskPages });
    client.setQueryData<Pages>(key, before);
    const after = client.setQueryData<Pages>(key, pages([task('new'), a], [b, c]))!;
    expect(after.pages[0]!.items[1]).toBe(a);
    expect(after.pages[1]!.items[0]).toBe(b);
    expect(after.pages[1]!.items[1]).toBe(c);
    const removed = client.setQueryData<Pages>(key, pages([c]))!;
    expect(removed.pages).toHaveLength(1);
    expect(removed.pages[0]!.items).toEqual([c]);
    expect(removed.pages[0]!.items[0]).toBe(c);
    client.clear();
  });

  it('accepts same-version field changes, cursor updates and fresh pagination parameters', () => {
    const before = pages([task('a')], [task('b')]);
    expect(shareTaskPages(undefined, before)).toBe(before);
    expect(shareTaskPages(before, structuredClone(before))).toBe(before);
    const next = structuredClone(before);
    next.pages[0]!.items[0]!.assigneeIds = [];
    next.pages[1]!.cursor++;
    next.pages[0]!.next = 'new';
    next.pageParams[1] = 'new';
    const result = shareTaskPages(before, next) as Pages;
    expect(result).toEqual(next);
    expect(result.pages[1]!.items[0]).toBe(before.pages[1]!.items[0]);
    expect(before.pages[0]!.items[0]!.assigneeIds).toEqual(['a']);
  });
});
