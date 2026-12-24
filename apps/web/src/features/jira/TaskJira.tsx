import '../../i18n/deLazy.js';
import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, X } from 'lucide-react';
import type { TaskJiraDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Button, Input } from '../../ui/ui.js';

export const jiraKey = (taskId: string) => ['task-jira', taskId];
export function useTaskJira(taskId: string, on: boolean) {
  return useQuery({ queryKey: jiraKey(taskId), queryFn: () => api.get<TaskJiraDto>(`/api/tasks/${taskId}/jira`), enabled: on, retry: false, staleTime: 60_000 });
}
const tone = (c: string | null) =>
  c === 'done' ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/40 dark:text-emerald-100' : c === 'indeterminate' ? 'bg-sky-100 text-sky-900 dark:bg-sky-900/40 dark:text-sky-100' : 'bg-zinc-100 text-zinc-800 dark:bg-zinc-800 dark:text-zinc-100';

/** F10 (ADR 0293): Jira issues linked to the task, with status from Jira */
export function TaskJira({ taskId, data }: { taskId: string; data: TaskJiraDto }) {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  async function run(fn: () => Promise<TaskJiraDto>) {
    setBusy(true);
    try {
      queryClient.setQueryData(jiraKey(taskId), await fn());
      setKey('');
    } catch (x) {
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  function add(e: FormEvent) {
    e.preventDefault();
    if (key.trim()) void run(() => api.post<TaskJiraDto>(`/api/tasks/${taskId}/jira`, { opId: newOpId(), key: key.trim() }));
  }
  return (
    <div className="space-y-2" data-task-jira="">
      {data.items.length === 0 ? <p className="text-sm text-zinc-500">{t('jira.none')}</p> : (
        <ul className="space-y-1">
          {data.items.map((i) => (
            <li key={i.key} className="flex flex-wrap items-center gap-2 text-sm" data-jira-link={i.key}>
              <a href={i.url} target="_blank" rel="noreferrer noopener" className="inline-flex min-h-11 items-center gap-1 font-mono text-xs font-medium underline">{i.key}<ExternalLink className="size-3" aria-hidden /><span className="sr-only"> {t('jira.opens')}</span></a>
              <span className="min-w-0 flex-1 break-words">{i.summary ?? '—'}</span>
              {i.status && <span className={`rounded-full px-2 text-xs ${tone(i.category)}`}>{i.status}</span>}
              {i.stale && <span className="text-xs text-amber-700 dark:text-amber-300">{t('jira.stale')}</span>}
              {data.canEdit && <Button variant="ghost" busy={busy} aria-label={t('jira.remove', { key: i.key })} onClick={() => void run(() => api.del<TaskJiraDto>(`/api/tasks/${taskId}/jira/${encodeURIComponent(i.key)}`, { opId: newOpId() }))}><X className="size-4" aria-hidden /></Button>}
            </li>
          ))}
        </ul>
      )}
      {data.canEdit && (
        <form className="flex flex-wrap items-center gap-2" onSubmit={add}>
          <Input value={key} onChange={(e) => setKey(e.target.value)} placeholder={t('jira.placeholder')} aria-label={t('jira.add')} className="min-w-0 flex-1" data-jira-input="" />
          <Button type="submit" busy={busy} disabled={!key.trim()}>{t('jira.link')}</Button>
        </form>
      )}
    </div>
  );
}
