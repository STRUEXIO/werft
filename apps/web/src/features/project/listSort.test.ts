import { expect, it } from 'vitest';
import type { TaskDto, TaskStatusDto } from '@werft/contracts';
import { listOrder, orderListTasks } from './listSort.js';
const tasks = [{ id: 'a', title: 'Zulu', position: 'a', statusId: 's2', dueDate: null }, { id: 'b', title: 'Alpha', position: 'b', statusId: 's1', dueDate: '2027-01-02' }, { id: 'c', title: 'Beta', position: 'c', statusId: 's2', dueDate: '2027-01-01' }] as TaskDto[];
it('validiert persönliche Einstellungen und lässt die manuelle Reihenfolge unverändert', () => {
  for (const value of [null, 'due', { sort: '__proto__', dir: 'desc' }, { sort: 'due', dir: 'wrong' }]) expect(listOrder(value)).toEqual({ sort: 'position', dir: 'asc' });
  expect(orderListTasks(tasks, listOrder(null), [])).toBe(tasks);
});
it('ordnet lokale Änderungen nach Name, Statusposition und Termin; leere Termine bleiben in beiden Richtungen hinten', () => {
  const ids = (sort: 'title' | 'due' | 'status', dir: 'asc' | 'desc') => orderListTasks(tasks, { sort, dir }, [{ id: 's1', position: 'a' }, { id: 's2', position: 'b' }] as TaskStatusDto[]).map(t => t.id);
  expect(ids('title', 'asc')).toEqual(['b', 'c', 'a']);
  expect(ids('status', 'asc')).toEqual(['b', 'a', 'c']);
  expect(ids('due', 'asc')).toEqual(['c', 'b', 'a']);
  expect(ids('due', 'desc')).toEqual(['b', 'c', 'a']);
  expect(tasks.map(t => t.id)).toEqual(['a', 'b', 'c']);
});
