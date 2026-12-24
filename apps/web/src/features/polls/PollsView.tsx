import '../../i18n/deLazy.js';
import { stepAttrs } from '../../ui/ListStepper.js';
import { useDetailFull } from '../../ui/detailMode.js';
import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { CalendarDays, Check, Copy, HelpCircle, Link2, ListChecks, Lock, Plus, Trash2, Vote, X } from 'lucide-react';
import { copyText } from '../../platform/clipboard.js';
import type { AreaDto, EventWhen, PollAnswer, PollDto, PollKind, PollsDto, ProjectSnapshotDto } from '@werft/contracts';
import { t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { track } from '../../platform/saveStatus.js';
import { toast } from '../../platform/toast.js';
import { ConfirmDialog } from '../../ui/Dialog.js';
import { DetailHead } from '../../ui/DetailHead.js';
import { Sheet } from '../../ui/Sheet.js';
import { LoadError, ViewSkeleton } from '../../ui/Skeleton.js';
import { EmptyState } from '../../ui/Tool.js';
import { Button, Field, Input, Select } from '../../ui/ui.js';
import { AreaOriginChip, AreaPath } from '../areas/areaOrigin.js';
import { dayText, leading, optionText, whenText } from './pollText.js';
import { PollInsights } from './PollInsights.js';
export { leading, optionText, whenText };
import { areaMatcher, newAreaId, type AreaFilter } from '../areas/areaActions.js';

/**
 * Abstimmungen und Terminfindung (ADR 0307): Terminvorschläge mit Ja / Vielleicht / Nein oder eine Auswahl. Alle, die
 * das Werkzeug sehen, stimmen ab; die anlegende Person und die Leitung schließen mit Ergebnis – bei Terminfindung auf
 * Wunsch gleich als Termin.
 */
const key = (pid: string) => ['p', pid, 'polls'];
const fail = (e: unknown) => toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
const reload = (pid: string) => void queryClient.invalidateQueries({ queryKey: key(pid) });
export function PollsView({ snapshot, areas, areaFilter, pollId }: { snapshot: ProjectSnapshotDto; areas: AreaDto[]; areaFilter?: AreaFilter; pollId?: string }) {
  const full = useDetailFull('poll');
  const pid = snapshot.project.id;
  const navigate = useNavigate();
  const q = useQuery({ queryKey: key(pid), queryFn: () => api.get<PollsDto>(`/api/projects/${pid}/polls`) });
  const [creating, setCreating] = useState<PollKind | null>(null);
  const match = areaMatcher(areas, areaFilter ?? 'alle');
  const open = (id?: string) => void navigate({ to: '/p/$projectId/abstimmungen', params: { projectId: pid }, search: id ? { abstimmung: id } : {} });
  if (!q.data) return q.error ? <LoadError onRetry={() => void q.refetch()} /> : <ViewSkeleton kind="cards" />;
  const items = q.data.items.filter((p) => match(p.areaId));
  const current = pollId ? q.data.items.find((p) => p.id === pollId) : undefined;
  const nameOf = (id: string | null) => (id ? (snapshot.members.find((m) => m.userId === id)?.name ?? t('polls.someone')) : t('polls.someone'));
  const newButtons = q.data.canCreate && (
    <div className="flex flex-wrap gap-2">
      <Button variant="primary" onClick={() => setCreating('dates')} data-poll-new="dates">
        <CalendarDays className="size-4" aria-hidden /> {t('polls.newDates')}
      </Button>
      <Button onClick={() => setCreating('choice')} data-poll-new="choice">
        <ListChecks className="size-4" aria-hidden /> {t('polls.newChoice')}
      </Button>
    </div>
  );
  return (
    <div className="space-y-6" data-polls="">
      <PollInsights items={items} onOpen={open} />
      {items.length === 0 ? (
        <EmptyState data-polls-empty="" action={newButtons || undefined}>
          <Vote className="mx-auto mb-2 size-5" aria-hidden />
          <span className="block font-medium text-zinc-900 dark:text-zinc-100">{t('polls.empty')}</span>
          <span className="mt-1 block">{t('polls.intro')}</span>
        </EmptyState>
      ) : (
        <section className="space-y-3">
          <div className="tool-section-head">
            <h2 className="flex flex-1 items-center gap-2 text-base font-semibold">
              <Vote className="size-4" aria-hidden /> {t('tools.polls')}
            </h2>
            {newButtons}
          </div>
          <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
            {items.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => open(p.id)} className="flex min-h-11 w-full items-center gap-3 px-3 py-3 text-left text-sm hover:bg-zinc-50 dark:hover:bg-zinc-900" data-poll={p.title} {...stepAttrs('poll', p.id)}>
                  {p.kind === 'dates' ? <CalendarDays className="size-4 shrink-0 text-zinc-500" aria-hidden /> : <ListChecks className="size-4 shrink-0 text-zinc-500" aria-hidden />}
                  <span className="block min-w-0 flex-1 space-y-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="min-w-0 flex-1 truncate font-medium">{p.title}</span>
                      <AreaOriginChip static areaId={p.areaId} className="max-w-40" />
                      <StateChip p={p} />
                    </span>
                    <span className="block text-xs text-zinc-500">
                      {[t(p.voters === 1 ? 'polls.votersOne' : 'polls.voters', { n: p.voters }), p.deadline && p.state === 'open' ? t('polls.until', { date: dayText(p.deadline, false) }) : null, p.state === 'closed' && p.resultOptionId ? t('polls.result', { text: optionText(p.options.find((o) => o.id === p.resultOptionId) ?? { label: null, when: null }) }) : null, p.state === 'open' && !p.mine && p.canVote ? t('polls.notYet') : null]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {creating && (
        <Sheet open onClose={() => setCreating(null)} title={t(creating === 'dates' ? 'polls.newDates' : 'polls.newChoice')}>
          <PollForm pid={pid} kind={creating} areas={areas} defaultArea={newAreaId(areaFilter ?? 'alle')} onDone={(id) => (setCreating(null), id && open(id))} />
        </Sheet>
      )}
      {current && (
        <Sheet open dock detail="poll" fullLayout="own" step={{ id: current.id, onOpen: (id) => open(id) }} onClose={() => open()} title={current.title} wide tinted header={<DetailHead title={current.title} meta={<><StateChip p={current} /><AreaPath areaId={current.areaId} /></>} contentKey={`poll:${current.id}`} />}>
          <PollSheet key={`${current.id}:${current.version}`} full={full} pid={pid} poll={current} nameOf={nameOf} eventsOn={snapshot.project.tools.includes('events')} onOpenEvent={(id) => void navigate({ to: '/p/$projectId/termine', params: { projectId: pid }, search: { termin: id } })} onRemoved={() => open()} areas={areas} />
        </Sheet>
      )}
    </div>
  );
}

function StateChip({ p }: { p: PollDto }) {
  const closed = p.state === 'closed';
  const ended = !closed && !p.canVote;
  return (
    <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${closed ? 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300' : ended ? 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300' : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'}`} data-poll-state={closed ? 'closed' : ended ? 'ended' : 'open'}>
      {t(closed ? 'polls.state.closed' : ended ? 'polls.state.ended' : 'polls.state.open')}
    </span>
  );
}

type OptionDraft = { id: string; label: string; day: string; start: string; end: string };
const emptyOption = (): OptionDraft => ({ id: newUuid(), label: '', day: '', start: '', end: '' });
const draftOf = (o: PollDto['options'][number]): OptionDraft => ({ id: o.id, label: o.label ?? '', day: o.when?.startDay ?? '', start: o.when && !o.when.allDay ? o.when.startTime : '', end: o.when && !o.when.allDay ? o.when.endTime : '' });
/** Termin aus dem Entwurf: ohne Uhrzeit ganztägig; ohne Ende eine Stunde nach Beginn */
export function whenOf(d: Pick<OptionDraft, 'day' | 'start' | 'end'>): EventWhen | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.day)) return null;
  if (!d.start) return { allDay: true, startDay: d.day };
  const [h, m] = d.start.split(':').map(Number);
  const end = d.end || `${String(Math.min(23, (h ?? 0) + 1)).padStart(2, '0')}:${String(m ?? 0).padStart(2, '0')}`;
  return { allDay: false, startDay: d.day, startTime: d.start, endTime: end };
}

function PollForm({ pid, kind, areas, defaultArea, poll, onDone }: { pid: string; kind: PollKind; areas: AreaDto[]; defaultArea?: string | null; poll?: PollDto; onDone: (id?: string) => void }) {
  const [title, setTitle] = useState(poll?.title ?? '');
  const [description, setDescription] = useState(poll?.description ?? '');
  const [options, setOptions] = useState<OptionDraft[]>(poll ? poll.options.map(draftOf) : [emptyOption(), emptyOption()]);
  const [multiple, setMultiple] = useState(poll?.multiple ?? false);
  const [allowMaybe, setAllowMaybe] = useState(poll?.allowMaybe ?? true);
  const [hideVotes, setHideVotes] = useState(poll?.hideVotes ?? false);
  const [deadline, setDeadline] = useState(poll?.deadline ?? '');
  const [areaId, setAreaId] = useState(poll?.areaId ?? defaultArea ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (i: number, p: Partial<OptionDraft>) => setOptions((os) => os.map((o, j) => (j === i ? { ...o, ...p } : o)));
  async function submit(e: FormEvent) {
    e.preventDefault();
    const filled = options.filter((o) => (kind === 'dates' ? o.day : o.label.trim()));
    const payload = filled.map((o) => (kind === 'dates' ? { id: o.id, label: o.label.trim() || null, when: whenOf(o) } : { id: o.id, label: o.label.trim() }));
    if (payload.length < 2) return setErr(t('polls.needTwo'));
    if (kind === 'dates' && payload.some((o) => !('when' in o) || !o.when)) return setErr(t('polls.badDate'));
    setBusy(true);
    try {
      const common = { title: title.trim(), description: description.trim() || null, hideVotes, deadline: deadline || null, options: payload, ...(kind === 'dates' ? { allowMaybe } : { multiple }) };
      if (poll) {
        await api.patch(`/api/projects/${pid}/polls/${poll.id}`, { opId: newOpId(), expectedVersion: poll.version, patch: common });
        reload(pid);
        onDone(poll.id);
      } else {
        const id = newUuid();
        await api.post(`/api/projects/${pid}/polls`, { opId: newOpId(), id, kind, areaId: areaId || null, multiple: false, allowMaybe: true, ...common });
        reload(pid);
        onDone(id);
      }
    } catch (x) {
      fail(x);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-4" data-poll-form={kind}>
      <Field label={t('polls.title')} hint={t(kind === 'dates' ? 'polls.titleHintDates' : 'polls.titleHintChoice')}>
        <Input required autoFocus value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
      </Field>
      <Field label={t('polls.description')}>
        <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} maxLength={5000} className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-base sm:text-sm dark:border-zinc-700 dark:bg-zinc-900" />
      </Field>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{t(kind === 'dates' ? 'polls.optionsDates' : 'polls.optionsChoice')}</legend>
        {options.map((o, i) => (
          <div key={o.id} className={`grid items-center gap-2 rounded-lg border border-zinc-200 p-2 dark:border-zinc-800 ${kind === 'dates' ? 'grid-cols-[1fr_1fr_auto]' : 'grid-cols-[minmax(0,1fr)_auto]'}`} data-poll-option-edit={i}>
            {kind === 'dates' ? (
              <>
                <div className="col-span-2">
                  <Input type="date" value={o.day} onChange={(e) => set(i, { day: e.target.value })} aria-label={t('polls.optionDay', { n: i + 1 })} />
                </div>
                <Input type="time" value={o.start} onChange={(e) => set(i, { start: e.target.value })} aria-label={t('polls.optionStart', { n: i + 1 })} />
                <div className="col-span-2">
                  <Input type="time" value={o.end} onChange={(e) => set(i, { end: e.target.value })} aria-label={t('polls.optionEnd', { n: i + 1 })} disabled={!o.start} />
                </div>
                <div className="col-span-3">
                  <Input value={o.label} onChange={(e) => set(i, { label: e.target.value })} maxLength={200} placeholder={t('polls.optionNote')} aria-label={t('polls.optionNoteLabel', { n: i + 1 })} />
                </div>
              </>
            ) : (
              <Input value={o.label} onChange={(e) => set(i, { label: e.target.value })} maxLength={200} placeholder={t('polls.optionText', { n: i + 1 })} aria-label={t('polls.optionText', { n: i + 1 })} />
            )}
            <Button type="button" variant="ghost" onClick={() => setOptions((os) => os.filter((_, j) => j !== i))} disabled={options.length <= 2} aria-label={t('polls.optionRemove', { n: i + 1 })} className={kind === 'dates' ? 'col-start-3 row-start-1' : ''}>
              <Trash2 className="size-4" aria-hidden />
            </Button>
          </div>
        ))}
        {options.length < 30 && (
          <Button type="button" onClick={() => setOptions((os) => [...os, kind === 'dates' && os.length ? { ...emptyOption(), start: os[os.length - 1]!.start, end: os[os.length - 1]!.end } : emptyOption()])} data-poll-option-add="">
            <Plus className="size-4" aria-hidden /> {t('polls.optionAdd')}
          </Button>
        )}
        {poll && poll.voters > 0 && <p className="text-xs text-zinc-500">{t('polls.editHint')}</p>}
      </fieldset>
      <div className="space-y-2 text-sm">
        {kind === 'dates' ? (
          <label className="flex min-h-11 items-center gap-2">
            <input type="checkbox" checked={allowMaybe} onChange={(e) => setAllowMaybe(e.target.checked)} /> {t('polls.allowMaybe')}
          </label>
        ) : (
          <label className="flex min-h-11 items-center gap-2">
            <input type="checkbox" checked={multiple} onChange={(e) => setMultiple(e.target.checked)} /> {t('polls.multiple')}
          </label>
        )}
        <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" checked={hideVotes} onChange={(e) => setHideVotes(e.target.checked)} /> {t('polls.hideVotes')}
        </label>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t('polls.deadline')} hint={t('polls.deadlineHint')}>
          <Input type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
        </Field>
        {!poll && areas.length > 0 && (
          <Field label={t('goals.area')}>
            <Select value={areaId} onChange={(e) => setAreaId(e.target.value)}>
              <option value="">{t('areas.all')}</option>
              {areas.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </div>
      {err && <p className="text-sm text-red-700 dark:text-red-400">{err}</p>}
      <div className="flex justify-end">
        <Button type="submit" variant="primary" busy={busy}>
          {poll ? t('common.save') : t('polls.start')}
        </Button>
      </div>
    </form>
  );
}

const ANSWER_ICON = { yes: Check, maybe: HelpCircle, no: X } as const;
const ANSWER_TONE: Record<PollAnswer, string> = {
  yes: 'bg-emerald-600 text-white border-emerald-600',
  maybe: 'bg-amber-400 text-zinc-900 border-amber-400',
  no: 'bg-zinc-600 text-white border-zinc-600',
};

function PollSheet({ full, pid, poll: p, nameOf, eventsOn, onOpenEvent, onRemoved, areas }: { full?: boolean; pid: string; poll: PollDto; nameOf: (id: string | null) => string; eventsOn: boolean; onOpenEvent: (id: string) => void; onRemoved: () => void; areas: AreaDto[] }) {
  const [answers, setAnswers] = useState<Record<string, PollAnswer>>(p.mine?.answers ?? {});
  const [comment, setComment] = useState(p.mine?.comment ?? '');
  const [busy, setBusy] = useState(false);
  const [closing, setClosing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [editing, setEditing] = useState(false);
  const answersFor = p.kind === 'dates' ? (p.allowMaybe ? (['yes', 'maybe', 'no'] as const) : (['yes', 'no'] as const)) : null;
  const changed = JSON.stringify(answers) !== JSON.stringify(p.mine?.answers ?? {}) || comment.trim() !== (p.mine?.comment ?? '');
  const visible = !p.hideVotes || p.state === 'closed' || p.manage;
  const max = Math.max(1, ...p.options.map((o) => o.yes ?? 0));
  function pick(optionId: string, a: PollAnswer) {
    setAnswers((cur) => {
      if (p.kind === 'choice') {
        const on = cur[optionId] === 'yes';
        if (!p.multiple) return on ? {} : { [optionId]: 'yes' };
        const n = { ...cur };
        if (on) delete n[optionId];
        else n[optionId] = 'yes';
        return n;
      }
      const n = { ...cur };
      if (n[optionId] === a) delete n[optionId];
      else n[optionId] = a;
      return n;
    });
  }
  async function save() {
    setBusy(true);
    try {
      await track(`poll:${p.id}`, 'poll.vote', t('polls.yourAnswer'), api.put(`/api/projects/${pid}/polls/${p.id}/vote`, { opId: newOpId(), answers, comment: comment.trim() || null }), { projectId: pid });
      reload(pid);
      toast(t('polls.saved'));
    } catch (x) {
      fail(x);
    } finally {
      setBusy(false);
    }
  }
  async function reopen() {
    try {
      await api.post(`/api/projects/${pid}/polls/${p.id}/reopen`, { opId: newOpId(), expectedVersion: p.version });
      reload(pid);
    } catch (x) {
      fail(x);
    }
  }
  async function remove() {
    try {
      await api.del(`/api/projects/${pid}/polls/${p.id}`, { opId: newOpId() });
      reload(pid);
      onRemoved();
    } catch (x) {
      fail(x);
    }
  }
  if (editing) {
    const form = <PollForm pid={pid} kind={p.kind} areas={areas} poll={p} onDone={() => setEditing(false)} />;
    // ADR 0360: Bearbeiten bleibt im Vollbild – in lesbarer Breite
    return full ? (
      <div className="h-full overflow-y-auto p-4 lg:p-6" data-poll-full="edit">
        <div className="max-w-3xl rounded-xl border border-zinc-200 bg-white p-4 lg:p-6 dark:border-zinc-800 dark:bg-zinc-950">{form}</div>
      </div>
    ) : (
      form
    );
  }
  const infoEl = (
    <>
      {p.description && <p className="text-sm whitespace-pre-wrap text-zinc-700 dark:text-zinc-300">{p.description}</p>}
      <p className="text-xs text-zinc-500">
        {[t(p.voters === 1 ? 'polls.votersOne' : 'polls.voters', { n: p.voters }), p.deadline ? t('polls.until', { date: dayText(p.deadline, false) }) : null, p.hideVotes && p.state === 'open' ? t(p.manage ? 'polls.hiddenManage' : 'polls.hidden') : null, p.kind === 'choice' ? t(p.multiple ? 'polls.multipleOn' : 'polls.single') : null].filter(Boolean).join(' · ')}
      </p>
    </>
  );
  const optionsEl = (
      <ul className="space-y-2" data-poll-options="">
        {p.options.map((o) => {
          const mine = answers[o.id];
          const result = p.resultOptionId === o.id;
          return (
            <li key={o.id} className={`space-y-2 rounded-lg border p-3 ${result ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40' : 'border-zinc-200 dark:border-zinc-800'}`} data-poll-option={o.id}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 text-sm font-medium">
                  {optionText(o)}
                  {result && <span className="ml-2 text-xs text-emerald-800 dark:text-emerald-300">{t('polls.chosen')}</span>}
                </span>
                {p.canVote && (
                  <span role="group" aria-label={t('polls.answerFor', { option: optionText(o) })} className="flex gap-1">
                    {(answersFor ?? (['yes'] as const)).map((a) => {
                      const Icon = ANSWER_ICON[a];
                      const on = mine === a;
                      return (
                        <button key={a} type="button" aria-pressed={on} onClick={() => pick(o.id, a)} className={`flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-lg border px-2 text-xs ${on ? ANSWER_TONE[a] : 'border-zinc-300 dark:border-zinc-700'}`} data-poll-answer={a}>
                          <Icon className="size-4" aria-hidden />
                          <span className={answersFor ? 'sr-only sm:not-sr-only' : ''}>{t(answersFor ? (`polls.answer.${a}` as MessageKey) : 'polls.choose')}</span>
                        </button>
                      );
                    })}
                  </span>
                )}
              </div>
              {visible && o.yes !== null && (
                <div className="flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-400">
                  <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800" aria-hidden>
                    <span className="block h-full rounded-full bg-emerald-600" style={{ width: `${((o.yes ?? 0) / max) * 100}%` }} />
                  </span>
                  <span>{p.kind === 'dates' ? t(p.allowMaybe ? 'polls.countsMaybe' : 'polls.counts', { yes: o.yes ?? 0, maybe: o.maybe ?? 0, no: o.no ?? 0 }) : t(o.yes === 1 ? 'polls.countChoiceOne' : 'polls.countChoice', { n: o.yes ?? 0 })}</span>
                </div>
              )}
            </li>
          );
        })}
      </ul>
  );
  const voteEl = (
    <>
      {p.canVote && (
        <div className="space-y-2">
          <Field label={t('polls.comment')}>
            <Input value={comment} onChange={(e) => setComment(e.target.value)} maxLength={500} />
          </Field>
          <Button variant="primary" busy={busy} disabled={!changed} onClick={() => void save()} data-poll-save="">
            {p.mine ? t('polls.update') : t('polls.send')}
          </Button>
        </div>
      )}
    </>
  );
  const whoEl = (
    <>
      {visible && p.votes.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">{t('polls.who')}</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-xs" data-poll-votes="">
              <thead>
                <tr>
                  <th className="py-1 pr-2 text-left font-medium">{t('polls.person')}</th>
                  {p.options.map((o, i) => (
                    <th key={o.id} className="px-1 py-1 text-center font-medium" title={optionText(o)}>
                      {o.when ? dayText(o.when.startDay, false).slice(0, 5) : i + 1}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {p.votes.map((v) => (
                  <tr key={v.key} className="border-t border-zinc-100 dark:border-zinc-800">
                    <td className="py-1 pr-2">
                      {v.userId ? nameOf(v.userId) : v.name}
                      {!v.userId && <span className="ml-1 text-zinc-500">{t('polls.viaLink')}</span>}
                      {v.comment && <span className="block text-zinc-500">{v.comment}</span>}
                    </td>
                    {p.options.map((o) => {
                      const a = v.answers[o.id];
                      const Icon = a ? ANSWER_ICON[a] : null;
                      return (
                        <td key={o.id} className="px-1 py-1 text-center">
                          {Icon ? <Icon className={`mx-auto size-4 ${a === 'yes' ? 'text-emerald-700 dark:text-emerald-400' : a === 'maybe' ? 'text-amber-700 dark:text-amber-400' : 'text-zinc-500'}`} aria-label={t(`polls.answer.${a}` as MessageKey)} /> : <span className="text-zinc-400">–</span>}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
  const restEl = (
    <>
      {p.eventId && (
        <Button onClick={() => onOpenEvent(p.eventId!)} data-poll-event="">
          <CalendarDays className="size-4" aria-hidden /> {t('polls.openEvent')}
        </Button>
      )}
      {p.manage && (
        <div className="flex flex-wrap gap-2 border-t border-zinc-100 pt-4 dark:border-zinc-800">
          {p.state === 'open' ? (
            <>
              <Button variant="primary" onClick={() => setClosing(true)} data-poll-close="">
                <Lock className="size-4" aria-hidden /> {t('polls.close')}
              </Button>
              <Button onClick={() => setEditing(true)} data-poll-edit="">
                {t('polls.edit')}
              </Button>
            </>
          ) : (
            <Button onClick={() => void reopen()} data-poll-reopen="">
              {t('polls.reopen')}
            </Button>
          )}
          <Button variant="ghost" onClick={() => setRemoving(true)} data-poll-delete="">
            <Trash2 className="size-4" aria-hidden /> {t('polls.delete')}
          </Button>
        </div>
      )}
      {p.manage && <LinkSection pid={pid} poll={p} />}
      {closing && <CloseDialog pid={pid} poll={p} eventsOn={eventsOn} onClose={() => setClosing(false)} />}
      <ConfirmDialog open={removing} onClose={() => setRemoving(false)} title={t('polls.deleteTitle')} confirm={t('polls.delete')} danger onConfirm={() => void remove()}>
        {t('polls.deleteText', { n: p.voters })}
      </ConfirmDialog>
    </>
  );
  // ADR 0360: im Vollbild eine Terminumfrage als breite Tabelle (Personen × Termine, die eigene Antwort als Zeile),
  // eine Auswahl mit Optionen links und den Stimmen rechts
  if (full && p.kind === 'dates')
    return (
      <div className="h-full overflow-y-auto p-4 lg:p-6" data-poll-sheet={p.id} data-poll-full="dates">
        <div className="space-y-6 rounded-xl border border-zinc-200 bg-white p-4 lg:p-6 dark:border-zinc-800 dark:bg-zinc-950">
          {infoEl}
          <PollGrid poll={p} answers={answers} answersFor={answersFor} visible={visible} nameOf={nameOf} onPick={pick} />
          {p.canVote && (
            <div className="flex flex-wrap items-end gap-2">
              <Field label={t('polls.comment')}>
                <Input value={comment} onChange={(e) => setComment(e.target.value)} maxLength={500} />
              </Field>
              <Button variant="primary" busy={busy} disabled={!changed} onClick={() => void save()} data-poll-save="">
                {p.mine ? t('polls.update') : t('polls.send')}
              </Button>
            </div>
          )}
          {restEl}
        </div>
      </div>
    );
  if (full)
    return (
      <div className="grid h-full min-h-0 grid-cols-2 gap-4 p-4 lg:gap-6 lg:p-6" data-poll-sheet={p.id} data-poll-full="choice">
        <div className="min-h-0 space-y-6 overflow-y-auto rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
          {infoEl}
          {optionsEl}
          {voteEl}
        </div>
        <div className="min-h-0 space-y-6 overflow-y-auto rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
          {whoEl}
          {restEl}
        </div>
      </div>
    );
  return (
    <div className="space-y-6" data-poll-sheet={p.id}>
      {infoEl}
      {optionsEl}
      {voteEl}
      {whoEl}
      {restEl}
    </div>
  );
}

/** ADR 0360: Terminumfrage im Vollbild – Personen als Zeilen, Termine als Spalten; die eigene Antwort ist eine Zeile */
function PollGrid({ poll: p, answers, answersFor, visible, nameOf, onPick }: { poll: PollDto; answers: Record<string, PollAnswer>; answersFor: readonly PollAnswer[] | null; visible: boolean; nameOf: (id: string | null) => string; onPick: (optionId: string, a: PollAnswer) => void }) {
  const tone = (a: PollAnswer | undefined) => (a === 'yes' ? 'text-emerald-700 dark:text-emerald-400' : a === 'maybe' ? 'text-amber-700 dark:text-amber-400' : 'text-zinc-500');
  const best = visible ? Math.max(0, ...p.options.map((o) => o.yes ?? 0)) : 0;
  return (
    <div className="overflow-x-auto rounded-lg border border-zinc-200 dark:border-zinc-800" data-poll-grid="">
      <table className="w-full border-collapse text-sm" data-poll-votes="">
        <thead>
          <tr className="bg-zinc-50 dark:bg-zinc-900">
            <th className="sticky left-0 z-10 min-w-48 bg-zinc-50 px-3 py-2 text-left font-medium dark:bg-zinc-900">{t('polls.person')}</th>
            {p.options.map((o) => {
              const chosen = p.resultOptionId === o.id;
              const top = best > 0 && o.yes === best;
              return (
                <th key={o.id} scope="col" className={`min-w-24 px-2 py-2 text-center align-bottom font-medium ${chosen ? 'bg-emerald-50 dark:bg-emerald-950/40' : ''}`} data-poll-col={o.id} data-poll-top={top || undefined}>
                  <span className="block">{o.when ? dayText(o.when.startDay, true) : o.label}</span>
                  {o.when && !o.when.allDay && <span className="block text-xs font-normal text-zinc-500">{o.when.startTime}–{o.when.endTime}</span>}
                  {chosen && <span className="block text-xs text-emerald-800 dark:text-emerald-300">{t('polls.chosen')}</span>}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {visible &&
            p.votes.map((v) => (
              <tr key={v.key} className="border-t border-zinc-100 dark:border-zinc-800">
                <th scope="row" className="sticky left-0 bg-white px-3 py-2 text-left font-normal dark:bg-zinc-950">
                  {v.userId ? nameOf(v.userId) : v.name}
                  {!v.userId && <span className="ml-1 text-xs text-zinc-500">{t('polls.viaLink')}</span>}
                  {v.comment && <span className="block text-xs text-zinc-500">{v.comment}</span>}
                </th>
                {p.options.map((o) => {
                  const a = v.answers[o.id];
                  const Icon = a ? ANSWER_ICON[a] : null;
                  return (
                    <td key={o.id} className={`px-2 py-2 text-center ${p.resultOptionId === o.id ? 'bg-emerald-50 dark:bg-emerald-950/40' : ''}`}>
                      {Icon ? <Icon className={`mx-auto size-4 ${tone(a)}`} aria-label={t(`polls.answer.${a}` as MessageKey)} /> : <span className="text-zinc-400">–</span>}
                    </td>
                  );
                })}
              </tr>
            ))}
          {p.canVote && answersFor && (
            <tr className="border-t-2 border-zinc-300 bg-[var(--color-accent)]/5 dark:border-zinc-700" data-poll-mine-row="">
              <th scope="row" className="sticky left-0 bg-white px-3 py-2 text-left font-medium dark:bg-zinc-950">{t('polls.yourAnswer')}</th>
              {p.options.map((o) => (
                <td key={o.id} className="px-1 py-2 text-center">
                  <span role="group" aria-label={t('polls.answerFor', { option: optionText(o) })} className="inline-flex gap-1">
                    {answersFor.map((a) => {
                      const Icon = ANSWER_ICON[a];
                      const on = answers[o.id] === a;
                      return (
                        <button key={a} type="button" aria-pressed={on} onClick={() => onPick(o.id, a)} title={t(`polls.answer.${a}` as MessageKey)} aria-label={t(`polls.answer.${a}` as MessageKey)} className={`grid size-11 place-items-center rounded-lg border ${on ? ANSWER_TONE[a] : 'border-zinc-300 dark:border-zinc-700'}`} data-poll-answer={a}>
                          <Icon className="size-4" aria-hidden />
                        </button>
                      );
                    })}
                  </span>
                </td>
              ))}
            </tr>
          )}
        </tbody>
        {visible && (
          <tfoot>
            <tr className="border-t border-zinc-200 bg-zinc-50 text-xs dark:border-zinc-800 dark:bg-zinc-900" data-poll-sums="">
              <th scope="row" className="sticky left-0 bg-zinc-50 px-3 py-2 text-left font-medium dark:bg-zinc-900">{t('polls.sum')}</th>
              {p.options.map((o) => (
                <td key={o.id} className={`px-2 py-2 text-center ${best > 0 && o.yes === best ? 'font-semibold text-emerald-800 dark:text-emerald-300' : 'text-zinc-600 dark:text-zinc-400'}`}>
                  {o.yes ?? 0}
                  {p.allowMaybe && <span className="text-amber-700 dark:text-amber-400"> (+{o.maybe ?? 0})</span>}
                </td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

function CloseDialog({ pid, poll: p, eventsOn, onClose }: { pid: string; poll: PollDto; eventsOn: boolean; onClose: () => void }) {
  const [result, setResult] = useState<string>(leading(p) ?? '');
  const [asEvent, setAsEvent] = useState(p.kind === 'dates' && eventsOn);
  const [busy, setBusy] = useState(false);
  async function submit() {
    setBusy(true);
    try {
      await api.post(`/api/projects/${pid}/polls/${p.id}/close`, { opId: newOpId(), expectedVersion: p.version, resultOptionId: result || null, ...(asEvent && result ? { createEvent: { id: newUuid(), title: p.title } } : {}) });
      reload(pid);
      onClose();
    } catch (x) {
      fail(x);
    } finally {
      setBusy(false);
    }
  }
  return (
    <ConfirmDialog open onClose={onClose} title={t('polls.closeTitle')} confirm={t('polls.close')} onConfirm={() => void submit()}>
      <Field label={t('polls.resultLabel')}>
        <Select value={result} onChange={(e) => setResult(e.target.value)} data-poll-result="">
          <option value="">{t('polls.noResult')}</option>
          {p.options.map((o) => (
            <option key={o.id} value={o.id}>
              {optionText(o)}
              {o.yes !== null ? ` (${o.yes})` : ''}
            </option>
          ))}
        </Select>
      </Field>
      {p.kind === 'dates' && (
        <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" checked={asEvent && eventsOn} disabled={!eventsOn || !result} onChange={(e) => setAsEvent(e.target.checked)} data-poll-as-event="" /> {t('polls.asEvent')}
        </label>
      )}
      {p.kind === 'dates' && !eventsOn && <p className="text-xs text-zinc-500">{t('polls.eventsOff')}</p>}
    </ConfirmDialog>
  );
}

/** ADR 0308: Abstimmen ohne Konto – Link an/aus/neu, nur für die, die verwalten (Richtlinie „Freigabelinks“) */
function LinkSection({ pid, poll: p }: { pid: string; poll: PollDto }) {
  const [busy, setBusy] = useState(false);
  const url = p.link ? `${window.location.origin}${p.link}` : null;
  async function set(on: boolean, renew = false) {
    setBusy(true);
    try {
      await api.post(`/api/projects/${pid}/polls/${p.id}/link`, { opId: newOpId(), expectedVersion: p.version, on, renew });
      reload(pid);
    } catch (x) {
      fail(x);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="space-y-2 rounded-lg border border-zinc-200 p-3 dark:border-zinc-800" data-poll-link="">
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        <Link2 className="size-4" aria-hidden /> {t('polls.link')}
      </h3>
      <p className="text-xs text-zinc-500">{t('polls.linkHint')}</p>
      {url ? (
        <>
          <div className="flex min-w-0 items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded bg-zinc-100 px-2 py-1 text-xs dark:bg-zinc-800" data-poll-link-url="">{url}</code>
            <Button variant="ghost" onClick={() => void copyText(url).then((ok) => toast(ok ? t('polls.linkCopied') : url))} aria-label={t('polls.linkCopy')}>
              <Copy className="size-4" aria-hidden />
            </Button>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button busy={busy} onClick={() => void set(true, true)} data-poll-link-renew="">
              {t('polls.linkRenew')}
            </Button>
            <Button variant="ghost" busy={busy} onClick={() => void set(false)} data-poll-link-off="">
              {t('polls.linkOff')}
            </Button>
          </div>
        </>
      ) : (
        <Button busy={busy} onClick={() => void set(true)} data-poll-link-on="">
          {t('polls.linkOn')}
        </Button>
      )}
    </section>
  );
}
