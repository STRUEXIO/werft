import { describe, expect, it } from 'vitest';
import { criticalPath, planSchedule, scheduleConflicts, type ScheduledTask } from './schedulePlan.js';

const task = (id: string, dueDate: string, dependsOn: string[] = [], fixed = false): ScheduledTask =>
  ({ id, title: id, startDate: null, dueDate, dependsOn, fixed });

describe('schedule planning', () => {
  it('moves a chain once and keeps the original dates for review', () => {
    const plan = planSchedule([
      task('approval', '2027-02-04', ['design']),
      task('design', '2027-02-03', ['brief']),
      task('brief', '2027-02-02'),
    ], { taskId: 'brief', dueDate: '2027-02-05' }, () => true);
    expect(plan.moves).toEqual([
      { taskId: 'brief', from: '2027-02-02', to: '2027-02-05' },
      { taskId: 'design', from: '2027-02-03', to: '2027-02-06' },
      { taskId: 'approval', from: '2027-02-04', to: '2027-02-07' },
    ]);
    expect(plan.unresolved).toEqual([]);
  });

  it('keeps fixed or inaccessible successors unresolved', () => {
    const plan = planSchedule([
      task('brief', '2027-02-02'),
      task('fixed', '2027-02-03', ['brief'], true),
      task('private', '2027-02-03', ['brief']),
    ], { taskId: 'brief', dueDate: '2027-02-05' }, id => id !== 'private');
    expect(plan.moves.map(move => move.taskId)).toEqual(['brief']);
    expect(plan.unresolved).toEqual(['fixed', 'private']);
  });

  it('does not silently repair unrelated existing conflicts', () => {
    const tasks = [
      task('first', '2027-02-02'),
      task('next', '2027-02-03', ['first']),
      task('separate', '2027-02-01', ['first']),
    ];
    expect(scheduleConflicts(tasks).map(conflict => conflict.taskId)).toEqual(['separate']);
    const plan = planSchedule(tasks, { taskId: 'next', dueDate: '2027-02-05' }, () => true);
    expect(plan.moves).toEqual([{ taskId: 'next', from: '2027-02-03', to: '2027-02-05' }]);
    expect(plan.conflicts).toEqual([]);
  });

  it('uses the latest predecessor at a join and moves each successor once', () => {
    const plan = planSchedule([
      task('start', '2027-02-02'),
      task('left', '2027-02-03', ['start']),
      task('right', '2027-02-05', ['start']),
      task('join', '2027-02-06', ['left', 'right']),
    ], { taskId: 'start', dueDate: '2027-02-08' }, () => true);
    expect(plan.moves).toEqual([
      { taskId: 'start', from: '2027-02-02', to: '2027-02-08' },
      { taskId: 'left', from: '2027-02-03', to: '2027-02-09' },
      { taskId: 'right', from: '2027-02-05', to: '2027-02-09' },
      { taskId: 'join', from: '2027-02-06', to: '2027-02-10' },
    ]);
  });

  it('moves a successor start and due date together, preserving its duration', () => {
    const successor = { ...task('build', '2027-02-08', ['design']), startDate: '2027-02-05' };
    const plan = planSchedule([
      task('design', '2027-02-04'), successor,
    ], { taskId: 'design', dueDate: '2027-02-07' }, () => true);
    expect(plan.moves).toEqual([
      { taskId: 'design', from: '2027-02-04', to: '2027-02-07' },
      { taskId: 'build', from: '2027-02-08', to: '2027-02-11', startFrom: '2027-02-05', startTo: '2027-02-08' },
    ]);
    expect(plan.conflicts).toEqual([]);
  });
});

it('withholds critical path estimates for missing durations, missing predecessors and cycles', () => {
  const item = { ...task('a', '2027-02-01'), milestone: false };
  expect(criticalPath([item])).toBeNull();
  const dated = { ...item, startDate: item.dueDate };
  expect(criticalPath([{ ...dated, dependsOn: ['hidden'] }])).toBeNull();
  expect(criticalPath([{ ...dated, dependsOn: ['a'] }])).toBeNull();
});

it('respects a Monday holiday, joins branches and protects fixed dates', () => {
  const tasks = [
    task('root', '2027-05-11'), task('left', '2027-05-12', ['root']),
    task('right', '2027-05-13', ['root']), task('join', '2027-05-14', ['left', 'right']),
    task('fixed', '2027-05-18', ['left'], true),
  ];
  const change = { taskId: 'root', dueDate: '2027-05-14' };
  const plan = planSchedule(tasks, change, () => true, 'DE');
  expect(plan.moves.map(m => m.to)).toEqual(['2027-05-14', '2027-05-18', '2027-05-18', '2027-05-19']);
  expect(plan.unresolved).toEqual(['fixed']);
  expect(planSchedule(tasks, change, () => true).moves[1]?.to).toBe('2027-05-15');
});

it('plans 500 linked tasks in either mode and stops at the last supported date', () => {
  const chain = Array.from({ length: 500 }, (_, i) => task(String(i), '2027-01-01', i ? [String(i - 1)] : []));
  for (const holiday of [undefined, 'none'] as const) {
    const plan = planSchedule(chain, { taskId: '0', dueDate: '2027-02-05' }, () => true, holiday);
    expect(plan.moves).toHaveLength(500);
    expect(plan.moves.at(-1)?.to).toBe(holiday ? '2029-01-04' : '2028-06-18');
  }
  expect(planSchedule(chain.slice(0, 2), { taskId: '0', dueDate: '9999-12-31' }, () => true, 'none').unresolved).toEqual(['1']);
});

describe('critical path in workspace working days', () => {
  const item = (id: string, startDate: string, due: string, after: string[] = [], milestone = false) =>
    ({ ...task(id, due, after), startDate, milestone });

  it('skips Whit Monday, counts both endpoints and distinguishes slack from milestone delay', () => {
    const tasks = [
      item('start', '2027-05-14', '2027-05-14'),
      item('long', '2027-05-14', '2027-05-18', ['start']),
      item('short', '2027-05-14', '2027-05-14', ['start']),
      item('finish', '2027-05-19', '2027-05-19', ['long', 'short'], true),
    ];
    const plan = criticalPath(tasks, 'DE')!;
    expect(plan.finish).toBe('2027-05-20');
    expect(plan.items[1]).toMatchObject({ days: 2, end: '2027-05-19', float: 0 });
    expect(plan.items[2]).toMatchObject({ days: 1, end: '2027-05-18', float: 1 });
    expect(plan.items[3]).toMatchObject({ reserve: -1 });
    expect(criticalPath(tasks, 'none')!.items[2]!.end).toBe('2027-05-17');
    expect(criticalPath(tasks)!.items[2]!.end).toBe('2027-05-15');
  });

  it('retains a weekend target, crosses New Year and rejects unrepresentable finishes', () => {
    const plan = criticalPath([item('target', '2026-12-26', '2026-12-26', [], true)], 'DE')!;
    expect(plan.items[0]).toMatchObject({ end: '2026-12-28', reserve: -1 });
    expect(criticalPath([item('turn', '2026-12-31', '2027-01-04')], 'DE')!.items[0]).toMatchObject({ days: 2, end: '2027-01-04' });
    expect(criticalPath([item('a', '9999-12-31', '9999-12-31'), item('b', '9999-12-31', '9999-12-31', ['a'])], 'none')).toBeNull();
  });

  it('agrees with the dependency planner for 500 single-day tasks', () => {
    const tasks = Array.from({ length: 500 }, (_, i) =>
      item(String(i), '2027-02-05', '2027-02-05', i ? [String(i - 1)] : []));
    for (const region of ['none', undefined] as const) {
      const plan = criticalPath(tasks, region)!;
      expect(plan.finish).toBe(region ? '2029-01-04' : '2028-06-18');
      expect(plan.items.every(i => i.float === 0)).toBe(true);
    }
  });
});

it('preserves working duration across a holiday weekend and agrees with the critical path', () => {
  const root = { ...task('root', '2027-05-13'), startDate: '2027-05-13', milestone: false };
  const child = { ...task('child', '2027-05-12', ['root']), startDate: '2027-05-11', milestone: false };
  const plan = planSchedule([root, child], { taskId: root.id, dueDate: root.dueDate! }, () => true, 'DE');
  expect(plan.moves[0]).toMatchObject({ startTo: '2027-05-14', to: '2027-05-18' });
  expect(criticalPath([root, child], 'DE')?.finish).toBe(plan.moves[0]!.to);
  const reverse = { ...child, startDate: '2027-05-14', dueDate: '2027-05-18' };
  const later = planSchedule([root, reverse], { taskId: root.id, dueDate: '2027-05-18' }, () => true, 'DE');
  expect(later.moves[1]).toMatchObject({ startTo: '2027-05-19', to: '2027-05-20' });
});
