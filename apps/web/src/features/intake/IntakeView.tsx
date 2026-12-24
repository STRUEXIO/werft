import { ContentAreaDrag, useContentDrag, ContentDragItem } from '../areas/ContentAreaDrag.js';
import { DetailHead } from '../../ui/DetailHead.js';
import { stepAttrs } from '../../ui/ListStepper.js';
import { useDetailFull } from '../../ui/detailMode.js';
import { ContentInlineMenu } from '../areas/ContentAreaMenuItem.js';
import { useBusinessAreaItems } from '../areas/businessAreaActions.js';
import { JournalCapture } from '../journal/JournalCapture.js';
import { IntakeInsights } from './IntakeInsights.js';
import { EmptyArt } from '../../ui/Tool.js';
import { useLively } from '../../platform/display.js';
import '../../i18n/deLazy.js';
import { useAiStatus } from '../ai/useAi.js';
import { lazy, Suspense, useEffect, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { FileText, Inbox, Mail, Paperclip, PenLine, Plus, Reply, Sparkles, StickyNote } from 'lucide-react';
import type { AiReplyDto, AreaDto, IntakeDetailDto, IntakeHistoryDto, IntakeItemDto, IntakeMessageDto, IntakePageDto, IntakeState, ProjectSnapshotDto, TaskDto } from '@werft/contracts';
import { formatAt, formatWhen, t, type MessageKey, decimalText } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { nameOr } from '../../platform/names.js';
import { safeListHandled } from '../../platform/derive.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { LoadError, ViewSkeleton } from '../../ui/Skeleton.js';
import { Button, Input, Notice, Select } from '../../ui/ui.js';
import { TaskPicker } from '../project/Guests.js';
import { areaMatcher, newAreaId, type AreaFilter } from '../areas/areaActions.js';
import { AreaOriginChip, AreaPath } from '../areas/areaOrigin.js';
import { Linked } from '../project/Linked.js';

const FormsSheet = lazy(() => import('./FormsSheet.js').then((m) => ({ default: m.FormsSheet })));
const RegisterFromIntake = lazy(() => import('../people/RegisterFromIntake.js').then((m) => ({ default: m.RegisterFromIntake })));
const IntakeAiTriage = lazy(() => import('../ai/IntakeAiTriage.js').then((m) => ({ default: m.IntakeAiTriage })));
const AiExtract = lazy(() => import('../ai/AiExtract.js').then((m) => ({ default: m.AiExtract })));

/**
 * Projekteingang (ADR 0064): ein Ort für neue Anliegen aus Formular, Mail und manueller Erfassung – getrennt von den
 * persönlichen Benachrichtigungen. Ein Vorgang ist keine Aufgabe: Arbeit wird daraus angelegt („Entstanden aus“) oder
 * zugeordnet. Interne Notiz und Antwort nach außen sind klar getrennt; Statusänderungen erklären ihre Wirkung.
 */
const STATES: IntakeState[] = ['new', 'clarify', 'assigned', 'closed', 'spam'];
const key = (pid: string, ...rest: unknown[]) => ['p', pid, 'intake', ...rest];
const SOURCE_ICON = { manual: PenLine, form: FileText, mail: Mail } as const;

export function IntakeView({
  snapshot,
  areas,
  areaFilter,
  itemId,
  state,
  onOpenTask,
  taskOpen,
  forms: openForms,
}: {
  snapshot: ProjectSnapshotDto;
  areas: AreaDto[];
  areaFilter?: AreaFilter;
  itemId?: string;
  state?: IntakeState;
  onOpenTask: (id: string) => void;
  /** eine Aufgabe liegt über dem Vorgang (Sheet `under`) */
  taskOpen?: boolean;
  /** ADR 0121: direkt zu den Formularen (Einrichtung „Formular veröffentlichen“) */
  forms?: boolean;
}) {
  const { project } = snapshot;
  const pid = project.id;
  const navigate = useNavigate();
  const q = useQuery({ queryKey: key(pid, 'list', state ?? 'all'), queryFn: () => api.get<IntakePageDto>(`/api/projects/${pid}/intake${state ? `?state=${state}` : ''}`) });
  const [creating, setCreating] = useState(false);
  const [forms, setForms] = useState(!!openForms);
  useEffect(() => {
    if (openForms) setForms(true);
  }, [openForms]);
  const names = new Map(snapshot.members.map((m) => [m.userId, m.name]));
  const go = (s: { vorgang?: string; zustand?: IntakeState }) => void navigate({ to: '/p/$projectId/eingang', params: { projectId: pid }, search: s });
  const match = areaMatcher(areas, areaFilter ?? 'alle');
  const lively = useLively();
  const items = useBusinessAreaItems(pid, 'intake', q.data?.items ?? []).filter((x) => match(x.areaId));
  const counts = q.data?.counts;
  const openTotal = counts ? counts.new + counts.clarify + counts.assigned : 0;

  return (<ContentAreaDrag>
    <div className="space-y-4" data-intake-view="">
      <div className="section-toolbar tool-header" data-intake-header="">
        <nav aria-label={t('intake.filter')} className="flex min-w-0 flex-1 flex-wrap gap-1">
          <FilterChip active={!state} onClick={() => go({})} label={t('intake.all')} n={openTotal + (counts?.closed ?? 0)} />
          {STATES.map((s) => (
            <FilterChip key={s} active={state === s} onClick={() => go({ zustand: s })} label={t(`intake.state.${s}` as MessageKey)} n={counts?.[s] ?? 0} state={s} />
          ))}
        </nav>
        {project.role === 'lead' && (
          <Button variant="ghost" onClick={() => setForms(true)} data-open-forms="">
            <FileText className="size-4" aria-hidden /> {t('intake.forms')}
          </Button>
        )}
        <Button variant="primary" onClick={() => setCreating(true)} data-intake-new="">
          <Plus className="size-4" aria-hidden /> {t('intake.new')}
        </Button>
      </div>
      {/* ADR 0246: intake at a glance – hideable */}
      <IntakeInsights pid={pid} match={match} onState={(s) => go({ zustand: s })} />
      {creating && <CreateForm projectId={pid} areas={areas} areaFilter={areaFilter} onDone={(id) => (setCreating(false), id && go({ vorgang: id }))} />}
      {q.isLoading ? (
        <ViewSkeleton kind="split" />
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-zinc-300 p-4 text-center text-sm text-zinc-600 dark:border-zinc-700 dark:text-zinc-400" data-intake-empty="">
          {lively ? <EmptyArt /> : <Inbox className="mx-auto mb-2 size-6 text-zinc-400" aria-hidden />}
          <p>{state ? t('intake.emptyState') : t('intake.empty')}</p>
          {/* ADR 0132: „Neuer Vorgang“ steht im Kopf; hier nur der zweite Weg (Formular) als Hinweis */}
          {!state && project.role === 'lead' && <p className="mt-2 text-zinc-500">{t('intake.emptyFormsHint')}</p>}
        </div>
      ) : (
        <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
          {items.map((x) => (
            <Row key={x.id} item={x} assignee={x.assigneeId ? nameOr(names, x.assigneeId) : null} onOpen={() => go({ vorgang: x.id, ...(state ? { zustand: state } : {}) })} />
          ))}
        </ul>
      )}
      {itemId && <Detail snapshot={snapshot} itemId={itemId} under={taskOpen} onClose={() => go(state ? { zustand: state } : {})} onOpen={(id) => go({ vorgang: id, ...(state ? { zustand: state } : {}) })} onOpenTask={onOpenTask} />}
      {forms && (
        <Suspense fallback={null}>
          <FormsSheet projectId={pid} areas={areas} onClose={() => setForms(false)} />
        </Suspense>
      )}
    </div>
</ContentAreaDrag>
  );
}

function FilterChip({ active, onClick, label, n, state }: { active: boolean; onClick: () => void; label: string; n: number; state?: IntakeState }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      data-intake-filter={state ?? 'all'}
      className="filter-chip"
    >
      {label}
      <span className="text-xs text-zinc-500">{n}</span>
    </button>
  );
}

function Row({ item: x, assignee, onOpen }: { item: IntakeItemDto; assignee: string | null; onOpen: () => void }) {
  const drag = useContentDrag({kind:'intake',projectId:x.projectId,item:x});
  const Icon = SOURCE_ICON[x.source];
  return (
    <li ref={drag.setNodeRef} className="flex min-w-0 items-start hover:bg-zinc-50 dark:hover:bg-zinc-900">
      <button type="button" {...drag.listeners} onClick={onOpen} className="flex w-full min-w-0 flex-1 items-start gap-3 px-3 py-3 text-left" data-intake-row={x.id} {...stepAttrs('intake', x.id)}>
        <Icon className="mt-0.5 size-4 shrink-0 text-zinc-500" aria-label={t(`intake.source.${x.source}` as MessageKey)} role="img" />
        <span className="min-w-0 flex-1">
          <span className={`block truncate ${x.state === 'new' ? 'font-semibold' : 'font-medium'}`}>{x.subject}</span>
          <span className="block truncate text-xs text-zinc-500">
            {[x.formTitle ?? t(`intake.source.${x.source}` as MessageKey), x.senderName ?? x.senderEmail, formatWhen(x.receivedAt), assignee ? t('intake.assignedTo', { name: assignee }) : t('intake.nobody')].filter(Boolean).join(' · ')}
          </span>
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1">
          <StateBadge state={x.state} />
          {x.waitlisted && <span className="rounded-full bg-amber-100 px-2 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-200" data-intake-waitlist="">{t('intake.waitlist')}</span>}
          {x.needsReply && <span className="rounded-full bg-amber-100 px-2 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-200">{t('intake.needsReply')}</span>}
          {x.relations > 0 && <span className="text-xs text-zinc-500">{t('intake.relations', { n: x.relations })}</span>}
        </span>
      </button>
      {/* ADR 0232 */}
      <ContentInlineMenu content={{kind:'intake',projectId:x.projectId,item:x}} />
      <AreaOriginChip areaId={x.areaId} className="mt-3 mr-3 max-w-40" />
    </li>
  );
}

const formatSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${decimalText(n / 1024 / 1024, 1)} MB`);

function StateBadge({ state }: { state: IntakeState }) {
  const tone =
    state === 'new' ? 'bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200' : state === 'closed' ? 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400' : state === 'spam' ? 'bg-red-50 text-red-800 dark:bg-red-950 dark:text-red-300' : 'bg-amber-50 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200';
  return (
    <span className={`rounded-full px-2 text-xs ${tone}`} data-intake-state={state}>
      {t(`intake.state.${state}` as MessageKey)}
    </span>
  );
}

function CreateForm({ projectId, areas, areaFilter, onDone }: { projectId: string; areas: AreaDto[]; areaFilter?: AreaFilter; onDone: (id?: string) => void }) {
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [name, setName] = useState('');
  const [mail, setMail] = useState('');
  const [areaId, setAreaId] = useState((areaFilter && newAreaId(areaFilter)) ?? '');
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const id = newUuid();
    try {
      await api.post(`/api/projects/${projectId}/intake`, { opId: newOpId(), id, subject: subject.trim(), ...(body.trim() ? { body: body.trim() } : {}), senderName: name.trim() || null, senderEmail: mail.trim() || null, areaId: areaId || null });
      void queryClient.invalidateQueries({ queryKey: key(projectId) });
      onDone(id);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} className="space-y-2 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800" data-intake-create="">
      <Input required autoFocus value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={300} aria-label={t('intake.subject')} placeholder={t('intake.subject')} />
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} aria-label={t('intake.senderName')} placeholder={t('intake.senderName')} />
        <Input type="email" value={mail} onChange={(e) => setMail(e.target.value)} aria-label={t('intake.senderEmail')} placeholder={t('intake.senderEmail')} />
      </div>
      <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={4} aria-label={t('intake.body')} placeholder={t('intake.bodyHint')} className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-base sm:text-sm dark:border-zinc-700 dark:bg-zinc-900" />
      {areas.length > 0 && (
        <Select value={areaId} onChange={(e) => setAreaId(e.target.value)} aria-label={t('intake.area')}>
          <option value="">{t('areas.general')}</option>
          {areas.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </Select>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" busy={busy} disabled={!subject.trim()}>
          {t('intake.create')}
        </Button>
        <Button type="button" variant="ghost" onClick={() => onDone()}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  );
}

/** Vorgang: Original mit Herkunft, Nachrichten, zugeordnete Inhalte; Handlungen mit erklärter Wirkung */
function Detail({ snapshot, itemId, under, onClose, onOpen, onOpenTask }: { snapshot: ProjectSnapshotDto; itemId: string; under?: boolean; onClose: () => void; onOpen: (id: string) => void; onOpenTask: (id: string) => void }) {
  const full = useDetailFull('intake');
  const { project } = snapshot;
  const pid = project.id;
  const q = useQuery({ queryKey: key(pid, 'item', itemId), queryFn: () => api.get<IntakeDetailDto>(`/api/intake/${itemId}`), retry: false });
  const projected = useBusinessAreaItems(pid, 'intake', q.data ? [q.data.item] : []);
  const d = q.data ? {...q.data,item:projected[0]!} : undefined;
  const [mode, setMode] = useState<null | 'task' | 'aiTasks' | 'assign' | 'close' | 'register'>(null);
  const canRegister = project.tools.includes('people') && project.tools.includes('events');
  const reload = () => void queryClient.invalidateQueries({ queryKey: key(pid) });
  const fail = (e: unknown) => toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
  const ai = useAiStatus(pid, true);
  const triagers = snapshot.members.filter((m) => m.role === 'lead' || (m.role === 'member' && (!m.profile || m.profile.access === 'edit')));
  async function patch(p: Record<string, unknown>, done?: string) {
    if (!d) return;
    try {
      await api.patch(`/api/intake/${itemId}`, { opId: newOpId(), expectedVersion: d.item.version, patch: p });
      if (done) toast(done);
    } catch (e) {
      fail(e);
    }
    reload();
  }
  return (
    <Sheet open dock onClose={onClose} title={d?.item.subject ?? t('intake.item')} wide="workspace" under={under} header={<DetailHead title={d?.item.subject ?? t('intake.item')} meta={d ? <span className="text-xs text-zinc-500">{t(`intake.state.${d.item.state}` as MessageKey)}</span> : undefined} contentKey={`intake:${itemId}`} />} detail="intake" fullLayout="own" step={{ id: itemId, onOpen }}>
      {q.isError ? (
        <Notice kind="error">{t('intake.gone')}</Notice>
      ) : !d ? (
        <ViewSkeleton kind="split" />
      ) : (() => {
        const metaEl = (
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
            <dt className="text-zinc-500">{t('intake.source')}</dt>
            <dd>{d.item.formTitle ? t('intake.viaForm', { title: d.item.formTitle }) : t(`intake.source.${d.item.source}` as MessageKey)}</dd>
            <dt className="text-zinc-500">{t('intake.received')}</dt>
            <dd>{formatAt(d.item.receivedAt)}</dd>
            {(d.item.senderName || d.item.senderEmail) && (
              <>
                <dt className="text-zinc-500">{t('intake.sender')}</dt>
                <dd className="truncate">{[d.item.senderName, d.item.senderEmail].filter(Boolean).join(' · ')}</dd>
              </>
            )}
            {d.item.areaId && (
              <>
                <dt className="text-zinc-500">{t('areas.originPath')}</dt>
                <dd className="min-w-0"><AreaPath areaId={d.item.areaId} /></dd>
              </>
            )}
            <dt className="text-zinc-500">{t('intake.receipt')}</dt>
            <dd className="font-mono text-xs leading-5">{d.item.receipt}</dd>
          </dl>
        );
        const handlingEl = (
          <section aria-label={t('intake.handling')} className="space-y-2 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-2 text-sm">
                <span>{t('intake.stateLabel')}</span>
                <Select value={d.item.state} onChange={(e) => void patch({ state: e.target.value }, t(`intake.stateDone.${e.target.value}` as MessageKey))} aria-label={t('intake.stateLabel')} data-intake-state-select="">
                  {STATES.map((s) => (
                    <option key={s} value={s}>
                      {t(`intake.state.${s}` as MessageKey)}
                    </option>
                  ))}
                </Select>
              </label>
              <label className="flex items-center gap-2 text-sm">
                <span>{t('intake.assignee')}</span>
                <Select value={d.item.assigneeId ?? ''} onChange={(e) => void patch({ assigneeId: e.target.value || null })} aria-label={t('intake.assignee')}>
                  <option value="">{t('intake.nobody')}</option>
                  {triagers.map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.name}
                    </option>
                  ))}
                </Select>
              </label>
            </div>
            <p className="text-xs text-zinc-600 dark:text-zinc-400" data-intake-explain="">{t(`intake.explain.${d.item.state}` as MessageKey)}</p>
            {/* 0.311: waiting list of a form with quota */}
            {d.item.waitlisted && (
              <div className="space-y-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-950 dark:bg-amber-950/40 dark:text-amber-100" data-intake-waitlist-box="">
                <p>{t('intake.waitlistHint')}</p>
                <Button variant="secondary" onClick={() => void patch({ waitlisted: false }, t('intake.waitlistUpDone'))} data-intake-waitlist-up="">{t('intake.waitlistUp')}</Button>
              </div>
            )}
            {d.item.result && <p className="text-sm">{t('intake.resultIs', { text: d.item.result })}</p>}
            {ai.data?.enabled && d.item.state !== 'closed' && !d.item.redactedAt && (
              <Suspense fallback={null}>
                <IntakeAiTriage key={d.item.id} itemId={d.item.id} status={ai.data} onApply={(p) => patch(p, t('aiTriage.applied'))} />
              </Suspense>
            )}
            {d.item.redactedAt && <p className="text-xs text-zinc-500" data-intake-redacted="">{t('intake.redacted', { when: formatWhen(d.item.redactedAt) })}</p>}
            <div className="flex flex-wrap gap-2">
              <JournalCapture source={{ projectId: pid, kind: 'intake', id: d.item.id, title: d.item.subject, areaId: d.item.areaId, entryKind: 'email' }} />
              <Button variant="primary" onClick={() => setMode(mode === 'task' ? null : 'task')} aria-expanded={mode === 'task'}>
                {t('intake.toTask')}
              </Button>
              {ai.data?.enabled && !d.item.redactedAt && (
                <Button variant="secondary" onClick={() => setMode(mode === 'aiTasks' ? null : 'aiTasks')} aria-expanded={mode === 'aiTasks'} data-intake-ai-tasks="">
                  <Sparkles className="size-4" aria-hidden />
                  {t('intake.aiTasks')}
                </Button>
              )}
              <Button variant="secondary" onClick={() => setMode(mode === 'assign' ? null : 'assign')} aria-expanded={mode === 'assign'}>
                {t('intake.assign')}
              </Button>
              {canRegister && (
                <Button variant="secondary" onClick={() => setMode(mode === 'register' ? null : 'register')} aria-expanded={mode === 'register'} data-intake-register="">
                  {t('intake.register')}
                </Button>
              )}
              {d.item.state !== 'closed' && (
                <Button variant="ghost" onClick={() => setMode(mode === 'close' ? null : 'close')} aria-expanded={mode === 'close'}>
                  {t('intake.close')}
                </Button>
              )}
            </div>
            {mode === 'aiTasks' && ai.data && (
              <Suspense fallback={null}>
                <AiExtract key={d.item.id} projectId={pid} host={ai.data.host ?? ''} intakeId={d.item.id} onDone={() => (setMode(null), reload())} />
              </Suspense>
            )}
            {mode === 'task' && <ToTask snapshot={snapshot} detail={d} onDone={(task) => (setMode(null), reload(), task && onOpenTask(task.id))} />}
            {mode === 'assign' && (
              <div className="space-y-1" data-intake-assign="">
                <p className="text-xs text-zinc-500">{t('intake.assignHint')}</p>
                <TaskPicker
                  projectId={pid}
                  selected={[]}
                  onChange={(tasks) => {
                    const x = tasks[0];
                    if (!x) return;
                    void api.put(`/api/intake/${itemId}/relations`, { opId: newOpId(), to: { kind: 'task', id: x.id }, on: true }).then(() => (toast(t('intake.assigned', { title: x.title })), setMode(null), reload()), fail);
                  }}
                />
              </div>
            )}
            {mode === 'register' && (
              <Suspense fallback={null}>
                <RegisterFromIntake pid={pid} itemId={itemId} onDone={() => (setMode(null), reload())} />
              </Suspense>
            )}
            {mode === 'close' && <CloseForm onClose={(result) => (setMode(null), void patch({ state: 'closed', result: result || null }, t('intake.stateDone.closed')))} />}
          </section>
        );
        const linkedEl = (
          <Linked projectId={pid} self={{ kind: 'intake', id: d.item.id }} tools={project.tools} projectKey={project.key} onOpenTask={onOpenTask} emptyAction={false} />
        );
        const messagesEl = (
          <section aria-label={t('intake.messages')} className="space-y-3">
            <h3 className="text-sm font-semibold">{t('intake.messages')}</h3>
            <ol className="space-y-3">
              {d.messages.map((m) => (
                <Message key={m.id} m={m} author={m.authorId ? nameOr(new Map(snapshot.members.map((x) => [x.userId, x.name])), m.authorId) : null} />
              ))}
            </ol>
            <Composer itemId={itemId} detail={d} onSent={reload} ai={!!ai.data?.enabled} />
          </section>
        );
        const historyEl = d.history.length > 0 && <History items={d.history} names={new Map(snapshot.members.map((x) => [x.userId, x.name]))} />;
        // ADR 0360: im Vollbild wie ein Postfach – links die Nachrichten samt Anhängen groß, rechts Herkunft, Bearbeitung
        // und Zuordnung; jede Spalte scrollt für sich
        if (full)
          return (
            <div className="grid h-full min-h-0 grid-cols-[minmax(0,1fr)_minmax(22rem,28rem)]" data-intake-detail={d.item.id} data-intake-full="">
              <div className="min-h-0 overflow-y-auto p-4 lg:p-6" data-intake-full-messages="">
                <div className="max-w-[60rem] space-y-4 rounded-xl border border-zinc-200 bg-white p-4 lg:p-6 dark:border-zinc-800 dark:bg-zinc-950">
                  {messagesEl}
                </div>
              </div>
              <aside className="min-h-0 space-y-4 overflow-y-auto border-l border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950" data-intake-full-side="">
                <div className="flex justify-end"><ContentInlineMenu content={{kind:'intake',projectId:pid,item:d.item}} /></div>
                {metaEl}
                {handlingEl}
                {linkedEl}
                {historyEl}
              </aside>
            </div>
          );
        return (
          <div className="space-y-6" data-intake-detail={d.item.id}>
  <div className="flex justify-end"><ContentInlineMenu content={{kind:'intake',projectId:pid,item:d.item}} /></div>
            {metaEl}
            {handlingEl}
            {linkedEl}
            {messagesEl}
            {historyEl}
          </div>
        );
      })()}
    </Sheet>
  );
}

function Message({ m, author }: { m: IntakeMessageDto; author: string | null }) {
  const internal = m.direction === 'internal';
  const out = m.direction === 'out';
  const Icon = internal ? StickyNote : out ? Reply : Inbox;
  const head = internal ? t('intake.msg.internal', { name: author ?? '' }) : out ? (m.toEmail ? t('intake.msg.out', { to: m.toEmail }) : t('intake.msg.outStatus')) : t('intake.msg.in', { from: m.fromName ?? m.fromEmail ?? t('intake.unknownSender') });
  return (
    <li className={`rounded-xl border p-3 text-sm ${internal ? 'border-amber-200 bg-amber-50/60 dark:border-amber-900 dark:bg-amber-950/30' : out ? 'border-sky-200 bg-sky-50/50 dark:border-sky-900 dark:bg-sky-950/30' : 'border-zinc-200 dark:border-zinc-800'}`} data-intake-message={m.direction}>
      <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-zinc-600 dark:text-zinc-400">
        <Icon className="size-3.5" aria-hidden />
        <span className="font-medium">{head}</span>
        <span>{formatAt(m.createdAt)}</span>
        {out && m.delivery && <span data-delivery={m.delivery}>{t(`intake.delivery.${m.delivery}` as MessageKey)}</span>}
        {m.auto && <span>{t('intake.auto')}</span>}
      </div>
      <p className="whitespace-pre-wrap break-words">{m.body}</p>
      {!!m.attachments?.length && m.direction === 'in' && <p className="mt-2 text-xs text-zinc-500">{t('intake.attachHint')}</p>}
      {!!m.attachments?.length && (
        <ul className="mt-2 flex flex-wrap gap-2" aria-label={t('intake.attachments')}>
          {m.attachments.map((f) => (
            <li key={f.id}>
              <a href={`/api/intake-attachments/${f.id}`} download className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-zinc-200 px-2 text-xs hover:bg-zinc-50 sm:min-h-8 dark:border-zinc-700 dark:hover:bg-zinc-800" data-intake-attachment="">
                <Paperclip className="size-3.5" aria-hidden /> {f.name} <span className="text-zinc-500">{formatSize(f.size)}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** Interne Notiz oder Antwort – Empfänger der Antwort steht sichtbar daneben; Notizen verlassen Werft nie */
function Composer({ itemId, detail, onSent, ai }: { itemId: string; detail: IntakeDetailDto; onSent: () => void; ai: boolean }) {
  const [text, setText] = useState('');
  const [out, setOut] = useState(false);
  const [busy, setBusy] = useState(false);
  // ADR 0329: draft of the reply by the AI – the person reads, edits and sends it
  const [drafting, setDrafting] = useState(false);
  const [friendly, setFriendly] = useState(false);
  const [used, setUsed] = useState<AiReplyDto['used']>([]);
  const [drafted, setDrafted] = useState(false);
  async function draft() {
    if (text.trim() && !window.confirm(t('aiReply.replace'))) return;
    setDrafting(true);
    try {
      const r = await api.post<AiReplyDto>(`/api/intake/${itemId}/ai/reply`, { tone: friendly ? 'friendly' : 'formal' });
      setText(r.text);
      setUsed(r.used);
      setDrafted(true);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
    } finally {
      setDrafting(false);
    }
  }
  // ADR 0099: Antwort per Mail (falls Adresse und Versand) und/oder auf der Statusseite
  const mailTo = detail.item.senderEmail;
  const replyHint = mailTo && detail.statusPage ? t('intake.replyToAndStatus', { to: mailTo }) : mailTo ? t('intake.replyTo', { to: mailTo }) : t('intake.replyStatusOnly');
  async function send() {
    setBusy(true);
    try {
      await api.post(`/api/intake/${itemId}/messages`, { opId: newOpId(), id: newUuid(), direction: out ? 'out' : 'internal', body: text.trim() });
      setText('');
      setDrafted(false);
      setUsed([]);
      toast(out ? (mailTo ? t('intake.replyQueued', { to: mailTo }) : t('intake.replyStatusDone')) : t('intake.noteSaved'));
      onSent();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800" data-intake-composer="">
      <div role="radiogroup" aria-label={t('intake.composeKind')} className="flex flex-wrap gap-1">
        <button type="button" role="radio" aria-checked={!out} onClick={() => setOut(false)} className="min-h-11 rounded-lg px-3 text-sm aria-checked:bg-amber-100 aria-checked:font-medium sm:min-h-9 dark:aria-checked:bg-amber-950">
          {t('intake.note')}
        </button>
        <button type="button" role="radio" aria-checked={out} disabled={!detail.canReply} onClick={() => setOut(true)} className="min-h-11 rounded-lg px-3 text-sm aria-checked:bg-sky-100 aria-checked:font-medium disabled:opacity-50 sm:min-h-9 dark:aria-checked:bg-sky-950">
          {t('intake.reply')}
        </button>
      </div>
      <p className="text-xs text-zinc-600 dark:text-zinc-400" data-compose-hint="">
        {out ? replyHint : detail.canReply ? t('intake.noteHint') : t('intake.noteOnly')}
      </p>
      {out && ai && (
        <div className="flex flex-wrap items-center gap-2" data-intake-ai-reply="">
          <Button variant="secondary" busy={drafting} onClick={() => void draft()} data-intake-ai-reply-run="">
            <Sparkles className="size-4" aria-hidden /> {t('aiReply.run')}
          </Button>
          <label className="flex min-h-9 items-center gap-2 text-sm">
            <input type="checkbox" checked={friendly} onChange={(e) => setFriendly(e.target.checked)} />
            {t('aiReply.friendly')}
          </label>
          {!!used.length && <span className="text-xs text-zinc-500" data-intake-ai-used="">{t('aiReply.used', { names: used.map((u) => `„${u.title}“`).join(', ') })}</span>}
        </div>
      )}
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={out && text.length > 200 ? 10 : 3} aria-label={out ? t('intake.reply') : t('intake.note')} className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-base sm:text-sm dark:border-zinc-700 dark:bg-zinc-900" />
      {out && drafted && <p className="text-xs text-amber-700 dark:text-amber-300">{t('aiReply.check')}</p>}
      <Button variant={out ? 'primary' : 'secondary'} busy={busy} disabled={!text.trim()} onClick={() => void send()}>
        {out ? t('intake.sendReply') : t('intake.saveNote')}
      </Button>
    </div>
  );
}

function CloseForm({ onClose }: { onClose: (result: string) => void }) {
  const [text, setText] = useState('');
  return (
    <div className="space-y-2" data-intake-close="">
      <Input value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} aria-label={t('intake.result')} placeholder={t('intake.result')} />
      <p className="text-xs text-zinc-500">{t('intake.closeHint')}</p>
      <Button variant="primary" onClick={() => onClose(text.trim())}>
        {t('intake.closeNow')}
      </Button>
    </div>
  );
}

/** Aufgabe anlegen: Titel, Beschreibung und Liste prüfen; gibt es schon abgeleitete Arbeit, wird sie gezeigt */
function ToTask({ snapshot, detail, onDone }: { snapshot: ProjectSnapshotDto; detail: IntakeDetailDto; onDone: (task?: TaskDto) => void }) {
  const first = detail.messages.find((m) => m.direction === 'in');
  const [title, setTitle] = useState(detail.item.subject);
  const [desc, setDesc] = useState(first?.body ?? '');
  // ADR 0112: nur Listen im Bereich des Vorgangs (Arbeit wird nie für mehr Personen sichtbar als ihr Anlass)
  const lists = snapshot.lists.filter((l) => (detail.item.areaId ? l.areaId === detail.item.areaId : true));
  const [listId, setListId] = useState(lists[0]?.id ?? '');
  const [existing, setExisting] = useState<{ id: string; title: string }[] | null>(null);
  // 0.131 (R03): Personen, die den Fall nicht sehen, die Aufgabe aber sähen
  const [wider, setWider] = useState<{ message: string; people: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  // ADR 0305: mapped form answers come along unless switched off here
  const [carry, setCarry] = useState(true);
  async function create(again = false, safeList = false, allowWider = false) {
    setBusy(true);
    try {
      const task = await api.post<TaskDto>(`/api/intake/${detail.item.id}/tasks`, { opId: newOpId(), title: title.trim(), description: desc.trim() || null, ...(listId ? { listId } : {}), ...(again ? { again: true } : {}), ...(safeList ? { safeList } : {}), ...(allowWider ? { allowWider } : {}), ...(detail.item.formId && !carry ? { carry: false } : {}) });
      toast(t('intake.taskCreated', { title: task.title }));
      onDone(task);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'already_derived') setExisting((e.body.current as { id: string; title: string }[]) ?? []);
      else if (e instanceof ApiError && e.code === 'wider_audience') setWider({ message: e.message, people: ((e.body.current as { people?: string[] } | undefined)?.people ?? []) });
      else if (safeListHandled(e, () => void create(again, true))) return;
      else toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2" data-intake-totask="">
      <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={500} aria-label={t('intake.taskTitle')} />
      <textarea value={desc} onChange={(e) => setDesc(e.target.value)} rows={3} aria-label={t('intake.taskDesc')} className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-base sm:text-sm dark:border-zinc-700 dark:bg-zinc-900" />
      {detail.item.formId && (
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={carry} onChange={(e) => setCarry(e.target.checked)} data-intake-carry="" /> {t('intake.carry')}
        </label>
      )}
      {lists.length > 1 && (
        <Select value={listId} onChange={(e) => setListId(e.target.value)} aria-label={t('intake.taskList')}>
          {lists.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name ?? t('list.default')}
            </option>
          ))}
        </Select>
      )}
      {wider && (
        <Notice kind="error">
          <span className="block" data-intake-wider="">{wider.message}</span>
          <span className="mt-1 block text-xs">{t('intake.widerPeople', { names: wider.people.join(', ') })}</span>
          <span className="mt-2 flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setWider(null)}>
              {t('intake.widerOtherList')}
            </Button>
            <Button variant="ghost" busy={busy} onClick={() => void create(!!existing, false, true)} data-intake-wider-confirm="">
              {t('intake.widerConfirm')}
            </Button>
          </span>
        </Notice>
      )}
      {existing ? (
        <Notice>
          <span className="block">{t('intake.alreadyDerived', { titles: existing.map((x) => `„${x.title}“`).join(', ') })}</span>
          <span className="mt-2 flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => onDone()}>
              {t('intake.keepExisting')}
            </Button>
            <Button variant="ghost" busy={busy} onClick={() => void create(true)}>
              {t('intake.createAnyway')}
            </Button>
          </span>
        </Notice>
      ) : (
        <Button variant="primary" busy={busy} disabled={!title.trim()} onClick={() => void create()}>
          {t('intake.createTask')}
        </Button>
      )}
    </div>
  );
}

/** W2: Verlauf des Vorgangs – getrennt von den Nachrichten, eingeklappt */
function History({ items, names }: { items: IntakeHistoryDto[]; names: Map<string, string> }) {
  const line = (h: IntakeHistoryDto) => {
    const who = h.actorId ? nameOr(names, h.actorId) : t('intake.h.system');
    const state = (x?: string) => (x ? t(`intake.state.${x}` as MessageKey) : '');
    const vars = { who, from: state(h.from), to: state(h.to), name: h.assigneeId ? nameOr(names, h.assigneeId) : t('intake.nobody'), source: h.source ? t(`intake.source.${h.source}` as MessageKey) : '', kind: h.toKind ? t(`link.kind.${h.toKind}` as MessageKey) : '' };
    const key = `intake.h.${h.kind === 'waitlist' && h.to === 'place' ? 'place' : h.kind}` as MessageKey;
    const text = t(key, vars);
    return text === key ? t('intake.h.other', vars) : text;
  };
  return (
    <details className="rounded-xl border border-zinc-200 p-3 text-sm dark:border-zinc-800" data-intake-history="">
      <summary className="min-h-11 cursor-pointer content-center font-semibold sm:min-h-0">{t('intake.history', { n: items.length })}</summary>
      <ol className="mt-2 space-y-1">
        {items.map((h, i) => (
          <li key={i} className="flex flex-wrap gap-x-2 text-zinc-700 dark:text-zinc-300">
            <span className="text-xs text-zinc-500">{formatAt(h.at)}</span>
            <span>
              {line(h)}
              {h.kind === 'state' && h.assigneeId ? ` · ${t('intake.h.assigned', { who: '', name: nameOr(names, h.assigneeId) }).trim()}` : ''}
            </span>
          </li>
        ))}
      </ol>
    </details>
  );
}
