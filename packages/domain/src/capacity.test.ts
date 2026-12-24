import { describe, expect, it } from 'vitest';
import { availability, capacity, effortDays } from './capacity.js';
import { holidayCheck } from './holidays.js';

const none = () => false;
const week = { from: '2026-12-07', to: '2026-12-13' }; // Mon–Sun
const full8 = [480, 480, 480, 480, 480, 0, 0];

describe('Load capacity (ADR 0289)', () => {
  it('Approval example: 24 h available, 18 h allocated → 6 h free; another 8 h → 2 h overscheduled', () => {
    const people = [{ id: 'a', pattern: [480, 480, 480, 0, 0, 0, 0], absences: [] }];
    const t = (id: string, minutes: number) => ({ id, projectId: 'p', minutes, full: false, start: '2026-12-07', due: '2026-12-09', assignees: ['a'], done: false });
    let r = capacity({ ...week, people, tasks: [t('x', 18 * 60)], shifts: [], holiday: none });
    expect(r.rows[0]).toMatchObject({ available: 24 * 60, planned: 18 * 60, remaining: 6 * 60 });
    r = capacity({ ...week, people, tasks: [t('x', 18 * 60), t('y', 8 * 60)], shifts: [], holiday: none });
    expect(r.rows[0]!.remaining).toBe(-2 * 60);
  });

  it('several persons responsible: split (setting requirement) or all fully', () => {
    const people = [{ id: 'a', pattern: full8, absences: [] }, { id: 'b', pattern: full8, absences: [] }];
    const task = { id: 'm', projectId: 'p', minutes: 480, start: null, due: '2026-12-10', assignees: ['a', 'b'], done: false };
    const split = capacity({ ...week, people, tasks: [{ ...task, full: false }], shifts: [], holiday: none });
    expect(split.rows.map((r) => r.planned)).toEqual([240, 240]);
    const both = capacity({ ...week, people, tasks: [{ ...task, full: true }], shifts: [], holiday: none });
    expect(both.rows.map((r) => r.planned)).toEqual([480, 480]);
    // Without beginning: all on the due date
    expect(split.rows[0]!.days.find((d) => d.day === '2026-12-10')!.planned).toBe(240);
  });

  it('Distribution over working days: weekend and holiday do not count', () => {
    const bw = holidayCheck('DE-BW');
    expect(effortDays({ start: '2026-12-24', due: '2026-12-28' }, bw)).toEqual(['2026-12-24', '2026-12-28']);
    expect(effortDays({ start: null, due: '2026-12-13' }, none)).toEqual(['2026-12-13']);
    expect(availability({ id: 'a', pattern: full8, absences: [] }, '2026-12-25', bw)).toBe(0);
  });

  it('Absence entirely and half; without working time “not known”, never free', () => {
    const p = { id: 'a', pattern: full8, absences: [{ from: '2026-12-07', to: '2026-12-08', kind: 'full' as const }, { from: '2026-12-09', to: '2026-12-09', kind: 'half' as const }] };
    const r = capacity({ ...week, people: [p, { id: 'b', pattern: null, absences: [] }], tasks: [], shifts: [], holiday: none });
    expect(r.rows[0]!.available).toBe(240 + 480 + 480);
    expect(r.rows[1]).toMatchObject({ available: null, remaining: null });
  });

  it('Assignments count as scheduled; open points without event or without responsible; not done', () => {
    const r = capacity({
      ...week,
      people: [{ id: 'a', pattern: full8, absences: [] }],
      tasks: [
        { id: 'n', projectId: 'p', minutes: 60, full: false, start: null, due: null, assignees: ['a'], done: false },
        { id: 'o', projectId: 'p', minutes: 60, full: false, start: null, due: '2026-12-08', assignees: [], done: false },
        { id: 'd', projectId: 'p', minutes: 60, full: false, start: null, due: '2026-12-08', assignees: ['a'], done: true },
      ],
      shifts: [{ id: 's', projectId: 'p', userId: 'a', perDay: { '2026-12-11': 180 } }],
      holiday: none,
    });
    expect(r.open).toEqual({ noDue: ['n'], noAssignee: ['o'] });
    expect(r.rows[0]!.planned).toBe(180);
    expect(r.rows[0]!.days[4]!.items).toEqual([{ kind: 'shift', id: 's', projectId: 'p', minutes: 180 }]);
  });
});
