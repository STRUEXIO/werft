import { nextTaskRepeat,type Repeat } from '@werft/domain';
import { useWorkCalendar } from './workCalendar.js';
import { sameTaskValue } from './taskConflict.js';

/** Preview and server completion use the same calendar and recurrence engine. Loaded with task details only. */
export const useRepeatCalendar=useWorkCalendar;
export const nextDue=(task:{dueDate:string|null;repeat:Repeat|null},today:string,isHoliday?:(day:string)=>boolean)=>nextTaskRepeat(task,today,isHoliday)?.dueDate??null;

/** Limits/exceptions retain phase; a changed rhythm starts from the current nominal occurrence. */
export function editedRepeat(current:Repeat|null,next:Repeat):Repeat {
  const fields=['unit','interval','basis','weekdays','monthDays','monthWeek','monthEnd','months'] as const;
  if(current&&fields.every(field=>sameTaskValue(current[field],next[field])))return next;
  const {anchor:_anchor,cursor:_cursor,...rule}=next;
  if(current?.cursor&&current.unit===next.unit&&current.basis==='due'&&next.basis==='due'){
    const calendarDay=current.anchor&&!rule.monthDays&&!rule.monthWeek&&!rule.monthEnd&&(rule.unit==='month'||rule.unit==='year');
    return {...rule,...(calendarDay?{monthDays:[Number(current.anchor!.slice(8))]}:{}),anchor:current.cursor,cursor:current.cursor};
  }
  return rule;
}
