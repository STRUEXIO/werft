import { loadedPanels } from '../../platform/loadedPanels.js';
import '../../i18n/deLazy.js';
import type { ProjectMemberDto, TaskDto } from '@werft/contracts';
import { useState, type FormEvent } from 'react';
import { t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { upsertTask } from '../../platform/realtime.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Field, Input, Notice, Select } from '../../ui/ui.js';
import { closeNextStep, type NextStepRequest } from './nextStep.js';

/**
 * ADR 0115: Draft for the next step – first “Finish and create” completes the initial task and creates the
 * follow-up task (one operation, origin “Next step to”). Cancel does not change anything. One opId per window:
 * Double click or resend after a network error does not create anything twice.
 */
export function NextStepDialog({ request, members }: { request: NextStepRequest; members: ProjectMemberDto[] }) {
  const { task } = request;
  const [opId, setOpId] = useState(() => newOpId());
  const [title, setTitle] = useState('');
  const [assignee, setAssignee] = useState(task.assigneeIds[0] ?? '');
  const [due, setDue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const people = members.filter((m) => m.role !== 'guest');
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ task: TaskDto; next: TaskDto }>(`/api/tasks/${task.id}/next-step`, { opId, expectedVersion: task.version, title: title.trim(), ...(assignee ? { assigneeIds: [assignee] } : {}), ...(due ? { dueDate: due } : {}) });
      upsertTask(task.projectId, r.task);
      upsertTask(task.projectId, r.next);
      toast(t('nextStep.done', { title: r.next.title }), { kind: 'success' });
      closeNextStep();
      request.onCreated?.(r.next);
    } catch (x) {
      // Conflict: someone has changed the task in the meantime – nothing happened; new attempt with new opId
      if (x instanceof ApiError && x.status === 409) setOpId(newOpId());
      setError(x instanceof ApiError ? (x.status === 409 ? t('nextStep.conflict') : x.message) : t('nextStep.offline'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet open onClose={closeNextStep} title={t('nextStep.title')}>
      <form onSubmit={(e) => void submit(e)} className="space-y-3" data-next-step="">
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('nextStep.from', { title: task.title })}</p>
        <Field label={t('nextStep.what')}>
          <Input required autoFocus value={title} maxLength={500} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t('nextStep.who')}>
            <Select value={assignee} onChange={(e) => setAssignee(e.target.value)}>
              <option value="">{t('nextStep.nobody')}</option>
              {people.map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('nextStep.due')}>
            <Input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
          </Field>
        </div>
        <p className="text-xs text-zinc-500">{t('nextStep.hint')}</p>
        {error && <Notice kind="error">{error}</Notice>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" busy={busy} disabled={!title.trim()}>
            {t('nextStep.submit')}
          </Button>
          <Button type="button" variant="ghost" onClick={closeNextStep}>
            {t('common.cancel')}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}

loadedPanels.add('NextStepDialog');
