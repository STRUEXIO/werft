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
