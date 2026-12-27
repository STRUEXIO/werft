import { TaskAgentDraft } from './TaskAgentDraft.js';
import { AgentCancel } from './AgentCancel.js';
import { AgentDocument } from './AgentDocument.js';
import { AgentHistory } from './AgentHistory.js';
import { AgentReviews } from './AgentReviews.js';
import { AgentSchedules, ScheduleControls } from './AgentSchedules.js';
import { AgentRule } from './AgentRule.js';
import { availableProviders, targetLabel, unavailable } from './agentProviders.js';
import { AgentUsage } from './AgentUsage.js';
import { RunRevision } from './AgentRevision.js';
import { AgentSetup } from './AgentSetup.js';
import { AgentOverview, Avatar, EditLook } from './AgentOverview.js';
import { Sheet } from '../../ui/Sheet.js';
import * as Dialog from '@radix-ui/react-dialog';
import { ConfirmDialog } from '../../ui/Dialog.js';
import { useMe } from '../../platform/queries.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AgentAction, AgentDraftHistory, AgentPanel, AgentReviewPreview, TaskDto } from '@werft/contracts';
import { api, newOpId } from '../../platform/api.js';
import { outbox } from '../../platform/sync.js';
import { locale, t } from '../../i18n/index.js';
import { Button, Input } from '../../ui/ui.js';

export function ProjectAgents({ projectId, onClose, openTask }: { projectId: string; onClose: () => void; openTask: (id: string) => void }) {
  return (
    <Sheet wide open title={t('agents.title')} onClose={onClose}>
      <TaskAgents projectId={projectId} openTask={openTask} />
    </Sheet>
  );
}
export function TaskAgents(props: { task: TaskDto } | { projectId: string; openTask: (id: string) => void }) {
  const task = 'task' in props ? props.task : null;
  const projectId = 'projectId' in props ? props.projectId : props.task.projectId;
  const [pairingId, setPairingId] = useState<string>();
  const [verified, setVerified] = useState<string>();
  const [deactivate, setDeactivate] = useState(false);
  const [answer, setAnswer] = useState('');
  const [approved, approve] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const url = task ? '/api/tasks/' + task.id + '/agents' : '/api/projects/' + projectId + '/agents';
  const available = useMe().data?.agents;
  const query = useQuery({
    enabled: !!available,
    queryKey: ['agents', task?.id ?? projectId],
    queryFn: () => api.get<AgentPanel | null>(url),
    retry: false,
    refetchInterval: q => !task || q.state.data?.runs.some(r => ['queued', 'running', 'waiting'].includes(r.state))
      ? 3000 : q.state.data?.enabled && q.state.data.agents.length ? 15000 : false,
  });
  const data = query.data;
  if (!available) return null;
  if (!data) return task ? null : <p className="p-4">{t(query.isError ? 'agents.error' : 'common.loading')}</p>;
  if (!data.enabled && !data.admin && !data.runs.length) return task ? null : <p className="p-4">{t('agents.empty')}</p>;
  const current = data.runs.find((x) => ['queued', 'running', 'review', 'waiting'].includes(x.state));
  const mentionKey = JSON.stringify([data.assignment, data.mention?.id, data.mention?.version, data.mention?.draftId]);
  async function send(action: AgentAction['action'], fields: Partial<AgentAction> = {}, endpoint = url) {
    setBusy(true);
    setError(false);
    const opId = newOpId();
    const body = { action, opId, ...fields };
    try {
      await outbox.enqueue({ opId, projectId, kind: 'agent.' + action, url: endpoint, method: 'POST', body });
      setAnswer('');
      return true;
    } catch {
      setError(true);
      return false;
    } finally {
      await query.refetch();
      setBusy(false);
    }
  }
  const saveSchedule = (taskId: string, fields: Partial<AgentAction>) =>
    void send('schedule', fields, '/api/tasks/' + taskId + '/agents');
  const button = (
    action: Exclude<AgentAction['action'], 'assign' | 'unassign' | 'assignmentRule' | 'schedule' | 'document'>,
    fields: Partial<AgentAction> = {},
    disabled = false
  ) => (
    <Button type="button" disabled={busy || disabled} onClick={() => void send(action, fields)}>
      {t(`agents.${action}`)}
    </Button>
  );
  const management =
    data.admin &&
    (data.enabled ? (
      <Dialog.Root
        onOpenChange={() => {
          setPairingId(undefined);
          setVerified(undefined);
        }}
      >
        <Dialog.Trigger asChild>
          <Button type="button">{t('agents.settings')}</Button>
        </Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-50 grid max-h-[90dvh] w-[min(94vw,34rem)] -translate-x-1/2 -translate-y-1/2 gap-4 overflow-auto rounded-2xl bg-white p-4 text-sm shadow-xl dark:bg-zinc-900">
            <div className="flex items-center justify-between gap-2">
              <Dialog.Title className="text-lg font-semibold">{t('agents.settings')}</Dialog.Title>
              <Dialog.Close asChild>
                <Button type="button" variant="ghost">
                  {t('agents.close')}
                </Button>
              </Dialog.Close>
            </div>
            <Dialog.Description>{t('agents.project')}</Dialog.Description>
            <AgentSetup
              data={data}
              key={availableProviders(data)
                .map((p) => p.target)
                .join(',')}
              submit={send}
              probe={async (target) => {
                try {
                  return (await api.post<{ connected: boolean }>('/api/projects/' + projectId + '/agents/test', { opId: newOpId(), target }))
                    .connected;
                } finally {
                  await query.refetch();
                }
              }}
              pair={async (fields) => {
                const result = await api.post<{ code: string; agentId: string }>(url, { ...fields, action: 'pair', opId: newOpId() });
                await query.refetch();
                setPairingId(result.agentId);
                return result;
              }}
            />
            {error && <p role="alert">{t('agents.error')}</p>}
            {data.agents.map((a) => (
              <div key={a.id} className="grid gap-2 rounded-xl border p-3">
                <Avatar icon={a.icon} />
                <strong>{a.name}</strong>
                {a.role && <span>{a.role}</span>}
                {a.target ? (
                  <p>{targetLabel(data, a.target)}</p>
                ) : (
                  <p>
                    {a.device ?? t('agents.pending')} {a.fingerprint && <code> · {a.fingerprint}</code>}
                  </p>
                )}
                {a.instructions && <p className="whitespace-pre-wrap break-words">{a.instructions}</p>}
                {!a.confirmed && !a.expired && a.device && pairingId !== a.id && (
                  <>
                    <label>
                      <input type="checkbox" checked={verified === a.id} onChange={(e) => setVerified(e.target.checked ? a.id : undefined)} />{' '}
                      {t('agents.match')}
                    </label>
                    {button('confirm', { agentId: a.id }, verified !== a.id)}
                  </>
                )}
                {a.confirmed && (
                  <AgentRule
                    active={a.startOnAssign}
                    busy={busy}
                    change={(startOnAssign) =>
                      void send('assignmentRule', {
                        agentId: a.id,
                        ruleRevision: a.ruleRevision,
                        startOnAssign,
                        target: a.target ?? undefined,
                      })
                    }
                  />
                )}
                <EditLook key={a.dailyLimit ?? 'none'} agent={a} save={(fields) => button('profile', { agentId: a.id, previousLimit: a.dailyLimit, ...fields })} />
                {button('revoke', { agentId: a.id })}
              </div>
            ))}
            <details>
              <summary>{t('agents.manage')}</summary>
              <Button type="button" variant="danger" onClick={() => setDeactivate(true)}>
                {t('agents.disable')}
              </Button>
              <ConfirmDialog
                open={deactivate}
                onClose={() => setDeactivate(false)}
                onConfirm={() => void send('disable')}
                title={t('agents.manage')}
                confirm={t('agents.disable')}
                danger
              >
                {t('agents.warning')}
              </ConfirmDialog>
            </details>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    ) : (
      button('enable')
    ));
  const cancelControl = (run: AgentPanel['runs'][number]) => data.enabled && !query.isError && (
    <AgentCancel key={run.id} run={run} admin={data.admin} busy={busy}
      cancel={(row) => void send('cancel', { runId: row.id }, '/api/tasks/' + row.taskId + '/agents')} />
  );
  const documentControl = (run: AgentPanel['runs'][number]) => {
    const doc = run.document;
    if (!doc || !data.enabled || query.isError) return null;
    return (
      <AgentDocument key={run.id + doc.areaId} title={run.title} created={doc.created}
        href={doc.pageId ? '/p/' + projectId + '/notizen?seite=' + doc.pageId : undefined}
        save={(documentTitle) => send('document', { documentTitle, documentArea: doc.areaId, runId: run.id },
          '/api/tasks/' + run.taskId + '/agents')} />
    );
  };
  const history = (row: { id: string; taskId: string; state?: string }) => (
    <AgentHistory key={row.id + (row.state ?? 'review')} load={() => api.get<AgentDraftHistory>('/api/tasks/' + row.taskId + '/agents/history/' + row.id)} />
  );
  if (!task)
    return 'openTask' in props ? (
      <>
        <AgentOverview
          cancel={cancelControl}
          history={data.enabled && !query.isError ? (row) => <div className="grid gap-2 pb-2">{history(row)}{documentControl(row)}</div> : undefined}
          data={data}
          reviews={data.enabled && !query.isError && (
            <AgentReviews
              history={history}
              data={data}
              rows={data.reviews ?? []}
              revise={(row, fields) => send('start', fields, '/api/tasks/' + row.taskId + '/agents')}
              openTask={props.openTask}
              load={row => api.get<AgentReviewPreview>('/api/tasks/' + row.taskId + '/agents/reviews/' + row.id)}
              decide={async (row, action) => {
                try {
                  const opId = newOpId();
                  await outbox.enqueue({
                    opId, projectId, kind: 'agent.' + action, url: '/api/tasks/' + row.taskId + '/agents',
                    method: 'POST', body: { action, runId: row.id, opId },
                  });
                } finally {
                  await query.refetch();
                }
              }}
            />
          )}
          usage={data.admin && data.enabled && (
            <>
              <AgentSchedules data={data} busy={busy} save={saveSchedule} openTask={props.openTask} />
              <AgentUsage projectId={projectId} />
            </>
          )}
          manage={management}
          openTask={props.openTask}
        />
        {error && <p role="alert">{t('agents.error')}</p>}
      </>
    ) : null;
  const latest = current ?? data.runs[0];
  const revision = latest?.mine &&
    latest.version === task.version &&
    (!data.assignment || data.assignment.agentId === latest.agentId) && (
      <RunRevision
        data={data}
        agentId={latest.agentId}
        runId={latest.id}
        version={task.version}
        assignmentRevision={data.assignment?.revision ?? null}
        requireReview={latest.state === 'review' ? true : undefined}
        busy={busy}
        start={fields => send('start', fields)}
      />
    );
  if (!data.enabled) return null;
  const assigned = data.assignment;
  const agents = data.agents.filter(a => a.confirmed && (!assigned || assigned.agentId === a.id));
  const lead = data.agents.find(a => a.id === (current?.agentId ?? assigned?.agentId ?? latest?.agentId));
  const showLatest = latest && (!lead || latest.agentId === lead.id);
  const run = showLatest ? latest : undefined;
  const name = run?.name ?? lead?.name ?? t('agents.title');
  const stale = current && current.version !== task.version;
  const review = run?.state === 'review';
  const canDecide = review && run.mine && !stale;
  const past = data.runs.filter(x => x !== run);
  if (!lead && !agents.length && !latest) return null;
  const start = !current && agents.some(a => a.canStart) && (
    <div className="grid min-w-0 gap-3">
      {!latest && <p>{t('agents.firstTask')}</p>}
      {assigned && lead?.canStart && !/^(ai|ki)$/i.test(lead.name) && (
        <div>
          <p>{t('agents.mention', { name: lead.name })}</p>
          {data.mention && (
            <>
              <blockquote className="my-2 whitespace-pre-wrap border-l-2 pl-3">{data.mention.instruction}</blockquote>
              <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-1" checked={approved === mentionKey}
                  onChange={e => approve(e.target.checked ? mentionKey : '')} />
                {t(data.mention.draftId ? 'agents.includeDraft' : 'agents.includeComment')}
              </label>
            </>
          )}
        </div>
      )}
      <p className="text-xs opacity-80">{t('agents.scope')}</p>
      {agents.filter(a => a.canStart).map(a => (
        <div key={a.id} className="grid min-w-0 gap-1">
          {!assigned && <strong>{a.name} · {a.role || t('agents.ai')}</strong>}
          {unavailable(data, a) && <p role="status">{t('agents.cantStart', { name: a.name })}</p>}
          {(a.codex || a.mcp || a.target) && <p className="text-xs">{t(a.codex ? 'agents.useCodex' : a.mcp ? 'agents.useMcp' : 'agents.useApi')}</p>}
          <Button type="button" variant="primary" disabled={busy || unavailable(data, a)} onClick={() => void send('start', {
            agentId: a.id, version: task.version,
            mention: data.mention && approved === mentionKey
              ? { id: data.mention.id, version: data.mention.version, draftId: data.mention.draftId } : undefined,
            assignmentRevision: assigned?.revision ?? null,
            allowCodex: a.codex, allowMcp: a.mcp, target: a.target ?? undefined,
          })}>{t('agents.ask', { name: a.name })}</Button>
        </div>
      ))}
    </div>
  );
  if (!assigned && !latest) return start ? (
    <details className="my-3 rounded-xl border p-3 text-sm">
      <summary className="cursor-pointer font-medium">{t('agents.newTask')}</summary>
      <div className="mt-3">{start}</div>
      {error && <p role="alert">{t('agents.error')}</p>}
    </details>
  ) : null;
  return (
    <section aria-label={t('agents.title')} className="my-3 grid min-w-0 grid-cols-1 gap-3 rounded-2xl border border-violet-200 bg-violet-50/60 p-4 text-sm [overflow-wrap:anywhere] dark:border-violet-900 dark:bg-violet-950/30">
      <div className="flex items-center gap-3">
        <Avatar icon={lead?.icon ?? 'bot'} />
        <div className="min-w-0">
          <div className="text-xs opacity-75">{t('agents.ai')}{lead?.role && ' · ' + lead.role}</div>
          <h3 className="font-semibold" role="status">
            {!run ? name : review && !run.mine ? t('agents.forReview', { name }) : t(`agents.task.${run.state}`, { name })}
          </h3>
          {run && (run.scheduled || run.automatic || run.revision) && (
            <small>{t(run.scheduled ? 'agents.scheduled' : run.automatic ? 'agents.autoLabel' : 'agents.revisionLabel')}</small>
          )}
        </div>
      </div>
      {(error || query.isError) && <p role="alert">{t('agents.error')}</p>}
      {stale && <p>{t('agents.stale')}</p>}
      {current?.state === 'waiting' && !stale && (
        <>
          <p className="whitespace-pre-wrap">{current.question}</p>
          {current.mine && (
            <>
              <Input aria-label={t('agents.answer')} value={answer} maxLength={500} onChange={e => setAnswer(e.target.value)} />
              {button('answer', { runId: current.id, answer }, !answer.trim())}
            </>
          )}
        </>
      )}
      {review && !run.mine && <p>{t('agents.otherReview')}</p>}
      {!query.isError && run?.mine && (canDecide || run.state === 'accepted') && (
        <TaskAgentDraft key={run.id + run.state} review={review} url={url + (review ? '/reviews/' : '/history/') + run.id}>
          {canDecide && (
            <div className="grid min-w-0 gap-2">
              <p>{t('agents.check')}</p>
              <Button type="button" variant="primary" disabled={busy} onClick={() => void send('accept', { runId: run.id })}>{t('agents.take')}</Button>
              {revision}
              <Button type="button" variant="danger" disabled={busy} onClick={() => void send('reject', { runId: run.id })}>{t('agents.decline')}</Button>
            </div>
          )}
          {documentControl(run)}
        </TaskAgentDraft>
      )}
      {run?.failure && <p>{t(`agents.failure.${run.failure}`)}</p>}
      {run?.state === 'rejected' && revision}
      {current && !canDecide && cancelControl(current)}
      {start && (latest && !data.mention ? (
        <details>
          <summary className="cursor-pointer font-medium">{t('agents.newTask')}</summary>
          <div className="mt-3">{start}</div>
        </details>
      ) : start)}
      {(assigned || past.length > 0 || (run?.mine && ['review', 'accepted', 'rejected'].includes(run.state))) && (
        <details>
          <summary className="cursor-pointer text-sm">{t('agents.moreActions')}</summary>
          <div className="mt-2 grid min-w-0 gap-2">
            {run?.mine && ['review', 'accepted', 'rejected'].includes(run.state) && history(run)}
            {canDecide && cancelControl(run)}
            {assigned && <ScheduleControls data={data} busy={busy} save={saveSchedule}
              row={{ ...assigned, taskId: task.id, version: task.version, completed: !!task.completedAt }} />}
            {!!past.length && (
              <details>
                <summary className="cursor-pointer">{t('agents.earlier')}</summary>
                {past.map(x => (
                  <div key={x.id} className="mt-2 grid gap-2 border-t pt-2">
                    <p>{x.name} · {t(`agents.${x.state}`)} · {new Date(x.created).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' })}</p>
                    {x.failure && <p>{t(`agents.failure.${x.failure}`)}</p>}
                    {x.mine && ['accepted', 'rejected'].includes(x.state) && history(x)}
                    {documentControl(x)}
                  </div>
                ))}
              </details>
            )}
          </div>
        </details>
      )}
    </section>
  );
}
