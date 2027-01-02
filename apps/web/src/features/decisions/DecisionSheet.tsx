import { JournalCapture } from '../journal/JournalCapture.js';
import { useDetailFull } from '../../ui/detailMode.js';
import '../../i18n/deLazy.js';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Gavel, HelpCircle, History, Link2, Plus, UserRound, X } from 'lucide-react';
import type { AreaDto, DecisionOption, DecisionRequestDto, ProjectSnapshotDto } from '@werft/contracts';
import { formatDate, formatWhen, t } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { nameOr } from '../../platform/names.js';
import { useMe } from '../../platform/queries.js';
import { useRights } from '../../platform/rights.js';
import { safeListHandled } from '../../platform/derive.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Field, Input, Notice, Select } from '../../ui/ui.js';
import { Linked } from '../project/Linked.js';
import { DetailSection } from '../../ui/DetailSection.js';
import { DetailHead } from '../../ui/DetailHead.js';
import { AreaPath } from '../areas/areaOrigin.js';
import { ViewSkeleton } from '../../ui/Skeleton.js';
import { storeDecision, type DecisionDraft } from '../../platform/decisionDrafts.js';
import { useDecisionAccess } from './decisionDraft.js';
import { track } from '../../platform/saveStatus.js';

/**
 * Decision requests (G11 Level 1, ADR 0077).Context and question first, then the action (decide), then material
 * and follow-up work; previous decisions folded in. A decision is not changed – new decisions replace it, the
 * previous one remains legible.
 */
/** = DECISION_OPTIONS_MAX (contracts) – no value import (starter package) */
const OPTIONS_MAX = 6;
const key = (pid: string, ...rest: unknown[]) => ['p', pid, 'decisions', ...rest];
const reload = (pid: string) => {
  void queryClient.invalidateQueries({ queryKey: key(pid) });
  void queryClient.invalidateQueries({ queryKey: ['p', pid, 'register'] });
  void queryClient.invalidateQueries({ queryKey: ['p', pid, 'nextsteps'] });
};
const fail = (err: unknown) => toast(err instanceof ApiError ? err.message : t('error.generic'), { kind: 'error' });
const stateText = (d: DecisionRequestDto) => t(`dreq.state.${d.state}` as never);

type FormProps = { snapshot: ProjectSnapshotDto; areas: AreaDto[]; decision?: DecisionRequestDto; topicId?: string; defaultArea?: string | null; onDone: (id?: string) => void };

export function DecisionForm(props: FormProps) {
  const user = useMe().data?.user.id;
  if (props.decision) return <Editor {...props} />;
  if (!user) return null;
  const storageKey = JSON.stringify(['werft.decision.v1', user, props.snapshot.project.id, props.topicId, props.defaultArea]);
  return <NewRequest key={storageKey} {...props} storageKey={storageKey} user={user} />;
}

function NewRequest({ storageKey, user, ...props }: FormProps & { storageKey: string; user: string }) {
  const { access, retry } = useDecisionAccess(storageKey, props.snapshot.project.id, user);
  if (access === 'checking') return <p role="status">{t('common.loading')}</p>;
  if (access === 'denied') return <Notice kind="error">{t('dreq.noAccess')}</Notice>;
  if (access === 'unavailable') return (
    <Notice>{t('dreq.checkAccess')} <Button type="button" onClick={retry}>{t('linkAccess.retry')}</Button></Notice>
  );
  return <Editor {...props} snapshot={access.snapshot} areas={access.snapshot.areas} draft={access.draft} storageKey={storageKey} />;
}

function Editor({ snapshot, areas, decision, topicId, defaultArea, onDone, draft, storageKey }: FormProps & { draft?: DecisionDraft | null; storageKey?: string }) {
  const pid = snapshot.project.id;
  const me = useMe().data?.user.id ?? '';
  const [question, setQuestion] = useState(draft?.question ?? decision?.question ?? '');
  const [context, setContext] = useState(draft?.context ?? decision?.context ?? '');
  const [options, setOptions] = useState<DecisionOption[]>(draft?.options ?? decision?.options ?? []);
  const [option, setOption] = useState(draft?.option ?? '');
  const [responsibleId, setResponsibleId] = useState(draft?.responsibleId ?? decision?.responsibleId ?? me);
  const [dueDate, setDueDate] = useState(draft?.dueDate ?? decision?.dueDate ?? '');
  const [areaId, setAreaId] = useState(draft?.areaId ?? decision?.areaId ?? defaultArea ?? '');
  const [busy, setBusy] = useState(false);
  const people = snapshot.members.filter((m) => !m.viaLink);
  const addOption = () => {
    if (!option.trim() || options.length >= OPTIONS_MAX) return;
    setOptions((x) => [...x, { id: newUuid().slice(0, 8), label: option.trim() }]);
    setOption('');
  };
  // Keep the entity stable even if the user edits a request after an ambiguous response.
  const [requestId] = useState(() => draft?.requestId ?? newUuid());
  const [saveError, setSaveError] = useState<string | null>(null);
  const pending = useRef<DecisionDraft['pending']>(draft?.pending ?? null);
  const [storageFailed, setStorageFailed] = useState(false);
  useEffect(() => {
    if (!storageKey) return;
    const value = { question, context, options, option, responsibleId, dueDate, areaId, requestId, pending: pending.current };
    const changed = question || context || options.length || option || dueDate || responsibleId !== me || areaId !== (defaultArea ?? '');
    setStorageFailed(!storeDecision(storageKey, changed ? value : null));
  }, [storageKey, question, context, options, option, responsibleId, dueDate, areaId, requestId, me, defaultArea]);
  async function save(open: boolean) {
    if (busy) return;
    setSaveError(null);
    setBusy(true);
    try {
      const body = { question: question.trim(), context: context.trim() || null, options, responsibleId, dueDate: dueDate || null };
      if (decision) {
        await track(`decision:${decision.id}`, 'decision.patch', t('dreq.op.draft'), api.patch(`/api/decisions/${decision.id}`, { opId: newOpId(), expectedVersion: decision.version, patch: body }), { projectId: pid });
        reload(pid);
        onDone(decision.id);
      } else {
        const request = { id: requestId, ...body, ...(topicId ? { topicId } : { areaId: areaId || null }), open };
        const payload = JSON.stringify(request);
        if (pending.current?.payload !== payload) pending.current = { payload, opId: newOpId() };
        if (storageKey) setStorageFailed(!storeDecision(storageKey, {
          question, context, options, option, responsibleId, dueDate, areaId, requestId, pending: pending.current,
        }));
        await api.post(`/api/projects/${pid}/decisions`, { opId: pending.current.opId, ...request });
        reload(pid);
        if (storageKey) storeDecision(storageKey, null);
        // The newly opened sheet already shows the request state. Keep the private draft reminder.
        if (!open) toast(t('dreq.didDraft'), { kind: 'success' });
        onDone(requestId);
      }
    } catch (err) {
      setSaveError(err instanceof ApiError ? err.message : t('error.generic'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="space-y-4"
      data-decision-form=""
      onSubmit={(e) => {
        e.preventDefault();
        void save(true);
      }}
    >
      {draft && <Notice>{t('task.draftRestored')}</Notice>}
      {storageFailed && <Notice kind="error">{t('dreq.noStorage')}</Notice>}
      <Field label={t('dreq.question')} hint={t('dreq.questionHint')}>
        <Input required autoFocus value={question} maxLength={200} onChange={(e) => setQuestion(e.target.value)} />
      </Field>
      <Field label={t('dreq.context')} hint={t('dreq.contextHint')}>
        <textarea value={context} rows={3} maxLength={5000} onChange={(e) => setContext(e.target.value)} className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-base sm:text-sm dark:border-zinc-700 dark:bg-zinc-900" />
      </Field>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{t('dreq.options')}</legend>
        {options.length > 0 && (
          <ul className="space-y-1">
            {options.map((o) => (
              <li key={o.id} className="flex items-center gap-2 text-sm" data-decision-option="">
                <span className="min-w-0 flex-1 break-words">{o.label}</span>
                <button type="button" onClick={() => setOptions((x) => x.filter((y) => y.id !== o.id))} aria-label={t('dreq.optionRemove', { label: o.label })} className="grid size-11 place-items-center rounded-lg text-zinc-500 hover:bg-zinc-100 sm:size-8 dark:hover:bg-zinc-800">
                  <X className="size-4" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
        {options.length < OPTIONS_MAX && (
          <div className="flex gap-2">
            <Input
              value={option}
              maxLength={200}
              aria-label={t('dreq.optionNew')}
              placeholder={t('dreq.optionNew')}
              onChange={(e) => setOption(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addOption();
                }
              }}
            />
            <Button type="button" variant="secondary" onClick={addOption} disabled={!option.trim()}>
              <Plus className="size-4" aria-hidden /> {t('dreq.optionAdd')}
            </Button>
          </div>
        )}
        <p className="text-xs text-zinc-500">{t('dreq.optionsHint')}</p>
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('dreq.responsible')} hint={t('dreq.responsibleHint')}>
          <Select value={responsibleId} onChange={(e) => setResponsibleId(e.target.value)}>
            {people.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.name}
                {m.userId === me ? ` (${t('dreq.you')})` : ''}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('dreq.due')}>
          <Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
        </Field>
      </div>
      {!decision && !topicId && areas.length > 0 && (
        <Field label={t('dreq.area')} hint={t('dreq.areaHint')}>
          <Select value={areaId} onChange={(e) => setAreaId(e.target.value)}>
            <option value="">{t('areas.general')}</option>
            {areas.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {saveError && <Notice kind="error">{saveError}</Notice>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" busy={busy} disabled={!question.trim() || !responsibleId}>
          {decision ? t('common.save') : t('dreq.ask')}
        </Button>
        {!decision && (
          <Button type="button" variant="secondary" disabled={busy || !question.trim()} onClick={() => void save(false)}>
            {t('dreq.saveDraft')}
          </Button>
        )}
        <Button type="button" variant="ghost" disabled={busy} onClick={() => { if (storageKey) storeDecision(storageKey, null); onDone(); }}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  );
}

export function DecisionSheet({ snapshot, areas, decisionId, onClose, onOpen, onOpenTask }: { snapshot: ProjectSnapshotDto; areas: AreaDto[]; decisionId: string; onClose: () => void; onOpen?: (id: string) => void; onOpenTask: (id: string) => void }) {
  const full = useDetailFull('decision');
  const pid = snapshot.project.id;
  const rights = useRights();
  const me = useMe().data?.user.id ?? '';
  const q = useQuery({ queryKey: key(pid, 'one', decisionId), queryFn: () => api.get<DecisionRequestDto>(`/api/decisions/${decisionId}`), retry: false });
  const d = q.data;
  const [mode, setMode] = useState<null | 'edit' | 'decide' | 'withdraw' | 'task'>(null);
  const [choice, setChoice] = useState<string>('');
  const [text, setText] = useState('');
  const [rationale, setRationale] = useState('');
  const [reason, setReason] = useState('');
  const [taskTitle, setTaskTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const names = new Map(snapshot.members.map((m) => [m.userId, m.name]));
  const member = rights.edit && !rights.guest && !snapshot.project.limits;
  const run = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      await fn();
      reload(pid);
      setMode(null);
      if (done) toast(done, { kind: 'success' });
    } catch (err) {
      fail(err);
      reload(pid);
    } finally {
      setBusy(false);
    }
  };
  const decide = (ev: FormEvent) => {
    ev.preventDefault();
    void run(() => api.post(`/api/decisions/${decisionId}/record`, { opId: newOpId(), expectedVersion: d!.version, optionId: choice || null, text: text.trim(), rationale: rationale.trim() || null }), t('dreq.didDecide'));
  };
  const label = (id: string | null) => d?.options.find((o) => o.id === id)?.label ?? null;
  return (
    <Sheet
      open
      onClose={onClose}
      dock
      detail="decision"
      fullLayout={mode === 'edit' ? undefined : 'own'}
      step={onOpen ? { id: decisionId, onOpen } : undefined}
      title={d?.question ?? t('dreq.title')}
      tinted={mode !== 'edit'}
      header={
        <DetailHead
          title={d?.question ?? t('dreq.title')}
          meta={d && <><span className="text-xs text-zinc-500">{stateText(d)}</span><AreaPath areaId={d.areaId} /></>}
          contentKey={`decision:${decisionId}`}
          actions={<>{d && mode === null && <JournalCapture source={{ projectId: pid, kind: 'decision', id: d.id, title: d.question, areaId: d.areaId, entryKind: 'decision' }} />}{d && mode === null && member && (d.state === 'open' || d.state === 'draft') && (d.createdBy === me || rights.lead) ? <Button variant="ghost" onClick={() => setMode('edit')}>{t('dreq.edit')}</Button> : undefined}</>}
        />
      }
    >
      {q.isError ? (
        <Notice kind="error">{t('dreq.gone')}</Notice>
      ) : !d ? (
        <ViewSkeleton kind="cards" />
      ) : mode === 'edit' ? (
        <DecisionForm snapshot={snapshot} areas={areas} decision={d} onDone={() => setMode(null)} />
      ) : (
        (() => {
          const mainEl = (
            <>
          {/*
           * ADR 0176 (S4): Questioning · Material · Responsible · Decision · Progression. Maintaining draft
           * (head/question) is spatially separated from the binding decision (own section).
           */}
          <DetailSection
            id={`decision-${d.id}-question`}
            title={t('dreq.sec.question')}
            icon={HelpCircle}
            data-detail-section="frage"
          >
            {d.context ? <p className="whitespace-pre-wrap break-words text-sm text-zinc-700 dark:text-zinc-300">{d.context}</p> : <p className="text-sm text-zinc-500">{t('dreq.noContext')}</p>}
            {d.options.length > 0 && (
              <ul className="list-inside list-disc text-sm" aria-label={t('dreq.options')}>
                {d.options.map((o) => (
                  <li key={o.id} className={d.record?.optionId === o.id ? 'font-medium' : ''}>
                    {o.label}
                  </li>
                ))}
              </ul>
            )}
            {d.state === 'withdrawn' && <Notice>{d.withdrawReason ? t('dreq.withdrawnBecause', { reason: d.withdrawReason }) : t('dreq.withdrawnNote')}</Notice>}
            {d.state === 'draft' && <Notice>{t('dreq.draftNote')}</Notice>}
            {mode === null && member && (d.state === 'draft' || d.state === 'open') && (
              <div className="flex flex-wrap gap-2" data-decision-draft-actions="">
                {d.state === 'draft' && d.createdBy === me && (
                  <Button variant="primary" busy={busy} onClick={() => void run(() => api.post(`/api/decisions/${d.id}/open`, { opId: newOpId(), expectedVersion: d.version }), t('dreq.didAsk'))}>
                    {t('dreq.openNow')}
                  </Button>
                )}
                {(d.createdBy === me || rights.lead) && (
                  <Button variant="ghost" onClick={() => (d.state === 'draft' ? void run(() => api.post(`/api/decisions/${d.id}/withdraw`, { opId: newOpId() }), t('dreq.didDiscard')).then(onClose) : setMode('withdraw'))}>
                    {t(d.state === 'draft' ? 'dreq.discard' : 'dreq.withdraw')}
                  </Button>
                )}
              </div>
            )}
          {mode === 'withdraw' && (
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                void run(() => api.post(`/api/decisions/${d.id}/withdraw`, { opId: newOpId(), reason: reason.trim() || null }), t('dreq.didWithdraw'));
              }}
            >
              <Field label={t('dreq.reason')}>
                <Input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
              </Field>
              <div className="flex flex-wrap gap-2">
                <Button type="submit" variant="primary" busy={busy}>
                  {t('dreq.withdrawNow')}
                </Button>
                <Button type="button" variant="ghost" onClick={() => setMode(null)}>
                  {t('common.cancel')}
                </Button>
              </div>
            </form>
          )}
          </DetailSection>

          {d.state !== 'draft' && (
            <DetailSection
              id={`decision-${d.id}-material`}
              title={t('dreq.sec.material')}
              icon={Link2}
              data-detail-section="material"
              actions={
                mode === null && member && (d.state === 'open' || d.state === 'decided') ? (
                  <Button variant="ghost" onClick={() => (setTaskTitle(''), setMode('task'))} data-decision-task="">
                    <Plus className="size-4" aria-hidden /> {t('dreq.followUp')}
                  </Button>
                ) : undefined
              }
            >
          {mode === 'task' && (
            <form
              className="space-y-2"
              data-decision-task-form=""
              onSubmit={(e) => {
                e.preventDefault();
                // ADR 0112: without asking for a list in the area of the request (note “create list there”), otherwise as usual
                const send = async (safeList: boolean) => {
                  try {
                    await api.post(`/api/decisions/${d.id}/tasks`, { opId: newOpId(), title: taskTitle.trim(), ...(safeList ? { safeList } : {}) });
                  } catch (err) {
                    if (safeListHandled(err, () => void send(true))) return;
                    fail(err);
                    return;
                  }
                  void queryClient.invalidateQueries({ queryKey: ['p', pid, 'links'] });
                  reload(pid);
                  setMode(null);
                  toast(t('dreq.didTask'), { kind: 'success' });
                };
                void send(false);
              }}
            >
              <Field label={t('dreq.taskTitle')} hint={t('dreq.taskHint')}>
                <Input required autoFocus value={taskTitle} maxLength={500} onChange={(e) => setTaskTitle(e.target.value)} />
              </Field>
              <div className="flex flex-wrap gap-2">
                <Button type="submit" variant="primary" busy={busy} disabled={!taskTitle.trim()}>
                  {t('dreq.taskCreate')}
                </Button>
                <Button type="button" variant="ghost" onClick={() => setMode(null)}>
                  {t('common.cancel')}
                </Button>
              </div>
            </form>
          )}

              <Linked projectId={pid} self={{ kind: 'decision', id: d.id }} tools={snapshot.project.tools} projectKey={snapshot.project.key} onOpenTask={onOpenTask} />
            </DetailSection>
          )}
            </>
          );
          const sideEl = (
            <>
          <DetailSection id={`decision-${d.id}-people`} title={t('dreq.sec.people')} icon={UserRound} data-detail-section="zustaendig">
            <p className="text-sm" data-decision-meta="">
              {[d.responsibleId ? t('dreq.responsibleIs', { name: d.responsibleId === me ? t('dreq.you') : nameOr(names, d.responsibleId) }) : t('dreq.noResponsible'), d.dueDate ? t('dreq.until', { date: formatDate(d.dueDate) }) : null]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </DetailSection>

          {(d.state !== 'draft' && d.state !== 'withdrawn') || d.record ? (
            <DetailSection id={`decision-${d.id}-record`} title={t('dreq.sec.record')} icon={Gavel} data-detail-section="entscheidung">
              {d.record ? (
                <div className="space-y-1 rounded-lg border border-emerald-200 bg-emerald-50/60 p-3 dark:border-emerald-900 dark:bg-emerald-950/30" data-decision-record="">
                  <p className="flex items-center gap-2 text-sm font-medium">
                    <Gavel className="size-4" aria-hidden /> {d.record.text}
                  </p>
                  {d.record.rationale && <p className="whitespace-pre-wrap break-words text-sm text-zinc-700 dark:text-zinc-300">{d.record.rationale}</p>}
                  <p className="text-xs text-zinc-500">{t('dreq.decidedBy', { name: nameOr(names, d.record.decidedBy ?? ''), when: formatWhen(d.record.decidedAt) })}</p>
                </div>
              ) : (
                <p className="text-sm text-zinc-500">{t('dreq.noRecord')}</p>
              )}
              {mode === null && d.responsibleId === me && (d.state === 'open' || d.state === 'decided') && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant={d.state === 'open' ? 'primary' : 'secondary'}
                    onClick={() => {
                      setChoice(d.record?.optionId ?? '');
                      setText('');
                      setRationale('');
                      setMode('decide');
                    }}
                    data-decision-decide=""
                  >
                    {t(d.state === 'open' ? 'dreq.decide' : 'dreq.redecide')}
                  </Button>
                </div>
              )}
          {mode === 'decide' && (
            <form onSubmit={decide} className="space-y-3" data-decision-decide-form="">
              {d.state === 'decided' && <p className="text-xs text-zinc-500">{t('dreq.redecideHint')}</p>}
              {d.options.length > 0 && (
                <fieldset className="space-y-1">
                  <legend className="text-sm font-medium">{t('dreq.choose')}</legend>
                  {d.options.map((o) => (
                    <label key={o.id} className="flex min-h-11 items-center gap-2 text-sm sm:min-h-8">
                      <input
                        type="radio"
                        name="choice"
                        checked={choice === o.id}
                        onChange={() => {
                          setChoice(o.id);
                          if (!text.trim() || text === label(choice)) setText(o.label);
                        }}
                      />
                      {o.label}
                    </label>
                  ))}
                </fieldset>
              )}
              <Field label={t('dreq.text')}>
                <Input required value={text} maxLength={2000} onChange={(e) => setText(e.target.value)} />
              </Field>
              <Field label={t('dreq.rationale')} hint={t('dreq.rationaleHint')}>
                <textarea value={rationale} rows={3} maxLength={5000} onChange={(e) => setRationale(e.target.value)} className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-base sm:text-sm dark:border-zinc-700 dark:bg-zinc-900" />
              </Field>
              <div className="flex flex-wrap gap-2">
                <Button type="submit" variant="primary" busy={busy} disabled={!text.trim()}>
                  {t('dreq.record')}
                </Button>
                <Button type="button" variant="ghost" onClick={() => setMode(null)}>
                  {t('common.cancel')}
                </Button>
              </div>
            </form>
          )}
            </DetailSection>
          ) : null}

          {/* History: earlier, replaced decisions */}
          {d.history.length > 0 && (
            <DetailSection id={`decision-${d.id}-history`} title={t('dreq.sec.history')} icon={History} count={d.history.length} data-detail-section="verlauf">
              <Button variant="ghost" aria-expanded={showHistory} onClick={() => setShowHistory((x) => !x)} data-decision-history-toggle="">
                {t(showHistory ? 'dreq.historyHide' : 'dreq.historyShow', { n: d.history.length })}
              </Button>
              {showHistory && (
                <ol className="mt-2 space-y-2" data-decision-history="">
                  {d.history.map((r) => (
                    <li key={r.id} className="rounded-lg border border-zinc-200 p-2 text-sm dark:border-zinc-800">
                      <p className="text-zinc-500 line-through decoration-zinc-400">{r.text}</p>
                      {r.rationale && <p className="whitespace-pre-wrap break-words text-xs text-zinc-600 dark:text-zinc-400">{r.rationale}</p>}
                      <p className="text-xs text-zinc-500">{t('dreq.decidedBy', { name: nameOr(names, r.decidedBy ?? ''), when: formatWhen(r.decidedAt) })}</p>
                    </li>
                  ))}
                </ol>
              )}
            </DetailSection>
          )}
            </>
          );
          // ADR 0360: in the full screen the template is large (question, material), legal jurisdiction, decision and
          // Develop; each column scrolls for itself
          if (full)
            return (
              <div className="grid h-full min-h-0 grid-cols-[minmax(0,1fr)_minmax(22rem,30rem)] gap-4 p-4 lg:gap-6 lg:p-6" data-decision={d.id} data-decision-state={d.state} data-decision-full="">
                <div className="min-h-0 overflow-y-auto" data-decision-full-main="">
                  <div className="space-y-4">{mainEl}</div>
                </div>
                <div className="min-h-0 space-y-4 overflow-y-auto" data-decision-full-side="">{sideEl}</div>
              </div>
            );
          return (
            <div className="space-y-4" data-decision={d.id} data-decision-state={d.state}>
              {mainEl}
              {sideEl}
            </div>
          );
        })()
      )}
    </Sheet>
  );
}
