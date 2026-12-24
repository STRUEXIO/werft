import { describe, expect, it } from 'vitest';
import { arrowsOf, barDays, conflictsOf, ganttWindow, relatedOf, shifted, spanOf, outsideDeps } from './gantt.js';

describe('Timeline in the project (P26)', () => {
  it('Window from Monday of the previous week', () => {
    expect(ganttWindow('2026-10-28', 8)).toEqual({ from: '2026-10-19', to: '2026-12-13', days: 56 });
    expect(ganttWindow('2026-10-26', 3, 1).from).toBe('2026-10-26');
  });
  it('Time and location in the window, cut off', () => {
    const w = ganttWindow('2026-10-28', 2);
    expect(spanOf({ startDate: null, dueDate: '2026-10-30' })).toEqual({ start: '2026-10-30', end: '2026-10-30' });
    expect(spanOf({ startDate: null, dueDate: null })).toBeNull();
    expect(barDays(w, { start: '2026-10-20', end: '2026-10-22' })).toEqual({ left: 1, width: 3, clipStart: false, clipEnd: false });
    expect(barDays(w, { start: '2026-10-10', end: '2026-10-19' })).toEqual({ left: 0, width: 1, clipStart: true, clipEnd: false });
    expect(barDays(w, { start: '2026-11-01', end: '2026-11-20' })).toEqual({ left: 13, width: 1, clipStart: false, clipEnd: true });
    expect(barDays(w, { start: '2026-12-01', end: '2026-12-02' })).toBeNull();
  });
  it('Move and end pull', () => {
    expect(shifted({ startDate: '2026-10-20', dueDate: '2026-10-22' }, 3)).toEqual({ startDate: '2026-10-23', dueDate: '2026-10-25' });
    expect(shifted({ startDate: null, dueDate: '2026-10-22' }, -1)).toEqual({ startDate: null, dueDate: '2026-10-21' });
    expect(shifted({ startDate: '2026-10-20', dueDate: '2026-10-22' }, -5, 'end')).toEqual({ startDate: '2026-10-20', dueDate: '2026-10-20' });
  });
  it('Arrows with conflict if the successor starts too early', () => {
    const a = { id: 'a', dependsOn: [], startDate: '2026-10-20', dueDate: '2026-10-22' };
    const b = { id: 'b', dependsOn: ['a', 'x'], startDate: '2026-10-22', dueDate: '2026-10-25' };
    const c = { id: 'c', dependsOn: ['a'], startDate: '2026-10-23', dueDate: null };
    expect(arrowsOf([a, b, c])).toEqual([
      { from: 'a', to: 'b', conflict: true },
      { from: 'a', to: 'c', conflict: false },
    ]);
  });
});

describe('outsideDeps (Audit F05)', () => {
  it('Reports only predecessors outside the visible plan', () => {
    const tasks = [
      { id: 'a', dependsOn: [] },
      { id: 'b', dependsOn: ['a', 'x'] },
      { id: 'c', dependsOn: ['y'] },
    ];
    expect([...outsideDeps(tasks).entries()]).toEqual([
      ['b', ['x']],
      ['c', ['y']],
    ]);
    expect(outsideDeps([{ id: 'a', dependsOn: [] }]).size).toBe(0);
  });
});


describe('conflictsOf (Briefing AF20)', () => {
  const a = { id: 'a', title: 'Konzept', dependsOn: [] as string[], startDate: '2026-11-02', dueDate: '2026-11-06' };
  const b = { id: 'b', title: 'Umsetzung', dependsOn: ['a'], startDate: '2026-11-09', dueDate: '2026-11-13' };
  const c = { id: 'c', title: 'Launch', dependsOn: ['b'], startDate: null, dueDate: '2026-11-16' };
  it('Names predecessors who still run at the beginning and successors who start too early', () => {
    expect(conflictsOf(b, { start: '2026-11-09', end: '2026-11-13' }, [a, b, c])).toEqual({ before: [], after: [] });
    // Implementation earlier: starts before the end of the concept
    expect(conflictsOf(b, { start: '2026-11-05', end: '2026-11-09' }, [a, b, c]).before).toEqual([{ id: 'a', title: 'Konzept' }]);
    // Implementation extended: ends after the date of the successor (milestone with only one day)
    expect(conflictsOf(b, { start: '2026-11-09', end: '2026-11-17' }, [a, b, c]).after).toEqual([{ id: 'c', title: 'Launch' }]);
  });
  it('over monthly and annual limits', () => {
    const x = { id: 'x', title: 'Jahresabschluss', dependsOn: [], startDate: '2026-12-28', dueDate: '2027-01-04' };
    const y = { id: 'y', title: 'Bericht', dependsOn: ['x'], startDate: null, dueDate: '2027-01-04' };
    expect(conflictsOf(y, { start: '2027-01-04', end: '2027-01-04' }, [x, y]).before).toHaveLength(1);
    expect(conflictsOf(y, { start: '2027-01-05', end: '2027-01-05' }, [x, y]).before).toHaveLength(0);
  });
  it('Predecessors and successors', () => {
    expect([...relatedOf('b', [a, b, c])].sort()).toEqual(['a', 'c']);
  });
});
