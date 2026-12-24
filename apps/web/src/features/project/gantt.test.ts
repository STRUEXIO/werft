import { describe, expect, it } from 'vitest';
import { arrowsOf, barDays, conflictsOf, ganttWindow, relatedOf, shifted, spanOf, outsideDeps } from './gantt.js';

describe('Zeitachse im Projekt (P26)', () => {
  it('Fenster ab Montag der Vorwoche', () => {
    expect(ganttWindow('2026-10-28', 8)).toEqual({ from: '2026-10-19', to: '2026-12-13', days: 56 });
    expect(ganttWindow('2026-10-26', 3, 1).from).toBe('2026-10-26');
  });
  it('Zeitraum und Lage im Fenster, abgeschnitten', () => {
    const w = ganttWindow('2026-10-28', 2);
    expect(spanOf({ startDate: null, dueDate: '2026-10-30' })).toEqual({ start: '2026-10-30', end: '2026-10-30' });
    expect(spanOf({ startDate: null, dueDate: null })).toBeNull();
    expect(barDays(w, { start: '2026-10-20', end: '2026-10-22' })).toEqual({ left: 1, width: 3, clipStart: false, clipEnd: false });
    expect(barDays(w, { start: '2026-10-10', end: '2026-10-19' })).toEqual({ left: 0, width: 1, clipStart: true, clipEnd: false });
    expect(barDays(w, { start: '2026-11-01', end: '2026-11-20' })).toEqual({ left: 13, width: 1, clipStart: false, clipEnd: true });
    expect(barDays(w, { start: '2026-12-01', end: '2026-12-02' })).toBeNull();
  });
  it('Verschieben und Ende ziehen', () => {
    expect(shifted({ startDate: '2026-10-20', dueDate: '2026-10-22' }, 3)).toEqual({ startDate: '2026-10-23', dueDate: '2026-10-25' });
    expect(shifted({ startDate: null, dueDate: '2026-10-22' }, -1)).toEqual({ startDate: null, dueDate: '2026-10-21' });
    expect(shifted({ startDate: '2026-10-20', dueDate: '2026-10-22' }, -5, 'end')).toEqual({ startDate: '2026-10-20', dueDate: '2026-10-20' });
  });
  it('Pfeile mit Konflikt, wenn der Nachfolger zu früh beginnt', () => {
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
  it('meldet nur Vorgänger außerhalb des sichtbaren Plans', () => {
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
  it('benennt Vorgänger, die beim Beginn noch laufen, und Nachfolger, die zu früh beginnen', () => {
    expect(conflictsOf(b, { start: '2026-11-09', end: '2026-11-13' }, [a, b, c])).toEqual({ before: [], after: [] });
    // Umsetzung früher: beginnt vor dem Ende des Konzepts
    expect(conflictsOf(b, { start: '2026-11-05', end: '2026-11-09' }, [a, b, c]).before).toEqual([{ id: 'a', title: 'Konzept' }]);
    // Umsetzung verlängert: endet nach dem Termin des Nachfolgers (Meilenstein mit nur einem Tag)
    expect(conflictsOf(b, { start: '2026-11-09', end: '2026-11-17' }, [a, b, c]).after).toEqual([{ id: 'c', title: 'Launch' }]);
  });
  it('über Monats- und Jahresgrenzen', () => {
    const x = { id: 'x', title: 'Jahresabschluss', dependsOn: [], startDate: '2026-12-28', dueDate: '2027-01-04' };
    const y = { id: 'y', title: 'Bericht', dependsOn: ['x'], startDate: null, dueDate: '2027-01-04' };
    expect(conflictsOf(y, { start: '2027-01-04', end: '2027-01-04' }, [x, y]).before).toHaveLength(1);
    expect(conflictsOf(y, { start: '2027-01-05', end: '2027-01-05' }, [x, y]).before).toHaveLength(0);
  });
  it('Vorgänger und Nachfolger', () => {
    expect([...relatedOf('b', [a, b, c])].sort()).toEqual(['a', 'c']);
  });
});
