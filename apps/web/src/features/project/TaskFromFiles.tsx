import { FileDrop } from '../../ui/FileDrop.js';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Paperclip, X } from 'lucide-react';
import { TASK_TITLE_MAX } from '@werft/domain';
import type { ProjectMemberDto, SectionDto, TaskListDto, TaskStatusDto } from '@werft/contracts';
import '../../i18n/deLazy.js';
import { t } from '../../i18n/index.js';
import { upload } from '../../platform/uploads.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Field, Input, Notice, Select } from '../../ui/ui.js';
import { createTask } from './taskActions.js';
import { listName } from './structureActions.js';
import type { DetailOpen } from './Pickers.js';
import type { FileTaskTarget } from './TaskFileDrop.js';

/** Eine ausdrückliche Anlage; Anhänge erst nach der bestätigten Aufgabe senden. */
export function TaskFromFiles({ projectId, initial, lists, sections, statuses, members, canEdit, onClose, onOpen }: {
  projectId: string; initial: { files: File[]; target: FileTaskTarget }; lists: TaskListDto[];
  sections: SectionDto[]; members: ProjectMemberDto[]; canEdit: boolean; onClose: () => void; onOpen: DetailOpen;
  statuses?: TaskStatusDto[];
}) {
  const [files, setFiles] = useState(initial.files);
  const [title, setTitle] = useState(() => initial.files.length === 1 ? initial.files[0]!.name.replace(/\.[^.]+$/, '').slice(0, TASK_TITLE_MAX) : '');
  const [target, setTarget] = useState(initial.target);
  const [due, setDue] = useState('');
  const [assignee, setAssignee] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);
  const list = lists.find(l => l.id === target.listId);
  const allStatuses = statuses;
  statuses = statuses?.filter(s => (s.listId ?? null) === (list?.ownWorkflow ? list.id : null));
  const inList = sections.filter(s => s.listId === target.listId);
  const validSection = !target.sectionId || inList.some(s => s.id === target.sectionId);
  const status = statuses?.find(s => s.id === target.statusId);
  const validStatus = !statuses || !!status;
  const eligible = members.filter(m => m.role !== 'guest');

  useEffect(() => {
    if (!files.length) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [files.length]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (submitting.current || !canEdit || !list || !validSection || !validStatus || !title.trim() || !files.length) return;
    submitting.current = true; setBusy(true); setError(null);
    try {
      const task = await createTask(projectId, list.id, title.trim(), {
        sectionId: target.sectionId, dueDate: due || undefined,
        statusId: status?.id, completed: status?.category === 'done',
        assigneeIds: assignee && eligible.some(m => m.userId === assignee) ? [assignee] : undefined,
      });
      upload(projectId, task.id, files);
      onClose();
      onOpen(task.id, 'uebersicht');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('task.failed'));
      submitting.current = false; setBusy(false);
    }
  }

  return <Sheet open title={t('fileTask.title')} onClose={() => { if (!submitting.current) onClose(); }}>
    <form onSubmit={submit} className="space-y-4" data-task-from-files=""
      onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = busy ? 'none' : 'copy'; } }}
      onDrop={e => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault(); e.stopPropagation();
        if (!busy) { const more = Array.from(e.dataTransfer.files); setFiles(old => [...old, ...more]); }
      }}>
      <p className="text-sm text-zinc-500">{t('fileTask.hint')}</p>
      <Field label={t('fileTask.name')}><Input autoFocus required maxLength={TASK_TITLE_MAX} value={title} disabled={busy} onFocus={e => e.target.select()} onChange={e => setTitle(e.target.value)} /></Field>
      {statuses && <Field label={t('fileTask.status')}><Select aria-label={t('fileTask.status')} className="w-full" value={target.statusId ?? ''} disabled={busy} onChange={e => setTarget(old => ({ ...old, statusId: e.target.value }))}>
        {!status && <option value={target.statusId ?? ''}>{t('fileTask.missingStatus')}</option>}
        {statuses.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
      </Select></Field>}
      <Field label={t('fileTask.list')}><Select aria-label={t('fileTask.list')} className="w-full" value={target.listId} disabled={busy} onChange={e => { const next = lists.find(l => l.id === e.target.value); const choices = allStatuses?.filter(s => (s.listId ?? null) === (next?.ownWorkflow ? next.id : null)); setTarget(old => ({ ...old, listId: e.target.value, sectionId: null, statusId: (choices?.find(s => s.id === old.statusId) ?? choices?.find(s => s.category !== 'done') ?? choices?.[0])?.id })); }}>
        {!list && <option value={target.listId}>{t('fileTask.missingList')}</option>}
        {lists.map(l => <option key={l.id} value={l.id}>{listName(l)}</option>)}
      </Select></Field>
      {(inList.length > 0 || !validSection) && <Field label={t('fileTask.section')}><Select aria-label={t('fileTask.section')} className="w-full" value={target.sectionId ?? ''} disabled={busy} onChange={e => setTarget(old => ({ ...old, sectionId: e.target.value || null }))}>
        <option value="">{t('fileTask.noSection')}</option>
        {!validSection && <option value={target.sectionId!}>{t('fileTask.missingSection')}</option>}
        {inList.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
      </Select></Field>}
      <details><summary className="min-h-11 cursor-pointer py-3 text-sm">{t('fileTask.more')}</summary><div className="space-y-3">
        <Field label={t('fileTask.due')}><Input type="date" value={due} disabled={busy} min="1900-01-01" max="2999-12-31" onChange={e => setDue(e.target.value)} /></Field>
        <Field label={t('fileTask.assignee')}><Select aria-label={t('fileTask.assignee')} className="w-full" value={assignee} disabled={busy} onChange={e => setAssignee(e.target.value)}>
          <option value="">{t('fileTask.nobody')}</option>
          {eligible.map(m => <option key={m.userId} value={m.userId}>{m.name}</option>)}
        </Select></Field>
      </div></details>
      <section aria-label={t('fileTask.files')} className="space-y-2">
        <h2 className="text-sm font-medium">{t('fileTask.files')} ({files.length})</h2>
        <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">{files.map((file, i) => <li key={i} className="flex min-h-11 items-center gap-2">
          <Paperclip className="size-4 shrink-0 text-zinc-500" aria-hidden /><span className="min-w-0 flex-1 truncate text-sm" title={file.name}>{file.name}</span>
          <Button type="button" variant="ghost" disabled={busy} aria-label={t('fileTask.remove', { name: file.name })} onClick={() => setFiles(old => old.filter((_, index) => index !== i))}><X className="size-4" aria-hidden /></Button>
        </li>)}</ul>
        <FileDrop label={t('fileTask.addFiles')} multiple compact disabled={busy} onFiles={more => setFiles(old => [...old, ...more])} />
      </section>
      {error && <Notice kind="error">{error}</Notice>}
      {!canEdit && <Notice>{t('fileTask.readonly')}</Notice>}
      {busy && <p role="status" className="text-sm text-zinc-500">{t('fileTask.wait')}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>{t('common.cancel')}</Button>
        <Button type="submit" variant="primary" busy={busy} disabled={!canEdit || !list || !validSection || !validStatus || !title.trim() || !files.length}>{t('fileTask.create')}</Button>
      </div>
    </form>
  </Sheet>;
}
