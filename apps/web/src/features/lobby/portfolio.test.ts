import { describe, expect, it } from 'vitest';
import type { ProjectCardDto } from '@werft/contracts';
import { activityDay, applyFilter, attentionOf, barFor, byPhase, lateReasons, leadsOf, pos, timeShare, windowFor } from './portfolio.js';

const card = (x: Partial<ProjectCardDto>): ProjectCardDto =>
  ({ id: 'p', name: 'P', phase: 'active', startDate: null, endDate: null, health: null, overdueTasks: 0, nextMilestone: null, leads: [], ...x }) as ProjectCardDto;

describe('Portfolio (P24)', () => {
  it('uses the local ISO calendar day for activity across the year boundary', () => {
    const instant = '2026-12-31T23:15:00Z';
    expect(activityDay(instant, 'Europe/Berlin')).toBe('2027-01-01');
    expect(activityDay(instant, 'America/Toronto')).toBe('2026-12-31');
    expect(activityDay('invalid', 'UTC')).toBeNull();
  });

  it('groups budget and risk warnings without changing the delay filter', () => {
    const p = card({ highRisk: true, budgetDeficit: true });
    const date = '2026-12-29';
    expect(attentionOf(p, date)?.reasons).toEqual(['budgetDeficit', 'highRisk']);
    expect(applyFilter([p], { lead: null, late: true }, date)).toEqual([]);
    expect(attentionOf({ ...p, overdueTasks: 1 }, date)?.reasons).toEqual(['overdue', 'budgetDeficit', 'highRisk']);
    expect(attentionOf({ ...p, phase: 'done' }, date)).toBeNull();
  });

  it('Delay: overdue, milestone, end, critical – not when completed, not when “at risk”', () => {
    const today = '2026-10-27';
    expect(lateReasons(card({}), today)).toEqual([]);
    expect(lateReasons(card({ overdueTasks: 2 }), today)).toEqual(['overdue']);
    expect(lateReasons(card({ nextMilestone: { id: 'm', title: 'M', dueDate: '2026-10-26' } }), today)).toEqual(['milestone']);
    expect(lateReasons(card({ nextMilestone: { id: 'm', title: 'M', dueDate: '2026-10-27' } }), today)).toEqual([]);
    expect(lateReasons(card({ endDate: '2026-10-01' }), today)).toEqual(['end']);
    expect(lateReasons(card({ health: { kind: 'critical', note: null, by: null, at: '' } }), today)).toEqual(['health']);
    expect(lateReasons(card({ health: { kind: 'at_risk', note: null, by: null, at: '' } }), today)).toEqual([]);
    expect(lateReasons(card({ phase: 'done', overdueTasks: 3, endDate: '2026-01-01' }), today)).toEqual([]);
  });

  it('Groups by phase (running, planned, completed), empty drops away; filters by line and delay', () => {
    const a = card({ id: 'a', phase: 'done', leads: [{ userId: 'u1', name: 'Ana' }] });
    const b = card({ id: 'b', leads: [{ userId: 'u2', name: 'Ben' }], overdueTasks: 1 });
    const c = card({ id: 'c', phase: 'planned', leads: [{ userId: 'u1', name: 'Ana' }] });
    expect(byPhase([a, b, c]).map((g) => [g.phase, g.items.map((x) => x.id)])).toEqual([
      ['active', ['b']],
      ['planned', ['c']],
      ['done', ['a']],
    ]);
    expect(byPhase([b]).length).toBe(1);
    expect(applyFilter([a, b, c], { lead: 'u1', late: false }, '2026-10-27').map((x) => x.id)).toEqual(['a', 'c']);
    expect(applyFilter([a, b, c], { lead: null, late: true }, '2026-10-27').map((x) => x.id)).toEqual(['b']);
    expect(leadsOf([a, b, c])).toEqual([
      { userId: 'u1', name: 'Ana' },
      { userId: 'u2', name: 'Ben' },
    ]);
  });

  it('Window from previous month, monthly marks, location of one day', () => {
    const w = windowFor('2026-10-27', 6);
    expect([w.from, w.to, w.days]).toEqual(['2026-09-01', '2027-02-28', 181]);
    expect(w.months.map((m) => m.day)).toEqual(['2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01', '2027-01-01', '2027-02-01']);
    expect(w.months[0]!.left).toBe(0);
    expect(pos(w, '2026-08-31')).toBeNull();
    expect(pos(w, '2027-03-01')).toBeNull();
    expect(pos(w, '2026-09-01')!).toBeCloseTo((0.5 / 181) * 100);
    expect(windowFor('2026-10-27', 3, 3).from).toBe('2026-12-01');
  });

  it('Bar: planned period before event period, cut off at the edge, outside = width 0', () => {
    const w = windowFor('2026-10-27', 6);
    const row = { projectId: 'p', first: '2026-10-10', last: '2026-12-20', milestones: [] };
    const planned = barFor(card({ startDate: '2026-08-01', endDate: '2026-11-30' }), row, w)!;
    expect(planned).toMatchObject({ start: '2026-08-01', end: '2026-11-30', left: 0, clipStart: true, clipEnd: false, derived: false });
    expect(planned.width).toBeCloseTo((daysTo('2026-12-01') / 181) * 100);
    const derived = barFor(card({}), row, w)!;
    expect(derived).toMatchObject({ start: '2026-10-10', end: '2026-12-20', derived: true, clipStart: false });
    expect(barFor(card({}), { ...row, first: null, last: null }, w)).toBeNull();
    expect(barFor(card({ startDate: '2025-01-01', endDate: '2025-02-01' }), undefined, w)!.width).toBe(0);
    // Only end known: one day
    expect(barFor(card({ endDate: '2026-11-15' }), undefined, w)).toMatchObject({ start: '2026-11-15', end: '2026-11-15' });
  });
});

function daysTo(d: string) {
  return (Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) - Date.UTC(2026, 8, 1)) / 86_400_000;
}

describe('Lobby Attention (ADR 0248)', () => {
  it('red for delay, yellow for risk, milestone in 7 days or time before work', () => {
    const today = '2026-11-30';
    const base = { openTasks: 5, doneTasks: 5 } as Partial<ProjectCardDto>;
    expect(attentionOf(card({ ...base }), today)).toBeNull();
    expect(attentionOf(card({ ...base, overdueTasks: 1 }), today)).toEqual({ level: 'red', reasons: ['overdue'] });
    expect(attentionOf(card({ ...base, health: { kind: 'at_risk', note: null, by: null, at: '' } }), today)?.reasons).toEqual(['risk']);
    expect(attentionOf(card({ ...base, nextMilestone: { id: 'm', title: 'M', dueDate: '2026-12-07' } }), today)?.reasons).toEqual(['soon']);
    expect(attentionOf(card({ ...base, nextMilestone: { id: 'm', title: 'M', dueDate: '2026-12-08' } }), today)).toBeNull();
    // 80% of the time over, 50% done → behind the plan
    expect(attentionOf(card({ ...base, startDate: '2026-01-01', endDate: '2027-01-30' }), '2026-11-11')?.reasons).toEqual(['behind']);
    expect(timeShare(card({ startDate: '2026-01-01', endDate: '2026-01-11' }), '2026-01-06')).toBe(0.5);
    expect(attentionOf(card({ ...base, phase: 'done', overdueTasks: 4 }), today)).toBeNull();
  });
});
