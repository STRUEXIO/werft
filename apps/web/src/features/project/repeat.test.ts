import { expect, it } from 'vitest';
import type { TaskDto } from '@werft/contracts';
import { repeatText } from './repeat.js';
import { nextDue } from './repeatSchedule.js';
import {editedRepeat} from './repeatSchedule.js';
import {nextTaskRepeat,type Repeat} from '@werft/domain';

it('previews skipped monthly occurrences with the same rule used by the server', () => {
  const task = { dueDate: '2026-12-16', repeat: { unit: 'month', interval: 1, basis: 'due', monthWeek: { weekday: 3, occurrence: 3 } } } as TaskDto;
  expect(nextDue(task, '2027-03-01')).toBe('2027-03-17');
  expect(nextDue(task, '2027-03-17')).toBe('2027-03-17');
  expect(nextDue(task, '2027-03-18')).toBe('2027-04-21');
  expect(repeatText(task.repeat!)).toContain('3.');
});

it('retains the original calendar phase when editing only limits or exceptions',()=>{
  const current:Repeat={unit:'month',interval:2,basis:'due',monthDays:[31],nonWorking:'next',anchor:'2026-12-31',cursor:'2027-02-28'};
  const repeat=editedRepeat(current,{...current,remaining:2,exceptions:['2027-04-30']});
  expect(repeat.anchor).toBe('2026-12-31');expect(repeat.cursor).toBe('2027-02-28');
  expect(nextTaskRepeat({dueDate:'2027-03-01',repeat},'2027-03-01')?.dueDate).toBe('2027-06-30');
});

it('starts a new interval from the current nominal month without losing a clipped 31st',()=>{
  const current:Repeat={unit:'month',interval:1,basis:'due',anchor:'2027-01-31',cursor:'2027-02-28'};
  const repeat=editedRepeat(current,{...current,interval:2});
  expect(repeat).toMatchObject({anchor:'2027-02-28',cursor:'2027-02-28',monthDays:[31]});
  expect(nextTaskRepeat({dueDate:'2027-02-28',repeat},'2027-02-28')?.dueDate).toBe('2027-04-30');
});
