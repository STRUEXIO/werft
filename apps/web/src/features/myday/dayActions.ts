import { addDays, weekday } from '@werft/domain';
import type { MyDayPrefs, MyTaskDto, TaskDto } from '@werft/contracts';
import { formatDue, t } from '../../i18n/index.js';
import { offerUndo, type UndoStep } from '../../platform/undo.js';
import { lastOp, setPinned, updateTask } from '../project/taskActions.js';
import { fieldRevert } from '../project/taskUndo.js';
import { saveDayPrefs } from './DayBlocks.js';

/**
 * 0.205.0 (ADR 0212): Mein Tag als Arbeitsplatz – Schreibwege, die mehrere vorhandene Wege bündeln. Alles über den
 * Ausgangskorb (setPinned, updateTask) und mit geprüftem Rückweg (offerUndo).
 */

export type Reschedule = 'tomorrow' | 'monday' | 'none';

/** Montag der kommenden Woche (an einem Sonntag: morgen) */
export const nextMonday = (now: string) => addDays(now, ((7 - weekday(now)) % 7) + 1);

const inFocusToday = (x: Pick<MyTaskDto, 'pinned' | 'pinnedFor'>, now: string) => x.pinned && (!x.pinnedFor || x.pinnedFor <= now);

/**
 * Verschieben ohne Öffnen: Termin auf morgen / nächsten Montag / ohne Termin. Steht die Aufgabe heute im Fokus, wandert
 * die Vormerkung mit (sonst bliebe sie heute im Fokus stehen). Ein Hinweis mit Rückgängig nimmt beides zurück.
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

/** Tagesabschluss: alles, was heute noch im Fokus steht, für morgen vormerken. Termine bleiben unverändert. */
export function focusToTomorrow(rows: MyTaskDto[], now: string) {
  const tomorrow = addDays(now, 1);
  const steps: UndoStep[] = rows.map((x) => {
    const before = x.pinnedFor ?? null;
    const pin = setPinned(x, true, tomorrow);
    return { opId: pin.opId, done: pin.done, revert: async () => (await setPinned(x, true, before).done, null) };
  });
  offerUndo(rows.length === 1 ? t('myday.closedDay1') : t('myday.closedDay', { n: rows.length }), steps);
}

/** „Jetzt dran“ setzen oder aufheben (persönlich, geräteübergreifend über die Einstellungen von Mein Tag) */
export function setCurrent(prefs: MyDayPrefs, x: Pick<TaskDto, 'id' | 'projectId'> | null, now: string) {
  void saveDayPrefs({ ...prefs, current: x ? { taskId: x.id, projectId: x.projectId, day: now } : null }, now);
}

/** Gruppierung umschalten */
export function setGroupBy(prefs: MyDayPrefs, groupBy: 'date' | 'project', now: string) {
  void saveDayPrefs({ ...prefs, groupBy }, now);
}
