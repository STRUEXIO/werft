import '../../i18n/deLazy.js';
import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { DEFAULT_TASK_ORIGINS, RECIPE_KEYS, TASK_ORIGINS, type A14When, type AssignTo, type AutomationPreviewDto, type AutomationRuleDto, type AutomationRunDto, type ManualRuleDto, type ProjectSnapshotDto, type RecipeKey, type TaskOrigin, type TaskDto } from '@werft/contracts';
import { formatAt, t, type MessageKey, language } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { outbox } from '../../platform/sync.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { RunButton } from './RunButton.js';
import { Button, Input, Notice, Select } from '../../ui/ui.js';

/**
 * Procedures and rules (G02, ADR 0066). Everyone with "Edit" sees the buttons of their project; the management
 * sets up rules from eight recipes - as a set, with preview of a real example, condition and protocol. Rules
 * act on behalf of the management that it last saved; nothing is picked up or sent out.
 */
const key = (pid: string, ...rest: unknown[]) => ['p', pid, 'automations', ...rest];
const fail = (e: unknown) => toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });

// Stored reasons can include notes even on success. Omit only the generic status prefix.
function runDetails(run: AutomationRunDto) {
  const reason = run.state === 'done'
    ? run.reason.replace(/^Ausgeführt\.\s*/, '').replaceAll('Person bereits zuständig.', t('auto.alreadyAssigned'))
    : run.reason;
  return [reason, ...run.effects].filter(Boolean).join(' · ');
}

export function AutomationsSheet({ snapshot, initialListId, onClose }: { snapshot: ProjectSnapshotDto; initialListId?: string; onClose: () => void }) {
  const pid = snapshot.project.id;
  const lead = snapshot.project.role === 'lead';
  const manual = useQuery({ queryKey: key(pid, 'manual'), queryFn: () => api.get<{ items: ManualRuleDto[] }>(`/api/projects/${pid}/automations/manual`) });
  const rules = useQuery({ queryKey: key(pid, 'rules'), queryFn: () => api.get<{ items: AutomationRuleDto[] }>(`/api/projects/${pid}/automations`), enabled: lead });
  const [adding, setAdding] = useState<RecipeKey | null>(null);
  const [picking, setPicking] = useState(false);
  const buttons = (manual.data?.items ?? []).filter((x) => x.trigger === 'manual.project');
  const reload = () => void queryClient.invalidateQueries({ queryKey: key(pid) });
  return (
    <Sheet open onClose={onClose} title={t('auto.title')} wide="workspace" tinted>
      <div className="space-y-6" data-automations="">
        <section className="sheet-surface space-y-3" aria-label={t('auto.buttons')}>
          <h3 className="text-sm font-semibold">{t('auto.buttons')}</h3>
          {buttons.length ? (
            <div className="flex flex-wrap gap-2">
              {buttons.map((b) => (
                <RunButton key={b.id} projectId={pid} rule={b} onDone={reload} />
              ))}
            </div>
          ) : (
            <p className="text-sm text-zinc-500">{lead ? t('auto.noButtonsLead') : t('auto.noButtons')}</p>
          )}
        </section>
        {lead && (
          <section className="sheet-surface space-y-3" aria-label={t('auto.rules')}>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="min-w-0 flex-1 text-sm font-semibold">{t('auto.rules')}</h3>
              <Button variant="primary" onClick={() => setPicking(true)} data-auto-add="">
                {t('auto.add')}
              </Button>
            </div>
            <p className="text-xs text-zinc-600 dark:text-zinc-400">{t('auto.rulesHint')}</p>
            {picking && !adding && (
              <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2" aria-label={t('auto.recipes')}>
                {RECIPE_KEYS.map((r) => (
                  <li key={r}>
                    <button type="button" onClick={() => setAdding(r)} className="h-full w-full rounded-xl border border-zinc-200 p-3 text-left hover:border-[var(--color-accent)] dark:border-zinc-700" data-recipe={r}>
                      <span className="block font-medium">{t(`auto.r.${r}.name` as MessageKey)}</span>
                      <span className="block text-sm text-zinc-600 dark:text-zinc-400">{t(`auto.r.${r}.sentence` as MessageKey)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {adding && <RuleEditor snapshot={snapshot} initialListId={initialListId} recipe={adding} onDone={() => (setAdding(null), setPicking(false), reload())} />}
            <ul className="space-y-2">
              {(rules.data?.items ?? []).map((r) => (
                <RuleRow key={r.id} snapshot={snapshot} rule={r} onChanged={reload} />
              ))}
            </ul>
            {rules.data && !rules.data.items.length && !picking && <Notice>{t('auto.none')}</Notice>}
          </section>
        )}
      </div>
    </Sheet>
  );
}

function AssignmentRepair({ snapshot, run }: { snapshot: ProjectSnapshotDto; run: AutomationRunDto }) {
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const target = run.target!;
  const info = run.assignment!;
  const choices = snapshot.members.filter(member => member.role !== 'guest');
  const person = choices.find(member => member.userId === selected);
  const name = (id: string) => snapshot.members.find(m => m.userId === id)?.name ?? t('auto.unavailable');
  const detail = useQuery({ queryKey: ['p', snapshot.project.id, 'repair', run.id, selected],
    queryFn: () => api.get<TaskDto>('/api/tasks/' + target.id), enabled: !!person && !info.repaired, retry: false });
  if (info.repaired) return <p>{t('auto.repaired')} {name(info.replacement!)}</p>;
  const task = detail.data;
  const available = task && !task.completedAt && !task.assigneeIds.length && !detail.isFetching && !detail.isError;
  async function repair() {
    if (!available || !person || busy) return;
    setBusy(true);
    try {
      const opId = newOpId();
      await outbox.enqueue({ kind: 'settings.save', projectId: snapshot.project.id, opId, method: 'POST',
        url: '/api/automation-runs/' + run.id + '/reassign', body: { opId, userId: person.userId, expectedVersion: task.version } });
      setSelected('');
    } catch (error) {
      fail(error);
      void detail.refetch();
    } finally {
      setBusy(false);
      void queryClient.invalidateQueries({ queryKey: key(snapshot.project.id) });
    }
  }
  return <div className="w-full space-y-2" data-repair={run.id}>
    <p>{t('auto.missing')} {name(info.intended)}</p>
    <Select aria-label={t('auto.substitute')} value={selected} onChange={e => setSelected(e.target.value)}>
      <option value="">{t('auto.substitute')}</option>
      {choices.map(m => <option key={m.userId} value={m.userId}>{m.name}</option>)}
    </Select>
    {person && (available ? <>
      <p>{task.title} → {person.name}. {t('auto.keepDate')}</p>
      <Button busy={busy} onClick={() => void repair()}>{t('auto.repair')}</Button>
    </> : <p>{t(detail.isFetching ? 'common.loading' : 'auto.ineligible')}</p>)}
  </div>;
}

function RuleRow({ snapshot, rule: r, onChanged }: { snapshot: ProjectSnapshotDto; rule: AutomationRuleDto; onChanged: () => void }) {
  const [open, setOpen] = useState<null | 'log' | 'edit'>(null);
  const runs = useQuery({ queryKey: key(snapshot.project.id, 'runs', r.id), queryFn: () => api.get<{ items: AutomationRunDto[] }>(`/api/automations/${r.id}/runs`), enabled: open === 'log' });
  async function setState(state: 'active' | 'paused') {
    try {
      await api.patch(`/api/automations/${r.id}`, { opId: newOpId(), expectedVersion: r.version, patch: { state } });
      toast(t(state === 'active' ? 'auto.activated' : 'auto.paused'));
    } catch (e) {
      fail(e);
    }
    onChanged();
  }
  async function remove() {
    try {
      await api.del(`/api/automations/${r.id}`, { opId: newOpId() });
      toast(t('auto.removed', { name: r.name }));
    } catch (e) {
      fail(e);
    }
    onChanged();
  }
  async function retry(runId: string) {
    try {
      const x = await api.post<AutomationRunDto>(`/api/automation-runs/${runId}/retry`, {});
      toast(x.state === 'done' ? t('auto.retried') : x.reason);
    } catch (e) {
      fail(e);
    }
    void queryClient.invalidateQueries({ queryKey: key(snapshot.project.id) });
  }
  const tone = r.state === 'active' ? 'text-emerald-700 dark:text-emerald-400' : r.state === 'error' ? 'text-red-700 dark:text-red-400' : 'text-zinc-500';
  return (
    <li className="space-y-2 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800" data-rule={r.id} data-rule-state={r.state}>
      <div className="flex flex-wrap items-start gap-2">
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{r.name}</span>
          <span className="block text-xs text-zinc-600 dark:text-zinc-400" data-rule-summary="">{r.recipe === 'A14' ? customSummary(r.params, snapshot) : t(`auto.r.${r.recipe}.sentence` as MessageKey)}</span>
          <span className={`block text-xs ${tone}`}>
            {t(`auto.state.${r.state}` as MessageKey)}
            {r.problem ? ` – ${r.problem}` : ''}
          </span>
          {r.lastRun && (
            <span className="block text-xs text-zinc-500" data-last-run={r.lastRun.state}>
              {t('auto.lastRun', { when: formatAt(r.lastRun.createdAt), what: runDetails(r.lastRun) || t('auto.nothing') })}
            </span>
          )}
        </span>
        <span className="flex flex-wrap gap-1">
          {r.state === 'active' ? (
            <Button variant="ghost" onClick={() => void setState('paused')}>
              {t('auto.pause')}
            </Button>
          ) : (
            <Button variant="secondary" onClick={() => void setState('active')}>
              {t('auto.activate')}
            </Button>
          )}
          <Button variant="ghost" onClick={() => setOpen(open === 'edit' ? null : 'edit')} aria-expanded={open === 'edit'}>
            {t('auto.edit')}
          </Button>
          <Button variant="ghost" onClick={() => setOpen(open === 'log' ? null : 'log')} aria-expanded={open === 'log'}>
            {t('auto.log')}
          </Button>
          <Button variant="ghost" onClick={() => void remove()} aria-label={t('auto.remove', { name: r.name })}>
            {t('auto.removeShort')}
          </Button>
        </span>
      </div>
      {open === 'edit' && <RuleEditor snapshot={snapshot} recipe={r.recipe} rule={r} onDone={() => (setOpen(null), onChanged())} />}
      {open === 'log' && (
        <ol className="space-y-1 border-t border-zinc-100 pt-2 text-sm dark:border-zinc-800" data-rule-log="">
          {(runs.data?.items ?? []).map((x) => (
            <li key={x.id} className="flex flex-wrap items-baseline gap-2" data-run={x.state}>
              {x.schedule ? (
                <span className="basis-full text-xs" data-clock-run="">
                  {t('auto.clock.trigger')} · {x.schedule.zone} · {t('auto.clock.planned')} {instant(x.schedule.at, x.schedule.zone)}
                  {' · '}{t('auto.clock.start')} {instant(x.createdAt, x.schedule.zone)}
                  {x.schedule.finishedAt && <> · {t('auto.clock.end')} {instant(x.schedule.finishedAt, x.schedule.zone)}</>}
                </span>
              ) : <span className="text-xs text-zinc-500">{formatAt(x.createdAt)}</span>}
              <span className="text-xs font-medium">{x.schedule && !x.schedule.finishedAt ? t('auto.clock.running') : t(`auto.run.${x.state}` as MessageKey)}</span>
              {x.target?.title && <span className="truncate">„{x.target.title}“</span>}
              <span className="basis-full text-xs text-zinc-600 dark:text-zinc-400">{runDetails(x)}</span>
              {x.assignment && x.target && <AssignmentRepair snapshot={snapshot} run={x} />}
              {x.state === 'failed' && !x.assignment && (
                <Button variant="ghost" className="px-2" onClick={() => void retry(x.id)}>
                  {t('auto.retry')}
                </Button>
              )}
            </li>
          ))}
          {runs.data && !runs.data.items.length && <li className="text-xs text-zinc-500">{t('auto.noRuns')}</li>}
        </ol>
      )}
    </li>
  );
}

/* ---------- Set up rule: set with gaps + preview ---------- */

type P = Record<string, unknown>;
const DEFAULTS_DE: Record<RecipeKey, P> = {
  A01: { source: 'form', formId: null, field: null, equals: null, subjectContains: null, areaId: null, assigneeId: null },
  A02: { workdays: 2, fallback: { kind: 'none' } },
  A03: { label: 'Durchführung vorbereiten', title: 'Material und Raum prüfen', checklist: ['Material vollständig', 'Raum bestätigt', 'Technik getestet'], listId: null, assignTo: { kind: 'actor' }, dueInWorkdays: 2, once: true },
  A04: { statusId: null, labelId: null },
  A05: { folderId: null, assignTo: { kind: 'none' }, dueInWorkdays: 2, listId: null },
  A06: { assignTo: 'requester', dueInWorkdays: 2, listId: null },
  A07: { label: 'Übergabe vorbereiten', require: ['assignee', 'description'], note: true, followUpTitle: 'Übernahme: {title}', followUpAssignTo: { kind: 'none' } },
  A08: { anchor: 'milestones', workdays: 3 },
  A10: { title: 'Auswertung: {title}', checklist: ['Ergebnisse festhalten', 'Rückmeldungen sammeln', 'Lessons learned teilen'], assignTo: { kind: 'actor' }, dueInWorkdays: 5, listId: null },
  A13: { kinds: ['approval', 'decision'], escalateAfter: 3, escalateTo: 'requester' },
  A09: { formId: null, field: null, equals: null, title: 'Einsatz einplanen: {name}', checklist: ['Mit der Person abstimmen', 'Einsatz eintragen', 'Bestätigung über die Statusseite senden'], assignTo: { kind: 'none' }, dueInWorkdays: 2, listId: null },
  A11: { minCents: 100000, overPlan: true, notify: { kind: 'none' } },
  A14: { when: { kind: 'status', statusId: null }, if: { listId: null, areaId: null, labelId: null, openOnly: true }, then: [{ kind: 'assign', to: { kind: 'none' } }] },
  A12: { workdays: 5, fallback: { kind: 'none' }, draft: 'Guten Tag,\n\nwir wollten kurz nachhaken: Haben Sie unsere letzte Nachricht zu „{subject}“ erhalten? Für eine kurze Rückmeldung wären wir dankbar.\n\nViele Grüße' },
};

/** English defaults – only prefilled texts differ; they become rule content when saved */
const DEFAULTS: Record<RecipeKey, P> = language === 'de' ? DEFAULTS_DE : {
  ...DEFAULTS_DE,
  A03: { ...DEFAULTS_DE.A03, label: 'Prepare implementation', title: 'Check material and room', checklist: ['Material complete', 'Room confirmed', 'Technology tested'] },
  A07: { ...DEFAULTS_DE.A07, label: 'Prepare handover', followUpTitle: 'Takeover: {title}' },
  A10: { ...DEFAULTS_DE.A10, title: 'Evaluation: {title}', checklist: ['Record results', 'Collect feedback', 'Share lessons learned'] },
  A09: { ...DEFAULTS_DE.A09, title: 'Schedule shift: {name}', checklist: ['Coordinate with the person', 'Enter the shift', 'Send confirmation via the status page'] },
  A12: { ...DEFAULTS_DE.A12, draft: 'Hello,\n\nwe wanted to follow up briefly: did you receive our last message about “{subject}”? We would appreciate a short reply.\n\nBest regards' },
};

/* ---------- ADR 0127: own rule (A14) – If / Only if / Then ---------- */

type Action = { kind: 'status'; statusId: string | null } | { kind: 'column'; role: 'done' | 'open' } | { kind: 'assign'; to: AssignTo } | { kind: 'due'; inWorkdays: number; onlyIfEmpty?: boolean } | { kind: 'label'; labelId: string | null } | { kind: 'notify'; to: AssignTo | { kind: 'assignees' }; text: string } | { kind: 'nextStep'; title: string; assignTo: AssignTo; dueInWorkdays: number | null };
const ACTION_DEFAULTS_DE: Record<Exclude<Action['kind'], 'column'>, Action> = {
  status: { kind: 'status', statusId: null },
  assign: { kind: 'assign', to: { kind: 'none' } },
  due: { kind: 'due', inWorkdays: 2, onlyIfEmpty: true },
  label: { kind: 'label', labelId: null },
  notify: { kind: 'notify', to: { kind: 'assignees' }, text: 'Bitte ansehen: {title}' },
  nextStep: { kind: 'nextStep', title: 'Nächster Schritt: {title}', assignTo: { kind: 'none' }, dueInWorkdays: 2 },
};

const ACTION_DEFAULTS: Record<Exclude<Action['kind'], 'column'>, Action> = language === 'de' ? ACTION_DEFAULTS_DE : {
  ...ACTION_DEFAULTS_DE,
  notify: { kind: 'notify', to: { kind: 'assignees' }, text: 'Please have a look: {title}' },
  nextStep: { kind: 'nextStep', title: 'Next step: {title}', assignTo: { kind: 'none' }, dueInWorkdays: 2 },
};

/** ADR 0377: Trigger of your own rule */
type When = { kind: A14When; statusId?: string | null; userId?: string | null; from?: TaskOrigin[]; labelId?: string | null; change?: 'any' | 'set' | 'changed' | 'removed'; offsetDays?: number; offsetMinutes?: number; fieldId?: string | null };
const WHEN_GROUPS: { key: MessageKey; kinds: A14When[] }[] = [
  { key: 'auto.c.group.task', kinds: ['created', 'assigned'] },
  { key: 'auto.c.group.column', kinds: ['status', 'statusLeft', 'completed', 'reopened'] },
  { key: 'auto.c.group.details', kinds: ['labeled', 'unlabeled', 'fieldChanged', 'checklistDone'] },
  { key: 'auto.c.group.dates', kinds: ['dueChanged', 'dueReached', 'unblocked'] },
];
const WHEN_LABEL: Record<A14When, MessageKey> = {
  created: 'auto.c.whenCreated', status: 'auto.c.whenStatus', statusLeft: 'auto.c.whenStatusLeft', assigned: 'auto.c.whenAssigned', completed: 'auto.c.whenCompleted', reopened: 'auto.c.whenReopened',
  labeled: 'auto.c.whenLabeled', unlabeled: 'auto.c.whenUnlabeled', dueChanged: 'auto.c.whenDueChanged', dueReached: 'auto.c.whenDueReached', checklistDone: 'auto.c.whenChecklistDone', unblocked: 'auto.c.whenUnblocked', fieldChanged: 'auto.c.whenFieldChanged',
};
function freshWhen(kind: A14When): When {
  if (kind === 'status' || kind === 'statusLeft') return { kind, statusId: null };
  if (kind === 'assigned') return { kind, userId: null };
  if (kind === 'created') return { kind, from: [...DEFAULT_TASK_ORIGINS] };
  if (kind === 'labeled' || kind === 'unlabeled') return { kind, labelId: null };
  if (kind === 'dueChanged') return { kind, change: 'any' };
  if (kind === 'dueReached') return { kind, offsetDays: 0 };
  if (kind === 'fieldChanged') return { kind, fieldId: null };
  return { kind };
}
function offsetText(n: number): string {
  return n === 0 ? t('auto.c.dueOn') : n === -1 ? t('auto.c.dueBefore1') : n < 0 ? t('auto.c.dueBefore', { n: -n }) : n === 1 ? t('auto.c.dueAfter1') : t('auto.c.dueAfter', { n });
}
function clockText(minutes: number) {
  if (!minutes) return t('auto.clock.exact');
  const amount = Math.abs(minutes);
  return `${amount % 60 ? amount + ' min' : amount / 60 + ' h'} ${t(minutes < 0 ? 'auto.clock.before' : 'auto.clock.after')}`;
}

function instant(at: string, zone: string) {
  return new Intl.DateTimeFormat(language, {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'shortOffset',
  }).format(new Date(at));
}

function whenText(when: When | undefined, snapshot: ProjectSnapshotDto): string {
  if (!when) return t('auto.c.whenStatus');
  const column = (id: string | null | undefined) => snapshot.statuses.find((s) => s.id === id)?.name ?? '–';
  const base = t(WHEN_LABEL[when.kind] ?? 'auto.c.whenStatus');
  switch (when.kind) {
    case 'status':
    case 'statusLeft':
      return `${base} „${column(when.statusId)}“`;
    case 'assigned':
      return `${base}${when.userId ? ` (${snapshot.members.find((m) => m.userId === when.userId)?.name ?? '–'})` : ''}`;
    case 'created':
      return `${base} (${(when.from ?? DEFAULT_TASK_ORIGINS).map((o) => t(`auto.c.origin.${o}` as MessageKey)).join(', ')})`;
    case 'labeled':
    case 'unlabeled':
      return `${base}${when.labelId ? ` „${snapshot.labels.find((l) => l.id === when.labelId)?.name ?? '–'}“` : ''}`;
    case 'dueChanged':
      return `${base} (${t(`auto.c.due.${when.change ?? 'any'}` as MessageKey)})`;
    case 'dueReached':
      return `${base}: ${when.offsetMinutes === undefined ? offsetText(when.offsetDays ?? 0) : clockText(when.offsetMinutes)}`;
    case 'fieldChanged':
      return `${base} „${snapshot.fields.find((f) => f.id === when.fieldId)?.name ?? '–'}“`;
    default:
      return base;
  }
}

/** 0.292: a rule in a sentence – with the real names, so that restrictions (list, area) immediately stand out */
function customSummary(params: Record<string, unknown>, snapshot: ProjectSnapshotDto): string {
  const when = params.when as When | undefined;
  const cond = (params.if as { listId: string | null; areaId: string | null; labelId: string | null; openOnly: boolean } | undefined) ?? { listId: null, areaId: null, labelId: null, openOnly: false };
  const then = (params.then as Action[] | undefined) ?? [];
  const column = (id: string | null | undefined) => snapshot.statuses.find((s) => s.id === id)?.name ?? '–';
  const person = (v: AssignTo | { kind: 'assignees' }) => (v.kind === 'person' ? (snapshot.members.find((m) => m.userId === v.userId)?.name ?? '–') : v.kind === 'assignees' ? t('auto.c.toAssignees') : v.kind === 'actor' ? t('auto.c.actor') : t('auto.assign.none'));
  const w = whenText(when as When | undefined, snapshot);
  const ifs: string[] = [];
  if (cond.listId) ifs.push(t('auto.c.onlyList', { name: snapshot.lists.find((l) => l.id === cond.listId)?.name ?? t('list.default') }));
  if (cond.areaId) ifs.push(t('auto.c.onlyArea', { name: snapshot.areas.find((a) => a.id === cond.areaId)?.name ?? '–' }));
  if (cond.labelId) ifs.push(t('auto.c.withLabel', { name: snapshot.labels.find((l) => l.id === cond.labelId)?.name ?? '–' }));
  if (cond.openOnly) ifs.push(t('auto.c.openOnly'));
  const acts = then.map((a) => {
    const name = t(`auto.c.a.${a.kind === 'column' ? 'status' : a.kind}` as MessageKey);
    if (a.kind === 'status') return `${name} „${column(a.statusId)}“`;
    if (a.kind === 'column') return `${name}: ${t(a.role === 'done' ? 'auto.c.roleDone' : 'auto.c.roleOpen')}`;
    if (a.kind === 'assign') return `${name}: ${person(a.to)}`;
    if (a.kind === 'label') return `${name} „${snapshot.labels.find((l) => l.id === a.labelId)?.name ?? '–'}“`;
    if (a.kind === 'notify') return `${name} (${person(a.to)})`;
    if (a.kind === 'nextStep') return `${name} „${a.title}“`;
    return name;
  });
  return `${t('auto.c.when')}: ${w} · ${t('auto.c.if')}: ${ifs.length ? ifs.join(', ') : t('auto.c.everywhere')} · ${t('auto.c.then')}: ${acts.join(', ')}`;
}

function CustomRule({ snapshot, p, set }: { snapshot: ProjectSnapshotDto; p: P; set: (k: string, v: unknown) => void }) {
  const when = (p.when as When) ?? { kind: 'status', statusId: null };
  const cond = (p.if as { listId: string | null; areaId: string | null; labelId: string | null; openOnly: boolean }) ?? { listId: null, areaId: null, labelId: null, openOnly: true };
  const then = (p.then as Action[]) ?? [];
  const people = snapshot.members.filter((m) => m.role !== 'guest');
  const row = 'flex flex-wrap items-center gap-2 text-sm';
  const setAction = (i: number, a: Action) => set('then', then.map((x, j) => (j === i ? a : x)));
  const person = (value: AssignTo | { kind: 'assignees' }, onChange: (v: AssignTo | { kind: 'assignees' }) => void, label: string, assignees = false) => (
    <Select value={value.kind === 'person' ? `p:${value.userId}` : value.kind} onChange={(e) => onChange(e.target.value.startsWith('p:') ? { kind: 'person', userId: e.target.value.slice(2) } : ({ kind: e.target.value } as AssignTo))} aria-label={label}>
      {assignees ? <option value="assignees">{t('auto.c.toAssignees')}</option> : <option value="none">{t('auto.assign.none')}</option>}
      <option value="actor">{t('auto.c.actor')}</option>
      {people.map((m) => (
        <option key={m.userId} value={`p:${m.userId}`}>
          {m.name}
        </option>
      ))}
    </Select>
  );
  return (
    <div className="space-y-3" data-custom-rule="">
      <fieldset className="space-y-2 rounded-lg bg-zinc-50 p-2 dark:bg-zinc-900">
        <legend className="text-xs font-semibold tracking-wide text-zinc-500 uppercase">{t('auto.c.when')}</legend>
        <div className={row}>
          <Select value={when.kind} onChange={(e) => { const kind = e.target.value as A14When; set('when', freshWhen(kind)); if (kind === 'completed') set('if', { ...cond, openOnly: false }); }} aria-label={t('auto.c.when')} data-when-kind="">
            {WHEN_GROUPS.map((g) => (
              <optgroup key={g.key} label={t(g.key)}>
                {g.kinds.map((k) => (
                  <option key={k} value={k}>
                    {t(WHEN_LABEL[k])}
                  </option>
                ))}
              </optgroup>
            ))}
          </Select>
          {(when.kind === 'status' || when.kind === 'statusLeft') && (
            <Select value={when.statusId ?? ''} onChange={(e) => set('when', { kind: when.kind, statusId: e.target.value || null })} aria-label={t('auto.c.column')} data-when-status="">
              <option value="">{t('auto.c.chooseColumn')}</option>
              {snapshot.statuses.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({t(`column.cat.${s.category}` as MessageKey)})
                </option>
              ))}
            </Select>
          )}
          {when.kind === 'assigned' && (
            <Select value={when.userId ?? ''} onChange={(e) => set('when', { kind: 'assigned', userId: e.target.value || null })} aria-label={t('auto.c.person')}>
              <option value="">{t('auto.c.anyone')}</option>
              {people.map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.name}
                </option>
              ))}
            </Select>
          )}
          {(when.kind === 'labeled' || when.kind === 'unlabeled') && (
            <Select value={when.labelId ?? ''} onChange={(e) => set('when', { kind: when.kind, labelId: e.target.value || null })} aria-label={t(WHEN_LABEL[when.kind])} data-when-label="">
              <option value="">{t('auto.c.anyLabel')}</option>
              {snapshot.labels.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </Select>
          )}
          {when.kind === 'dueChanged' && (
            <Select value={when.change ?? 'any'} onChange={(e) => set('when', { kind: 'dueChanged', change: e.target.value })} aria-label={t('auto.c.whenDueChanged')} data-when-change="">
              {(['any', 'set', 'changed', 'removed'] as const).map((c) => (
                <option key={c} value={c}>
                  {t(`auto.c.due.${c}` as MessageKey)}
                </option>
              ))}
            </Select>
          )}
          {when.kind === 'dueReached' && (
            <>
              <Select data-due-mode="" aria-label={t('auto.clock.unit')} value={when.offsetMinutes === undefined ? 'days' : 'clock'}
                onChange={(e) => set('when', e.target.value === 'days' ? { kind: 'dueReached', offsetDays: 0 } : { kind: 'dueReached', offsetMinutes: -60 })}>
                <option value="days">{t('auto.clock.days')}</option>
                <option value="clock">{t('auto.clock.minutes')} / {t('auto.clock.hours')}</option>
              </Select>
              {when.offsetMinutes !== undefined ? (
                <Select data-clock-offset="" aria-label={t('auto.c.dueOffset')} value={String(when.offsetMinutes)}
                  onChange={(e) => set('when', { kind: 'dueReached', offsetMinutes: Number(e.target.value) })}>
                  {Array.from(new Set([-1440, -720, -240, -120, -60, -30, -15, -10, -5, -1, 0, 1, 5, 10, 15, 30, 60, 120, 240, 720, 1440, when.offsetMinutes])).sort((a, b) => a - b).map((n) => (
                    <option key={n} value={n}>{clockText(n)}</option>
                  ))}
                </Select>
              ) : (
                <Select value={String(when.offsetDays ?? 0)} onChange={(e) => set('when', { kind: 'dueReached', offsetDays: Number(e.target.value) })} aria-label={t('auto.c.dueOffset')} data-when-offset="">
                  {[-14, -7, -5, -3, -2, -1, 0, 1, 2, 3, 7].map((n) => (
                    <option key={n} value={n}>
                      {offsetText(n)}
                    </option>
                  ))}
                </Select>
              )}
            </>
          )}
          {when.kind === 'fieldChanged' && (
            <Select value={when.fieldId ?? ''} onChange={(e) => set('when', { kind: 'fieldChanged', fieldId: e.target.value || null })} aria-label={t('auto.c.chooseField')} data-when-field="">
              <option value="">{t('auto.c.chooseField')}</option>
              {snapshot.fields.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </Select>
          )}
        </div>
        {when.kind === 'created' && (
          <div className="space-y-1 text-sm" data-when-from="">
            <p className="text-xs text-zinc-500">{t('auto.c.fromHint')}</p>
            <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
              {TASK_ORIGINS.map((o) => {
                const from = when.from ?? DEFAULT_TASK_ORIGINS;
                return (
                  <label key={o} className="flex items-center gap-2">
                    <input type="checkbox" checked={from.includes(o)} onChange={(e) => set('when', { kind: 'created', from: TASK_ORIGINS.filter((x) => (x === o ? e.target.checked : from.includes(x))) })} data-origin={o} />
                    {t(`auto.c.origin.${o}` as MessageKey)}
                  </label>
                );
              })}
            </div>
            {!(when.from ?? DEFAULT_TASK_ORIGINS).length && <p className="text-xs text-red-600">{t('auto.c.fromNone')}</p>}
          </div>
        )}
        {when.kind === 'dueReached' && <p className="text-xs text-zinc-500">{t(when.offsetMinutes === undefined ? 'auto.c.dailyHint' : 'auto.clock.hint')}</p>}
      </fieldset>
      <fieldset className="space-y-2 rounded-lg bg-zinc-50 p-2 dark:bg-zinc-900">
        <legend className="text-xs font-semibold tracking-wide text-zinc-500 uppercase">{t('auto.c.if')}</legend>
        <div className={row}>
          {snapshot.lists.length > 1 && (
            <Select value={cond.listId ?? ''} onChange={(e) => set('if', { ...cond, listId: e.target.value || null })} aria-label={t('auto.f.list')}>
              <option value="">{t('auto.c.anyList')}</option>
              {snapshot.lists.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name ?? t('list.default')}
                </option>
              ))}
            </Select>
          )}
          {snapshot.areas.length > 0 && (
            <Select value={cond.areaId ?? ''} onChange={(e) => set('if', { ...cond, areaId: e.target.value || null })} aria-label={t('auto.f.area')}>
              <option value="">{t('auto.c.anyArea')}</option>
              {snapshot.areas.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          )}
          {snapshot.labels.length > 0 && (
            <Select value={cond.labelId ?? ''} onChange={(e) => set('if', { ...cond, labelId: e.target.value || null })} aria-label={t('auto.f.label2')}>
              <option value="">{t('auto.c.anyLabel')}</option>
              {snapshot.labels.map((l) => (
                <option key={l.id} value={l.id}>
                  {t('auto.c.withLabel', { name: l.name })}
                </option>
              ))}
            </Select>
          )}
          <label className="flex min-h-10 items-center gap-2">
            <input type="checkbox" checked={cond.openOnly} onChange={(e) => set('if', { ...cond, openOnly: e.target.checked })} /> {t('auto.c.openOnly')}
          </label>
        </div>
      </fieldset>
      <fieldset className="space-y-2 rounded-lg bg-zinc-50 p-2 dark:bg-zinc-900">
        <legend className="text-xs font-semibold tracking-wide text-zinc-500 uppercase">{t('auto.c.then')}</legend>
        {then.map((a, i) => (
          <div key={i} className={`${row} border-b border-zinc-200 pb-2 last:border-0 dark:border-zinc-800`} data-action={a.kind}>
            <Select value={a.kind === 'column' ? 'status' : a.kind} onChange={(e) => setAction(i, ACTION_DEFAULTS[e.target.value as keyof typeof ACTION_DEFAULTS])} aria-label={t('auto.c.action', { n: i + 1 })}>
              {(Object.keys(ACTION_DEFAULTS) as (keyof typeof ACTION_DEFAULTS)[]).map((k) => (
                <option key={k} value={k}>
                  {t(`auto.c.a.${k}` as MessageKey)}
                </option>
              ))}
            </Select>
            {(a.kind === 'status' || a.kind === 'column') && (() => {
              // ADR 0299: ‘Final column’ applies in any list, whatever the column is called there; fixed columns belong to an expiration
              const own = snapshot.lists.find((l) => l.id === cond.listId);
              const workflowOf = own?.ownWorkflow ? cond.listId : null;
              return (
                <Select value={a.kind === 'column' ? `role:${a.role}` : (a.statusId ?? '')} onChange={(e) => { const v = e.target.value; setAction(i, v.startsWith('role:') ? { kind: 'column', role: v.slice(5) as 'done' | 'open' } : { kind: 'status', statusId: v || null }); }} aria-label={t('auto.c.column')} data-column-select="">
                  <option value="">{t('auto.c.chooseColumn')}</option>
                  <optgroup label={t('auto.c.anyListColumns')}>
                    <option value="role:done">{t('auto.c.roleDone')}</option>
                    <option value="role:open">{t('auto.c.roleOpen')}</option>
                  </optgroup>
                  <optgroup label={own?.ownWorkflow ? t('auto.c.columnsOf', { name: own.name ?? t('list.default') }) : t('auto.c.columnsDefault')}>
                    {snapshot.statuses.filter((s) => (s.listId ?? null) === workflowOf).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </optgroup>
                </Select>
              );
            })()}
            {a.kind === 'assign' && person(a.to, (v) => setAction(i, { ...a, to: v as AssignTo }), t('auto.f.assignTo'))}
            {a.kind === 'due' && (
              <>
                <span className="w-20">
                  <Input type="number" min={0} max={60} value={a.inWorkdays} onChange={(e) => setAction(i, { ...a, inWorkdays: Math.max(0, Math.min(60, Number(e.target.value) || 0)) })} aria-label={t('auto.c.workdays')} />
                </span>
                <span>{t('auto.c.workdaysAfter')}</span>
                <label className="flex min-h-10 items-center gap-2">
                  <input type="checkbox" checked={a.onlyIfEmpty !== false} onChange={(e) => setAction(i, { ...a, onlyIfEmpty: e.target.checked })} /> {t('auto.c.onlyIfEmpty')}
                </label>
              </>
            )}
            {a.kind === 'label' && (
              <Select value={a.labelId ?? ''} onChange={(e) => setAction(i, { ...a, labelId: e.target.value || null })} aria-label={t('auto.f.label2')}>
                <option value="">{t('auto.c.chooseLabel')}</option>
                {snapshot.labels.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </Select>
            )}
            {a.kind === 'notify' && (
              <>
                {person(a.to, (v) => setAction(i, { ...a, to: v }), t('auto.c.recipient'), true)}
                <Input value={a.text} maxLength={200} onChange={(e) => setAction(i, { ...a, text: e.target.value })} aria-label={t('auto.c.text')} className="min-w-0 flex-1" />
              </>
            )}
            {a.kind === 'nextStep' && (
              <>
                <Input value={a.title} maxLength={300} onChange={(e) => setAction(i, { ...a, title: e.target.value })} aria-label={t('auto.f.title')} className="min-w-0 flex-1" />
                {person(a.assignTo, (v) => setAction(i, { ...a, assignTo: v as AssignTo }), t('auto.f.assignTo'))}
              </>
            )}
            {then.length > 1 && (
              <Button variant="ghost" onClick={() => set('then', then.filter((_, j) => j !== i))} aria-label={t('auto.c.removeAction', { n: i + 1 })}>
                ×
              </Button>
            )}
          </div>
        ))}
        {then.length < 3 && (
          <Button variant="ghost" onClick={() => set('then', [...then, ACTION_DEFAULTS.notify])} data-add-action="">
            {t('auto.c.addAction')}
          </Button>
        )}
      </fieldset>
      <p className="text-xs text-zinc-500">{t('auto.c.limits')}</p>
    </div>
  );
}

function RuleEditor({ snapshot, recipe, rule, initialListId, onDone }: { snapshot: ProjectSnapshotDto; recipe: RecipeKey; rule?: AutomationRuleDto; initialListId?: string; onDone: () => void }) {
  const pid = snapshot.project.id;
  const [name, setName] = useState(rule?.name ?? t(`auto.r.${recipe}.name` as MessageKey));
  const [p, setP] = useState<P>({ ...DEFAULTS[recipe], ...(!rule && initialListId && recipe === 'A14' ? { if: { ...(DEFAULTS.A14.if as object), listId: initialListId } } : {}), ...(rule?.params ?? {}) });
  const timed = recipe === 'A14' && (p.when as When | undefined)?.offsetMinutes !== undefined;
  const [pv, setPv] = useState<AutomationPreviewDto | null>(null);
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  const set = (k: string, v: unknown) => (request.current++, setP((x) => ({ ...x, [k]: v })), setPv(null));
  const people = snapshot.members.filter((m) => m.role !== 'guest');
  const forms = useQuery({ queryKey: key(pid, 'forms'), queryFn: () => api.get<{ items: { id: string; title: string }[] }>(`/api/projects/${pid}/forms`), enabled: (recipe === 'A01' || recipe === 'A09') && snapshot.project.tools.includes('intake') });
  async function preview(approvalFollowUp = false) {
    const seq = ++request.current;
    setPv(null);
    try {
      const result = await api.post<AutomationPreviewDto>(`/api/projects/${pid}/automations/preview`, { recipe, params: p, approvalFollowUp });
      if (seq === request.current) setPv(approvalFollowUp && !result.target && !result.approvalFollowUp ? { ...result, reason: t('auto.c.followEmpty') } : result);
    } catch (e) {
      fail(e);
    }
  }
  async function save() {
    setBusy(true);
    try {
      if (rule) await api.patch(`/api/automations/${rule.id}`, { opId: newOpId(), expectedVersion: rule.version, patch: { name: name.trim(), params: p } });
      else await api.post(`/api/projects/${pid}/automations`, { opId: newOpId(), id: newUuid(), recipe, name: name.trim(), params: p, state: 'active' });
      toast(t('auto.saved'));
      onDone();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }
  const sel = (k: string, opts: { value: string; label: string }[], label: string, empty?: string) => (
    <label className="flex flex-wrap items-center gap-2 text-sm">
      <span className="min-w-36">{label}</span>
      <Select value={(p[k] as string | null) ?? ''} onChange={(e) => set(k, e.target.value || null)} aria-label={label}>
        {empty !== undefined && <option value="">{empty}</option>}
        {opts.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </Select>
    </label>
  );
  const text = (k: string, label: string, max = 300) => (
    <label className="flex flex-wrap items-center gap-2 text-sm">
      <span className="min-w-36">{label}</span>
      <Input value={(p[k] as string | null) ?? ''} onChange={(e) => set(k, e.target.value || null)} maxLength={max} aria-label={label} className="min-w-0 flex-1" />
    </label>
  );
  const num = (k: string, label: string, allowEmpty = true) => (
    <label className="flex flex-wrap items-center gap-2 text-sm">
      <span className="min-w-36">{label}</span>
      <span className="w-24">
        <Input type="number" min={0} max={60} value={(p[k] as number | null) ?? ''} onChange={(e) => set(k, e.target.value === '' ? (allowEmpty ? null : 0) : Number(e.target.value))} aria-label={label} />
      </span>
    </label>
  );
  const lines = (k: string, label: string) => (
    <label className="block space-y-1 text-sm">
      <span>{label}</span>
      <textarea value={((p[k] as string[]) ?? []).join('\n')} onChange={(e) => set(k, e.target.value.split('\n').map((x) => x.trim()).filter(Boolean))} rows={3} aria-label={label} className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-base sm:text-sm dark:border-zinc-700 dark:bg-zinc-900" />
    </label>
  );
  const assign = (k: string, label: string, actor = true) => {
    const v = (p[k] as AssignTo | undefined) ?? { kind: 'none' };
    const value = v.kind === 'person' ? `p:${v.userId}` : v.kind;
    return (
      <label className="flex flex-wrap items-center gap-2 text-sm">
        <span className="min-w-36">{label}</span>
        <Select value={value} onChange={(e) => set(k, e.target.value.startsWith('p:') ? { kind: 'person', userId: e.target.value.slice(2) } : { kind: e.target.value })} aria-label={label}>
          <option value="none">{t('auto.assign.none')}</option>
          {actor && <option value="actor">{t('auto.assign.actor')}</option>}
          {people.map((m) => (
            <option key={m.userId} value={`p:${m.userId}`}>
              {m.name}
            </option>
          ))}
        </Select>
      </label>
    );
  };
  const lists = snapshot.lists.map((l) => ({ value: l.id, label: l.name ?? t('list.default') }));
  return (
    <div className="space-y-3 rounded-xl border border-[var(--color-accent)]/40 p-3" data-rule-editor={recipe}>
      <p className="text-sm font-medium">{t(`auto.r.${recipe}.sentence` as MessageKey)}</p>
      <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} aria-label={t('auto.name')} />
      {recipe === 'A01' && (
        <>
          {sel('source', [{ value: 'any', label: t('auto.src.any') }, { value: 'form', label: t('auto.src.form') }, { value: 'mail', label: t('auto.src.mail') }], t('auto.f.source'))}
          {sel('formId', (forms.data?.items ?? []).map((f) => ({ value: f.id, label: f.title })), t('auto.f.form'), t('auto.any'))}
          {text('field', t('auto.f.field'), 40)}
          {text('equals', t('auto.f.equals'), 200)}
          {text('subjectContains', t('auto.f.subjectContains'), 200)}
          {sel('areaId', snapshot.areas.map((a) => ({ value: a.id, label: a.name })), t('auto.f.area'), t('auto.keep'))}
          {sel('assigneeId', people.filter((m) => m.role === 'lead' || !m.profile || m.profile.access === 'edit').map((m) => ({ value: m.userId, label: m.name })), t('auto.f.assignee'), t('auto.keep'))}
        </>
      )}
      {recipe === 'A03' && (
        <>
          {text('label', t('auto.f.label'), 60)}
          {text('title', t('auto.f.title'))}
          {lines('checklist', t('auto.f.checklist'))}
          {sel('listId', lists, t('auto.f.list'), t('auto.firstList'))}
          {assign('assignTo', t('auto.f.assignTo'))}
          {num('dueInWorkdays', t('auto.f.due'))}
          <label className="flex min-h-10 items-center gap-2 text-sm">
            <input type="checkbox" checked={p.once === true} onChange={(e) => set('once', e.target.checked)} /> {t('auto.f.once')}
          </label>
        </>
      )}
      {recipe === 'A04' && (
        <>
          {sel('statusId', snapshot.statuses.filter((s) => s.category !== 'done').map((s) => ({ value: s.id, label: s.name })), t('auto.f.status'), t('auto.keep'))}
          {sel('labelId', snapshot.labels.map((l) => ({ value: l.id, label: l.name })), t('auto.f.label2'), t('auto.keep'))}
        </>
      )}
      {recipe === 'A05' && (
        <>
          {assign('assignTo', t('auto.f.reviewer'), false)}
          {num('dueInWorkdays', t('auto.f.due'))}
          {sel('listId', lists, t('auto.f.list'), t('auto.sameArea'))}
        </>
      )}
      {recipe === 'A06' && (
        <>
          {sel('assignTo', [{ value: 'requester', label: t('auto.assign.requester') }, { value: 'none', label: t('auto.assign.none') }], t('auto.f.assignTo'))}
          {num('dueInWorkdays', t('auto.f.due'))}
        </>
      )}
      {recipe === 'A07' && (
        <>
          {text('label', t('auto.f.label'), 60)}
          <fieldset className="flex flex-wrap gap-3 text-sm">
            <legend className="mb-1 text-sm">{t('auto.f.require')}</legend>
            {(['assignee', 'due', 'description'] as const).map((x) => (
              <label key={x} className="flex min-h-10 items-center gap-2">
                <input type="checkbox" checked={((p.require as string[]) ?? []).includes(x)} onChange={(e) => set('require', e.target.checked ? [...((p.require as string[]) ?? []), x] : ((p.require as string[]) ?? []).filter((y) => y !== x))} /> {t(`auto.req.${x}` as MessageKey)}
              </label>
            ))}
          </fieldset>
          <label className="flex min-h-10 items-center gap-2 text-sm">
            <input type="checkbox" checked={p.note === true} onChange={(e) => set('note', e.target.checked)} /> {t('auto.f.note')}
          </label>
          {text('followUpTitle', t('auto.f.followUp'))}
          {assign('followUpAssignTo', t('auto.f.assignTo'))}
        </>
      )}
      {recipe === 'A08' && (
        <>
          {sel('anchor', [{ value: 'milestones', label: t('auto.anchor.milestones') }], t('auto.f.anchor'))}
          {num('workdays', t('auto.f.before'), false)}
        </>
      )}
      {recipe === 'A02' && (
        <>
          {num('workdays', t('auto.f.waitDays'), false)}
          {assign('fallback', t('auto.f.fallback'), false)}
        </>
      )}
      {recipe === 'A13' && (
        <>
          <fieldset className="flex flex-wrap gap-3 text-sm">
            <legend className="mb-1 text-sm">{t('auto.f.kinds')}</legend>
            {(['approval', 'decision'] as const).map((x) => (
              <label key={x} className="flex min-h-10 items-center gap-2">
                <input
                  type="checkbox"
                  checked={((p.kinds as string[]) ?? []).includes(x)}
                  onChange={(e) => set('kinds', e.target.checked ? [...((p.kinds as string[]) ?? []), x] : ((p.kinds as string[]) ?? []).filter((y) => y !== x))}
                />{' '}
                {t(`auto.kind.${x}` as MessageKey)}
              </label>
            ))}
          </fieldset>
          {num('escalateAfter', t('auto.f.escalateAfter'))}
          {sel('escalateTo', [{ value: 'requester', label: t('auto.esc.requester') }, { value: 'leads', label: t('auto.esc.leads') }], t('auto.f.escalateTo'))}
        </>
      )}
      {recipe === 'A09' && (
        <>
          {sel('formId', (forms.data?.items ?? []).map((f) => ({ value: f.id, label: f.title })), t('auto.f.formRequired'), t('auto.chooseForm'))}
          {text('field', t('auto.f.field'), 40)}
          {text('equals', t('auto.f.equals'), 200)}
          {text('title', t('auto.f.title'))}
          {lines('checklist', t('auto.f.checklist'))}
          {assign('assignTo', t('auto.f.assignTo'), false)}
          {num('dueInWorkdays', t('auto.f.due'))}
          {sel('listId', lists, t('auto.f.list'), t('auto.sameArea'))}
        </>
      )}
      {recipe === 'A11' && (
        <>
          <label className="flex flex-wrap items-center gap-2 text-sm">
            <span className="min-w-36">{t('auto.f.minEuro')}</span>
            <span className="w-32">
              <Input type="number" min={0} step={1} value={p.minCents === null || p.minCents === undefined ? '' : String((p.minCents as number) / 100)} onChange={(e) => set('minCents', e.target.value === '' ? null : Math.round(Number(e.target.value) * 100))} aria-label={t('auto.f.minEuro')} />
            </span>
          </label>
          <label className="flex min-h-10 items-center gap-2 text-sm">
            <input type="checkbox" checked={p.overPlan === true} onChange={(e) => set('overPlan', e.target.checked)} /> {t('auto.f.overPlan')}
          </label>
          <label className="flex flex-wrap items-center gap-2 text-sm">
            <span className="min-w-36">{t('auto.f.budgetNotify')}</span>
            <Select
              value={(p.notify as AssignTo | undefined)?.kind === 'person' ? `p:${(p.notify as { userId: string }).userId}` : 'none'}
              onChange={(e) => set('notify', e.target.value.startsWith('p:') ? { kind: 'person', userId: e.target.value.slice(2) } : { kind: 'none' })}
              aria-label={t('auto.f.budgetNotify')}
            >
              <option value="none">{t('auto.f.budgetNotifyDefault')}</option>
              {people.filter((m) => m.role === 'lead' || !m.profile || m.profile.access === 'edit').map((m) => (
                <option key={m.userId} value={`p:${m.userId}`}>
                  {m.name}
                </option>
              ))}
            </Select>
          </label>
        </>
      )}
      {recipe === 'A12' && (
        <>
          {num('workdays', t('auto.f.waitDays'), false)}
          {assign('fallback', t('auto.f.fallback'), false)}
          <label className="block space-y-1 text-sm">
            <span>{t('auto.f.draft')}</span>
            <textarea value={(p.draft as string) ?? ''} onChange={(e) => set('draft', e.target.value)} rows={4} maxLength={2000} aria-label={t('auto.f.draft')} className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-base sm:text-sm dark:border-zinc-700 dark:bg-zinc-900" />
          </label>
        </>
      )}
      {recipe === 'A14' && <CustomRule snapshot={snapshot} p={p} set={set} />}
      {recipe === 'A10' && (
        <>
          {text('title', t('auto.f.title'))}
          {lines('checklist', t('auto.f.checklist'))}
          {assign('assignTo', t('auto.f.assignTo'))}
          {num('dueInWorkdays', t('auto.f.due'))}
        </>
      )}
      {pv && (
        <div className="rounded-lg bg-zinc-50 p-2 text-sm dark:bg-zinc-900" data-rule-preview={pv.wouldRun ? 'run' : 'no'}>
          {pv.schedule && <p data-clock-preview="">{t('auto.clock.planned')} · {instant(pv.schedule.at, pv.schedule.zone)} ({pv.schedule.zone})</p>}
          {pv.approvalFollowUp && <p className="font-medium">{t('auto.c.followSource')}</p>}
          {pv.target?.title && <p className="text-xs text-zinc-500">{t('auto.example', { title: pv.target.title })}</p>}
          {pv.wouldRun ? (
            <ul className="list-disc pl-4">
              {pv.effects.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          ) : (
            <p>{pv.reason}</p>
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => void preview()}>
          {t('auto.preview')}
        </Button>
        {recipe === 'A14' && (p.when as { kind?: A14When } | undefined)?.kind === 'created' && (
          <Button variant="secondary" onClick={() => void preview(true)}>{t('auto.c.followPreview')}</Button>
        )}
        <Button variant="primary" busy={busy} disabled={!name.trim() || (timed && !pv)} onClick={() => void save()}>
          {rule ? t('auto.saveChange') : t('auto.create')}
        </Button>
        <Button variant="ghost" onClick={onDone}>
          {t('common.cancel')}
        </Button>
      </div>
      <p className="text-xs text-zinc-500">{t('auto.never')}</p>
    </div>
  );
}
