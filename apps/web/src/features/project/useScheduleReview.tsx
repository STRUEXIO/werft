import { useRef, useState } from 'react';
import { addDays } from '@werft/domain';
import type { TaskDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { Button, Notice } from '../../ui/ui.js';
import { changeTask } from './taskUndo.js';

export type DateChange = { startDate: string | null; dueDate: string | null };
type SchedulePreview = { signature: string; moves: { taskId: string }[]; impacts: { taskId: string; title: string; from: string | null; to: string | null; startFrom: string | null; startTo: string | null; bufferBefore: number | null; bufferAfter: number | null }[]; conflicts: { taskId: string; predecessorId: string; title: string; predecessorTitle: string }[]; unresolved: string[] };

/** Review every project-wide date change before writing affected successors. */
export function useScheduleReview(projectId: string) {
  const [review, setReview] = useState<{ task: TaskDto; next: DateChange; data: SchedulePreview } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastOperation, setLastOperation] = useState<string | null>(null);
  const preview = useRef<{ id: string; day: string } | null>(null);
  const shift = (task: TaskDto, days: number) => {
    if (!task.dueDate) return;
    if (preview.current?.id === task.id) {
      preview.current.day = addDays(preview.current.day, days);
      return;
    }
    void request(task, { startDate: task.startDate, dueDate: addDays(task.dueDate, days) });
  };
  const busyRef = useRef(false);
  const reviewOpen = useRef(false);
  const queued = useRef<{ task: TaskDto; next: DateChange } | null>(null);
  const saveSingle = async (task: TaskDto, next: DateChange) => {
    const patch = { dueDate: next.dueDate, ...(next.startDate !== task.startDate ? { startDate: next.startDate } : {}) };
    await changeTask(task, patch, next.dueDate ? patch : { ...patch, dueTime: null });
  };
  const request = async (task: TaskDto, next: DateChange): Promise<boolean> => {
    if (reviewOpen.current || (next.dueDate === task.dueDate && next.startDate === task.startDate)) return false;
    if (busyRef.current) { queued.current = { task, next }; return false; }
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      if (!next.dueDate) { await saveSingle(task, next); return true; }
      const startDate = next.startDate && next.startDate !== task.startDate ? next.startDate : undefined;
      // Combine relative keyboard steps and review only the final destination.
      const target = { id: task.id, day: next.dueDate };
      preview.current = target;
      let data: SchedulePreview;
      do {
        next = { ...next, dueDate: target.day };
        if (next.dueDate === task.dueDate && next.startDate === task.startDate) return false;
        data = await api.post<SchedulePreview>(`/api/projects/${projectId}/schedule/preview`, { taskId: task.id, dueDate: next.dueDate, startDate });
      } while (target.day !== next.dueDate);
      preview.current = null;
      if (data.impacts.length === 1 && data.conflicts.length === 0 && data.unresolved.length === 0) {
        await saveSingle(task, next);
        return true;
      }
      queued.current = null;
      reviewOpen.current = true;
      setReview({ task, next, data });
      return false;
    } catch (reason) {
      if (preview.current) next = { ...next, dueDate: preview.current.day };
      preview.current = null;
      if (reason instanceof ApiError && reason.status === 403) {
        try { await saveSingle(task, next); return true; }
        catch (saveError) { setError(saveError instanceof Error ? saveError.message : t('error.generic')); }
      } else setError(reason instanceof Error ? reason.message : t('error.generic'));
      return false;
    } finally {
      preview.current = null;
      busyRef.current = false;
      setBusy(false);
      if (!reviewOpen.current && queued.current) {
        const pending = queued.current;
        queued.current = null;
        void api.get<TaskDto>(`/api/tasks/${pending.task.id}`).then(current => request(current, pending.next)).catch(reason => setError(reason instanceof Error ? reason.message : t('error.generic')));
      }
    }
  };
  const onlyTask = async () => {
    if (!review) return;
    setBusy(true);
    try { await saveSingle(review.task, review.next); reviewOpen.current = false; setReview(null); }
    catch (reason) { setError(reason instanceof Error ? reason.message : t('error.generic')); }
    finally { setBusy(false); }
  };
  const apply = async () => {
    if (!review) return;
    setBusy(true);
    setError(null);
    const opId = newOpId();
    try {
      await api.post(`/api/projects/${projectId}/schedule/apply`, { taskId: review.task.id, dueDate: review.next.dueDate, startDate: review.next.startDate && review.next.startDate !== review.task.startDate ? review.next.startDate : undefined, signature: review.data.signature, opId });
      setLastOperation(opId);
      reviewOpen.current = false;
      setReview(null);
      await queryClient.invalidateQueries({ queryKey: ['p', projectId] });
    } catch (reason) { setError(reason instanceof Error ? reason.message : t('error.generic')); }
    finally { setBusy(false); }
  };
  const undo = async () => {
    if (!lastOperation) return;
    setBusy(true);
    try {
      await api.post(`/api/projects/${projectId}/schedule/undo`, { operationId: lastOperation, opId: newOpId() });
      setLastOperation(null);
      await queryClient.invalidateQueries({ queryKey: ['p', projectId] });
    } catch (reason) { setError(reason instanceof Error ? reason.message : t('error.generic')); }
    finally { setBusy(false); }
  };
  const panel = <>
    {busy && <p className="text-sm text-zinc-500">{t('schedule.checking')}</p>}
    {error && <Notice kind="error">{error}</Notice>}
    {review && <Notice>
      <p className="font-medium">{t('schedule.preview', { count: review.data.moves.length })}</p>
      <ul className="max-h-48 overflow-auto text-sm">{review.data.impacts.slice(0, 20).map(impact => <li key={impact.taskId}>{impact.title}: {impact.from ?? '–'} → {impact.to ?? '–'} {impact.startFrom && impact.startTo && impact.startFrom !== impact.startTo && <span> · {t('schedule.start', { before: impact.startFrom, after: impact.startTo })}</span>}{impact.bufferBefore !== null && impact.bufferAfter !== null && <span className="text-zinc-500"> · {t('schedule.buffer', { before: impact.bufferBefore, after: impact.bufferAfter })}</span>}</li>)}</ul>
      {review.data.impacts.length > 20 && <p className="text-sm">{t('schedule.more', { count: review.data.impacts.length - 20 })}</p>}
      {(review.data.conflicts.length > 0 || review.data.unresolved.length > 0) && <p className="text-sm text-amber-700 dark:text-amber-400">{t('schedule.blocked', { count: review.data.conflicts.length + review.data.unresolved.length })}</p>}
      {review.data.conflicts.length > 0 && <ul className="text-sm text-amber-700 dark:text-amber-400">{review.data.conflicts.slice(0, 10).map(conflict => <li key={`${conflict.taskId}:${conflict.predecessorId}`}>{t('schedule.conflictDetail', { task: conflict.title, predecessor: conflict.predecessorTitle })}</li>)}</ul>}
      <div className="flex flex-wrap gap-2">
        <Button variant="ghost" onClick={() => void onlyTask()} disabled={busy}>{t('schedule.onlyTask')}</Button>
        {review.data.moves.length > 0 && review.data.conflicts.length === 0 && review.data.unresolved.length === 0 && <Button onClick={() => void apply()} disabled={busy}>{t('schedule.apply')}</Button>}
        <Button variant="ghost" onClick={() => { reviewOpen.current = false; setReview(null); }} disabled={busy}>{t('common.cancel')}</Button>
      </div>
    </Notice>}
    {lastOperation && <Button variant="ghost" onClick={() => void undo()} disabled={busy}>{t('schedule.undo')}</Button>}
  </>;
  return { request, shift, panel, busy, active: !!review };
}
