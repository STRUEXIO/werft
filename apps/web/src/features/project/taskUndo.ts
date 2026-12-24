import type { TaskDto, UpdateTaskInput } from '@werft/contracts';
import '../../i18n/deLazy.js';
import { formatDue, t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { upsertTask } from '../../platform/realtime.js';
import { notifySaved } from '../../platform/saved.js';
import { offerUndo, type Revert } from '../../platform/undo.js';
import { crossingOk } from '../areas/privateCrossing.js';
import { boardMove, changeAssignees, fresh, lastOp, moveTask, updateTask } from './taskActions.js';

/**
 * Briefing „Arbeitsfreude“ Etappe B (AF11/AF12): Änderungen mit Rückmeldung in Worten und „Rückgängig“ als geprüfte
 * Gegenoperation. Nachgeladen (Startpaket): Ansichten, die es brauchen, laden es ohnehin bei Bedarf; die Liste lädt
 * es im Leerlauf vor.
 */

type Patch = UpdateTaskInput['patch'];
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** DTO-Feld zu einem Patch-Schlüssel */
const fieldOf = (k: string): keyof TaskDto => (k === 'completed' ? 'completedAt' : (k as keyof TaskDto));
const valueOf = (task: TaskDto, k: string): unknown => (k === 'completed' ? !!task.completedAt : task[fieldOf(k)]);


/**
 * Rückweg für Feldänderungen: nur Felder zurücksetzen, die noch den Wert MEINER Änderung haben. Hat inzwischen
 * jemand anderes dasselbe Feld geändert, bleibt dessen Stand – die Rückmeldung erklärt es.
 */
export function fieldRevert(before: TaskDto, patch: Patch): Revert {
  return async () => {
    const now = await fresh(before);
    const back: Record<string, unknown> = {};
    const fields: Partial<TaskDto> = {};
    let skipped = 0;
    for (const [k, mine] of Object.entries(patch)) {
      if (!same(valueOf(now, k), mine)) {
        skipped++;
        continue;
      }
      back[k] = valueOf(before, k);
      Object.assign(fields, { [fieldOf(k)]: before[fieldOf(k)] });
      if (k === 'statusId' || k === 'completed') Object.assign(fields, { statusId: before.statusId, completedAt: before.completedAt });
    }
    if (!Object.keys(back).length) return t('undo.changedMeanwhile', { title: now.title });
    await updateTask(now, back as Patch, fields);
    return skipped ? t('undo.changedMeanwhile', { title: now.title }) : null;
  };
}

/** Was eine Änderung bewirkt – in Worten (AF11) */
function describe(task: TaskDto, patch: Patch, label?: string): string {
  const p = patch as Record<string, unknown>;
  if ('startDate' in p) return t('feedback.dates', { title: task.title });
  if ('dueDate' in p) return p.dueDate ? t('feedback.due', { date: formatDue(p.dueDate as string) }) : t('feedback.dueCleared');
  if ('priority' in p) return p.priority ? t('feedback.priority', { name: t(`priority.${p.priority as 1 | 2 | 3 | 4}`) }) : t('feedback.priorityCleared');
  if ('statusId' in p && label) return t('feedback.status', { name: label });
  return t('feedback.changed', { title: task.title });
}

/**
 * Ändern mit Rückmeldung und Rückgängig (Pickers, Tabelle, Board, Kalender, Zeitachse). `label` benennt den neuen
 * Wert, wo er sich nicht aus dem Patch ergibt (Status).
 */
export function changeTask(task: TaskDto, patch: Patch, fields: Partial<TaskDto>, label?: string, text?: string): Promise<TaskDto> {
  // ADR 0114: von Hand geänderte Fälligkeit löst die Terminbindung – die Rückmeldung sagt es, Rückgängig bindet wieder
  const b = task.binding;
  const releases = !!b && 'dueDate' in patch && patch.dueDate !== task.dueDate;
  const done = updateTask(task, patch, releases ? { ...fields, binding: null } : fields);
  const opId = lastOp();
  const revert = fieldRevert(task, patch);
  const msg = text ?? describe(task, patch, label);
  offerUndo(releases ? `${msg} ${t('binding.released')}` : msg, [
    {
      opId,
      done,
      revert: releases
        ? async () => {
            const r = await revert();
            const now = await fresh(task);
            upsertTask(task.projectId, await api.put<TaskDto>(`/api/tasks/${task.id}/binding`, { opId: newOpId(), expectedVersion: now.version, eventId: b!.eventId, offset: b!.offset, unit: b!.unit }));
            return r;
          }
        : revert,
    },
  ]);
  done.then((r) => r && notifySaved(task.id, Object.keys(patch).map((k) => (k === 'completed' ? 'completedAt' : k))), () => {});
  return done;
}

/** Mehrere Aufgaben auf einmal (Auswahlleiste): eine Rückmeldung, ein Rückgängig für alle */
export function changeTasks(tasks: TaskDto[], patch: Patch, fields: Partial<TaskDto>, text: string): void {
  const steps = tasks.map((task) => {
    const done = updateTask(task, patch, fields);
    done.catch(() => {});
    return { opId: lastOp(), done, revert: fieldRevert(task, patch) };
  });
  if (steps.length) offerUndo(text, steps);
}

/** Zuständige mit Rückmeldung; der Rückweg ist das umgekehrte Delta, nur soweit noch zutreffend */
export function changeAssigneesUndoable(task: TaskDto, add: string[], remove: string[], text: string): void {
  const done = changeAssignees(task, add, remove);
  const opId = lastOp();
  done.then(() => notifySaved(task.id, ['assigneeIds']), () => {});
  offerUndo(text, [
    {
      opId,
      done,
      revert: async () => {
        const now = await fresh(task);
        const back = { add: remove.filter((x) => !now.assigneeIds.includes(x)), remove: add.filter((x) => now.assigneeIds.includes(x)) };
        const conflict = back.add.length < remove.length || back.remove.length < add.length;
        if (back.add.length || back.remove.length) await changeAssignees(now, back.add, back.remove);
        return conflict ? t('undo.changedMeanwhile', { title: now.title }) : null;
      },
    },
  ]);
}

/**
 * Verschieben mit Rückweg: vorherige Liste/Abschnitt und Nachbarn merken. Rückgängig nur, solange die Aufgabe noch
 * dort steht, wohin ich sie gebracht habe; ein verschwundener Nachbar führt ans Ende des früheren Abschnitts.
 */
export function moveTaskUndoable(task: TaskDto, listId: string, prev: TaskDto | null, next: TaskDto | null, sectionId: string | null | undefined, before: { prevId: string | null; nextId: string | null }, text: string): void {
  // ADR 0210: über die Grenze des privaten Bereichs erst nach Rückfrage
  if (listId !== task.listId) {
    void crossingOk(task.projectId, [task.listId], listId).then((ok) => ok && moveNow(task, listId, prev, next, sectionId, before, text));
    return;
  }
  moveNow(task, listId, prev, next, sectionId, before, text);
}

function moveNow(task: TaskDto, listId: string, prev: TaskDto | null, next: TaskDto | null, sectionId: string | null | undefined, before: { prevId: string | null; nextId: string | null }, text: string): void {
  const done = moveTask(task, listId, prev, next, sectionId);
  const opId = lastOp();
  const target = sectionId !== undefined ? sectionId : listId === task.listId ? task.sectionId : null;
  offerUndo(text, [
    {
      opId,
      done,
      revert: async () => {
        const now = await fresh(task);
        if (now.listId !== listId || now.sectionId !== target) return t('undo.movedMeanwhile', { title: now.title });
        const body = { opId: newOpId(), expectedVersion: now.version, listId: task.listId, sectionId: task.sectionId };
        const tryMove = (anchor: object) => api.post<TaskDto>(`/api/tasks/${task.id}/move`, { ...body, ...anchor });
        let r: TaskDto;
        try {
          r = await tryMove(before.prevId ? { afterId: before.prevId } : before.nextId ? { beforeId: before.nextId } : {});
        } catch (err) {
          if (!(err instanceof ApiError) || err.status >= 500 || err.code === 'version_conflict') throw err;
          r = await tryMove({ ...body, opId: newOpId() });
        }
        upsertTask(task.projectId, r);
        return null;
      },
    },
  ]);
}


/**
 * ADR 0172: Ablegen im Board mit Rückweg. Rückgängig ist ein neuer, geprüfter Vorgang zurück in die frühere Spalte
 * zwischen die früheren Nachbarn – nur solange die Karte noch dort steht, wohin ich sie gebracht habe.
 */
export function boardMoveUndoable(
  task: TaskDto,
  status: { id: string; name: string; category: string },
  above: TaskDto | null,
  below: TaskDto | null,
  before: { status: { id: string; category: string }; above: TaskDto | null; below: TaskDto | null },
): Promise<TaskDto> {
  const done = boardMove(task, status, above, below);
  const opId = lastOp();
  const changed = status.id !== task.statusId;
  offerUndo(changed ? describe(task, { statusId: status.id }, status.name) : t('feedback.boardMoved', { title: task.title }), [
    {
      opId,
      done,
      revert: async () => {
        const now = await fresh(task);
        if (now.statusId !== status.id) return t('undo.movedMeanwhile', { title: now.title });
        upsertTask(task.projectId, await boardMove(now, before.status, before.above, before.below));
        return null;
      },
    },
  ]);
  done.then((r) => r && changed && notifySaved(task.id, ['statusId']), () => {});
  return done;
}
