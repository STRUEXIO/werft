import { chatProvider } from './chatProvider.js';
import { useState } from 'react';
import { TASK_TITLE_MAX } from '@werft/domain';
import type { AgentChatDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { newOpId } from '../../platform/api.js';
import { useProjectSnapshot } from '../../platform/queries.js';
import { rightsOf } from '../../platform/rights.js';
import { outbox } from '../../platform/sync.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Field, Input, Select } from '../../ui/ui.js';

type Props = {
  projectId: string;
  agent: AgentChatDto['agents'][number];
  message: AgentChatDto['messages'][number];
  refresh: () => void;
};

export function AgentChatTask(props: Props) {
  const { message, projectId, agent } = props;
  const [open, show] = useState(false);
  const [created, save] = useState('');
  const id = message.createdTask ? message.taskId : created;
  if (id) return <a className="text-sm underline" href={'/p/' + projectId + '?aufgabe=' + id}>{t('agents.chatOpenTask')}</a>;
  if (message.createdTask) return <small>{t('agents.chatMissingTask')}</small>;
  return (
    <>
      <Button type="button" variant="ghost" onClick={() => show(true)}>{t('agents.chatTask')}</Button>
      {open && <TaskForm key={agent.ruleRevision ?? 'manual'} {...props} close={() => show(false)}
        done={taskId => { save(taskId); show(false); props.refresh(); }} />}
    </>
  );
}

function TaskForm({ projectId, agent, message, done, close }: Props & { done: (id: string) => void; close: () => void }) {
  const snapshot = useProjectSnapshot(projectId, true);
  const [title, setTitle] = useState('');
  const [description, edit] = useState(message.answer ?? '');
  const [listId, select] = useState('');
  const [confirmed, confirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState(false);
  const project = snapshot.data?.project;
  const lists = snapshot.data?.lists ?? [];
  const list = listId ? lists.find(l => l.id === listId) : lists[0];
  const automatic = agent.startOnAssign;
  const blocked = automatic && (!agent.online || agent.remaining === 0);
  const canEdit = project && rightsOf(project).edit && project.role !== 'guest';
  const disabled = !canEdit || snapshot.isError || !list || !title.trim() || busy || blocked || (automatic && !confirmed);
  async function submit() {
    if (disabled || !list) return;
    setBusy(true);
    fail(false);
    try {
      const opId = newOpId();
      const result = await outbox.enqueue<{ taskId: string }>({
        opId, projectId, kind: 'agent.chat.task', method: 'POST', url: '/api/projects/' + projectId + '/agents/chat/task',
        body: { opId, messageId: message.id, agentId: agent.id, listId: list.id, areaId: list.areaId,
          title: title.trim(), description: description.trim(), startOnAssign: automatic,
          ruleRevision: agent.ruleRevision, allowCodex: automatic && confirmed && agent.provider === undefined,
          target: automatic && confirmed ? agent.provider?.target : undefined },
      });
      done(result.taskId);
    } catch { fail(true); }
    finally { setBusy(false); }
  }
  return (
    <Sheet open title={t('agents.chatTask')} onClose={() => { if (!busy) close(); }}>
      <form className="grid min-w-0 gap-4 p-4 text-sm" onSubmit={e => { e.preventDefault(); void submit(); }}>
        {project && <p className="break-words font-semibold">{project.name} · {agent.name}</p>}
        <p>{t('agents.chatPublish')}</p>
        <Field label={t('messenger.captureTitle')}>
          <Input required maxLength={TASK_TITLE_MAX} value={title} onChange={e => setTitle(e.target.value)} />
        </Field>
        <Field label={t('messenger.list')}>
          <Select className="w-full" value={list?.id ?? ''} onChange={e => select(e.target.value)}>
            {lists.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
          </Select>
        </Field>
        <Field label={t('agents.chatDescription')}>
          <textarea rows={6} className="w-full rounded-lg border bg-transparent p-3" maxLength={4000}
            value={description} onChange={e => edit(e.target.value)} />
        </Field>
        {automatic ? (
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={confirmed} onChange={e => confirm(e.target.checked)} />
            {t('agents.chatAuto', { name: agent.name, provider: chatProvider(agent.provider) })}
          </label>
        ) : <p>{t('agents.chatManual', { name: agent.name })}</p>}
        {blocked && <p role="status">{t('agents.cantStart', { name: agent.name })}</p>}
        {(error || snapshot.isError) && <p role="alert">{t('agents.error')}</p>}
        {snapshot.data && (!canEdit || !list) && <p role="alert">{t('messenger.captureNoAccess')}</p>}
        <Button type="submit" variant="primary" busy={busy} disabled={disabled}>
          {t(automatic ? 'agents.chatStartTask' : 'agents.chatAssignTask')}
        </Button>
        <Button type="button" disabled={busy} variant="ghost" onClick={close}>{t('common.cancel')}</Button>
      </form>
    </Sheet>
  );
}
