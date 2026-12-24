import '../../i18n/deLazy.js';
import { useEffect, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { TaskEffortDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Button, Field, Input } from '../../ui/ui.js';
import { parseDuration } from '../time/timeShared.js';
import { hoursOf } from './CapacityView.js';

export const effortKey = (taskId: string) => ['task-effort', taskId];
/** F11 (ADR 0289): is capacity planning on for this task's workspace? (guests and failures: no) */
export function useTaskEffort(taskId: string, on: boolean) {
  return useQuery({ queryKey: effortKey(taskId), queryFn: () => api.get<TaskEffortDto>(`/api/tasks/${taskId}/effort`), enabled: on, retry: false, staleTime: 30_000 });
}

/** Planned effort of a task – split among the assignees or in full for each */
export function TaskEffort({ taskId, data, assignees }: { taskId: string; data: TaskEffortDto; assignees: number }) {
  const [text, setText] = useState(data.minutes ? String(data.minutes / 60).replace('.', ',') : '');
  const [full, setFull] = useState(data.full);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setText(data.minutes ? String(data.minutes / 60).replace('.', ',') : ''); setFull(data.full); }, [data.minutes, data.full]);
  async function save(minutes: number | null, f: boolean) {
    setBusy(true);
    try {
      const r = await api.put<TaskEffortDto>(`/api/tasks/${taskId}/effort`, { opId: newOpId(), minutes, full: f });
      queryClient.setQueryData(effortKey(taskId), r);
      void queryClient.invalidateQueries({ queryKey: ['capacity'] });
    } catch (x) {
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) return void save(null, false);
    const m = parseDuration(text);
    if (!m || m > 100000) return void toast(t('effort.invalid'), { kind: 'error' });
    void save(m, full);
  }
  const share = data.minutes && assignees > 1 ? (data.full ? data.minutes : Math.round(data.minutes / assignees)) : null;
  if (!data.canEdit)
    return (
      <p className="text-sm" data-task-effort="">
        {data.minutes ? t('effort.readonly', { h: hoursOf(data.minutes) }) : t('effort.none')}
        {share !== null && <span className="text-zinc-500"> · {t('effort.each', { h: hoursOf(share) })}</span>}
      </p>
    );
  return (
    <form className="space-y-2" onSubmit={submit} data-task-effort="">
      <div className="flex flex-wrap items-end gap-2">
        <Field label={t('effort.label')} hint={t('effort.hint')}>
          <Input value={text} onChange={(e) => setText(e.target.value)} inputMode="decimal" placeholder={t('effort.placeholder')} className="w-32" data-effort-input="" />
        </Field>
        <Button type="submit" busy={busy}>{t('effort.save')}</Button>
      </div>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" className="size-4" checked={full} onChange={(e) => { setFull(e.target.checked); if (data.minutes) void save(data.minutes, e.target.checked); }} data-effort-full="" />
        {t('effort.full')}
      </label>
      {share !== null && <p className="text-xs text-zinc-500">{t('effort.each', { h: hoursOf(share) })}</p>}
    </form>
  );
}
