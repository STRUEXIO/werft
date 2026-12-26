import { useState } from 'react';
import type { PublicShareDto, TaskShareScope } from '@werft/contracts';
import { api } from '../../platform/api.js';
import { t } from '../../i18n/index.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Notice } from '../../ui/ui.js';
import { SharedTask } from './SharedTask.js';

export const legacyTaskScope: TaskShareScope = { files: false, properties: false, people: false, comments: false, subtasks: false };
export const newTaskScope: TaskShareScope = { ...legacyTaskScope, files: true, properties: true };
export function TaskScopeControls({ projectId, taskId, value, onChange, disabled = false }: { projectId: string; taskId: string; value: TaskShareScope; onChange?: (v: TaskShareScope) => void; disabled?: boolean }) {
  const [preview, setPreview] = useState<PublicShareDto | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  async function showPreview() { setBusy(true); setError(''); try { setPreview(await api.post<PublicShareDto>(`/api/projects/${projectId}/shares/task-preview`, { targetId: taskId, taskScope: value })); } catch (e) { setError(e instanceof Error ? e.message : t('error.generic')); } finally { setBusy(false); } }
  return <div className="space-y-3" data-task-share-scope="">
    <fieldset disabled={disabled || !onChange} className="space-y-1"><legend className="mb-2 font-semibold">{t('share.task.scope')}</legend>
      <p className="mb-2 text-xs text-zinc-500">{t('share.task.base')}</p>
      {(['files', 'properties', 'subtasks', 'people', 'comments'] as const).map(key => <label key={key} className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" className="size-4 shrink-0" checked={value[key]} onChange={e => { setPreview(null); onChange?.({ ...value, [key]: e.target.checked }); }} />{t(`share.task.${key}`)}</label>)}
    </fieldset>
    <p className="text-xs text-zinc-500">{t('share.task.liveHint')}</p>
    <Button variant="secondary" busy={busy} onClick={() => void showPreview()}>{t('share.task.preview')}</Button>
    {error && <Notice kind="error">{error}</Notice>}
    {preview?.task && <Sheet open title={t('share.task.preview')} onClose={() => setPreview(null)}><p className="mb-1 text-xs text-zinc-500">{preview.project}</p><h2 className="mb-4 break-words text-xl font-semibold">{preview.title}</h2><div className="mb-4 rounded-xl border border-zinc-200 p-3 text-sm dark:border-zinc-800" data-task-share-effective-rights=""><h3 className="font-medium">{t('share.task.effectiveRights')}</h3><dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2"><dt>{t('share.task.effectiveTask')}</dt><dd>{t('share.task.effectiveTaskValue')}</dd><dt>{t('share.task.effectiveFiles')}</dt><dd>{t('share.task.effectiveFilesValue', { count: preview.task.files?.length ?? 0 })}</dd><dt>{t('share.task.effectiveLinked')}</dt><dd>{t('share.task.effectiveLinkedValue')}</dd></dl></div><SharedTask task={preview.task} /></Sheet>}
  </div>;
}
