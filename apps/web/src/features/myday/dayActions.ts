import { addDays, weekday } from '@werft/domain';
import type { MyDayPrefs, MyTaskDto, TaskDto } from '@werft/contracts';
import { formatDue, t } from '../../i18n/index.js';
import { offerUndo, type UndoStep } from '../../platform/undo.js';
import { lastOp, setPinned, updateTask } from '../project/taskActions.js';
import { fieldRevert } from '../project/taskUndo.js';
import { saveDayPrefs } from './DayBlocks.js';

/**
 * 0.205.0 (ADR 0212): My day as a workplace – writing paths that bundle several existing paths. All via the
 * starting basket (setPinned, updateTask) and with checked way back (offerUndo).
 */

export type Reschedule = 'tomorrow' | 'monday' | 'none';

/** Monday of next week (on a Sunday: tomorrow) */
export const nextMonday = (now: string) => addDays(now, ((7 - weekday(now)) % 7) + 1);

const inFocusToday = (x: Pick<MyTaskDto, 'pinned' | 'pinnedFor'>, now: string) => x.pinned && (!x.pinnedFor || x.pinnedFor <= now);

/**
 * Move without opening: event to tomorrow / next Monday / no event. If the task is in focus today, the
 * pre-notation moves with it (otherwise it would remain in focus today).
 */
export function reschedule(x: MyTaskDto, to: Reschedule, now: string) {
  const day = to === 'tomorrow' ? addDays(now, 1) : to === 'monday' ? nextMonday(now) : null;
  const steps: UndoStep[] = [];
  if (x.dueDate !== day) {
    const done = updateTask(x, { dueDate: day }, { dueDate: day, ...(x.binding ? { binding: null } : {}) });
    done.catch(() => {});
    steps.push({ opId: lastOp(), done, revert: fieldRevert(x, { dueDate: day }) });
  }
  if (day && inFocusToday(x, now)) {
    const before = x.pinnedFor ?? null;
    const pin = setPinned(x, true, day);
    steps.push({ opId: pin.opId, done: pin.done, revert: async () => (await setPinned(x, true, before).done, null) });
  }
  const text = day ? t('myday.movedTo', { title: x.title, day: formatDue(day) }) : t('myday.dueCleared', { title: x.title });
  offerUndo(text, steps);
}

/** End of the day: mark everything that is still in focus today for tomorrow. Dates remain unchanged. */
export function focusToTomorrow(rows: MyTaskDto[], now: string) {
  const tomorrow = addDays(now, 1);
  const steps: UndoStep[] = rows.map((x) => {
    const before = x.pinnedFor ?? null;
    const pin = setPinned(x, true, tomorrow);
    return { opId: pin.opId, done: pin.done, revert: async () => (await setPinned(x, true, before).done, null) };
  });
  offerUndo(rows.length === 1 ? t('myday.closedDay1') : t('myday.closedDay', { n: rows.length }), steps);
}

/** Set or pick up “Now” (personal, cross-device via the settings of My Day) */
export function setCurrent(prefs: MyDayPrefs, x: Pick<TaskDto, 'id' | 'projectId'> | null, now: string) {
  void saveDayPrefs({ ...prefs, current: x ? { taskId: x.id, projectId: x.projectId, day: now } : null }, now);
}

/** Change grouping */
export function setGroupBy(prefs: MyDayPrefs, groupBy: 'date' | 'project', now: string) {
  void saveDayPrefs({ ...prefs, groupBy }, now);
}
