import { useRef, useState } from 'react';
import type { ProjectMemberDto, TaskDto } from '@werft/contracts';
import { TASK_TITLE_MAX } from '@werft/domain';
import { t } from '../../i18n/index.js';
import { drafts, useDraftText } from '../../platform/drafts.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Field, Input, Notice, Select } from '../../ui/ui.js';
import { createDependencyTask } from './taskActions.js';

/** Creation stays atomic; the regular task window takes over after confirmation. */
export function NewDependencyTask({ task, direction, members, onCancel, onCreated }: {
  task: TaskDto; direction: 'before' | 'after'; members: ProjectMemberDto[];
  onCancel: () => void; onCreated: (task: TaskDto) => void;
}) {
  const key = `graph.new.${task.id}.${direction}`;
  const [title, setTitle] = useDraftText(key);
  const [description, setDescription] = useDraftText(`${key}.description`);
  const [due, setDue] = useDraftText(`${key}.due`);
  const [assignee, setAssignee] = useDraftText(`${key}.assignee`);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const submitting = useRef(false);
  return <Sheet open title={t(direction === 'before' ? 'graph.newBefore' : 'graph.newAfter', { title: task.title })} onClose={() => { if (!submitting.current) onCancel(); }}>
    <form className="space-y-4" data-graph-new-task="" onSubmit={async e => {
      e.preventDefault();
      if (!title.trim() || submitting.current) return;
      submitting.current = true; setBusy(true); setError('');
      try {
        const result = await createDependencyTask(task, title.trim(), direction, key, {
          description: description || undefined, dueDate: due || undefined, assigneeIds: assignee ? [assignee] : undefined,
        });
        for (const suffix of ['', '.description', '.due', '.assignee']) drafts.clear(key + suffix);
        onCreated(result.created);
      } catch (x) { setError(x instanceof Error ? x.message : t('error.generic')); }
      finally { submitting.current = false; setBusy(false); }
    }}>
      <p className="text-sm text-zinc-500">{t('graph.newHint')}</p>
      <Field label={t('graph.taskTitle')}><Input autoFocus required disabled={busy} maxLength={TASK_TITLE_MAX} value={title} onChange={e => setTitle(e.target.value)} /></Field>
      <Field label={t('graph.description')}><textarea className="min-h-32 w-full rounded-lg border border-zinc-300 bg-white p-3 text-sm dark:border-zinc-700 dark:bg-zinc-900" disabled={busy} maxLength={100_000} value={description} onChange={e => setDescription(e.target.value)} /></Field>
      <Field label={t('fileTask.due')}><Input type="date" min="1900-01-01" max="2999-12-31" disabled={busy} value={due} onChange={e => setDue(e.target.value)} /></Field>
      <Field label={t('fileTask.assignee')}><Select className="w-full" disabled={busy} value={assignee} onChange={e => setAssignee(e.target.value)}>
        <option value="">{t('fileTask.nobody')}</option>
        {members.map(m => <option key={m.userId} value={m.userId}>{m.name}</option>)}
      </Select></Field>
      {error && <Notice kind="error">{error}</Notice>}
      <div className="flex flex-wrap gap-2"><Button variant="primary" type="submit" busy={busy}>{t('graph.createLinked')}</Button><Button disabled={busy} onClick={onCancel}>{t('common.cancel')}</Button></div>
    </form>
  </Sheet>;
}
