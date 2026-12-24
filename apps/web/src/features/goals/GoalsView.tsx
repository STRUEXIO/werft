import { JournalCapture } from '../journal/JournalCapture.js';
import '../../i18n/deLazy.js';
import { EmptyState, FilterBar, FilterChip, ToolHeader } from '../../ui/Tool.js';
import { LoadError, ViewSkeleton } from '../../ui/Skeleton.js';
import { useState, type FormEvent } from 'react';
import { Num, Ring, Sparkline } from '../../ui/charts.js';
import { GoalInsights, type RiskCell } from './GoalInsights.js';
import { useInsights } from '../../platform/display.js';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Gauge, ListChecks, Lock, Plus, ShieldAlert, Target } from 'lucide-react';
import { DetailSection } from '../../ui/DetailSection.js';
import { DetailHead } from '../../ui/DetailHead.js';
import { AreaOriginChip, AreaPath } from '../areas/areaOrigin.js';
import { track } from '../../platform/saveStatus.js';
import type { AreaDto, GoalDto, GoalsDto, GoalState, ProjectSnapshotDto, RiskDto, RiskState } from '@werft/contracts';
import { todayIn } from '@werft/domain';
import { t, type MessageKey, locale, parseDecimal } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { useRights } from '../../platform/rights.js';
import { safeListHandled } from '../../platform/derive.js';
import { toast } from '../../platform/toast.js';
import { stepAttrs } from '../../ui/ListStepper.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Field, Input, Select } from '../../ui/ui.js';
import { areaMatcher, newAreaId, type AreaFilter } from '../areas/areaActions.js';
import { Linked } from '../project/Linked.js';

/**
 * Ziele & Risiken (W6/G11, ADR 0084): zwei einfache Register mit Historie. Erledigte Maßnahmen sagen nichts über die
 * Zielerreichung; Risiken werden in drei verständlichen Stufen eingeschätzt – ohne errechneten Wert.
 */
const key = (pid: string, ...rest: unknown[]) => ['p', pid, 'goals', ...rest];
const fail = (e: unknown) => toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
const reload = (pid: string) => void queryClient.invalidateQueries({ queryKey: key(pid) });
const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(locale, { day: '2-digit', month: '2-digit', year: 'numeric' });
const num = (v: number | null, unit?: string | null) => (v === null ? '–' : `${v.toLocaleString(locale)}${unit ? ` ${unit}` : ''}`);
const parseNum = (s: string): number | null | undefined => {
  if (!s.trim()) return null;
  return parseDecimal(s) ?? undefined;
};
const LEVELS = [1, 2, 3] as const;
const level = (n: number) => t(`goals.level.${n}` as MessageKey);

export function GoalsView({ snapshot, areas, areaFilter, goalId, riskId, onOpenTask }: { snapshot: ProjectSnapshotDto; areas: AreaDto[]; areaFilter?: AreaFilter; goalId?: string; riskId?: string; onOpenTask: (id: string) => void }) {
  const pid = snapshot.project.id;
  const rights = useRights();
  const navigate = useNavigate();
  const q = useQuery({ queryKey: key(pid), queryFn: () => api.get<GoalsDto>(`/api/projects/${pid}/goals`), enabled: !rights.guest });
  const [creating, setCreating] = useState<null | 'goal' | 'risk'>(null);
  const [onlyOpen, setOnlyOpen] = useState(false);
  const [cell, setCell] = useState<RiskCell | null>(null);
  const insights = useInsights('goals');
  const match = areaMatcher(areas, areaFilter ?? 'alle');
  const open = (s: { ziel?: string; risiko?: string }) => void navigate({ to: '/p/$projectId/ziele', params: { projectId: pid }, search: s });
  if (rights.guest)
    return (
      <EmptyState>
        <Lock className="mx-auto mb-2 size-5" aria-hidden />
        {t('goals.locked')}
      </EmptyState>
    );
  if (!q.data) return (q.error ? <LoadError onRetry={() => void q.refetch()} /> : <ViewSkeleton kind="cards" />);
  const allGoals = q.data.goals.filter((g) => match(g.areaId));
  const allRisks = q.data.risks.filter((r) => match(r.areaId));
  // ADR 0132: Sicht „nur offene“ erst bei vielen Einträgen; kleine Projekte bekommen keine zwei großen leeren Blöcke
  const many = allGoals.length + allRisks.length > 6;
  const goals = many && onlyOpen ? allGoals.filter((g) => g.state === 'open') : allGoals;
  const risks = (many && onlyOpen ? allRisks.filter((r) => r.state !== 'closed') : allRisks).filter((r) => !cell || !insights || (r.state !== 'closed' && r.probability === cell.p && r.severity === cell.s));
  const nothing = allGoals.length === 0 && allRisks.length === 0;
  const goal = goalId ? q.data.goals.find((g) => g.id === goalId) : undefined;
  const risk = riskId ? q.data.risks.find((r) => r.id === riskId) : undefined;
  // ADR 0360: Ziele und Risiken teilen die Wahl Seitenleiste/Vollbild; Blättern geht über beide Listen
  const stepTo = (id: string) => open(q.data.goals.some((g) => g.id === id) ? { ziel: id } : { risiko: id });
  const canEdit = q.data.canEdit;
  const members = snapshot.members.filter((m) => m.role !== 'guest' && !m.viaLink);
  const nameOf = (id: string | null) => (id ? (members.find((m) => m.userId === id)?.name ?? '?') : null);
  return (
    <div className="space-y-6" data-goals="">
      {many && (
        <ToolHeader
          filters={
            <FilterBar label={t('goals.filter')} active={onlyOpen ? 1 : 0} onReset={() => setOnlyOpen(false)} result={t('goals.shown', { n: goals.length + risks.length, all: allGoals.length + allRisks.length })}>
              <FilterChip pressed={onlyOpen} onToggle={() => setOnlyOpen((v) => !v)} data-goals-open-only="">
                {t('goals.onlyOpen')}
              </FilterChip>
            </FilterBar>
          }
        />
      )}
      {nothing && (
        <EmptyState
          data-goals-empty=""
          action={
            canEdit ? (
              <div className="flex flex-wrap justify-center gap-2">
                <Button variant="primary" onClick={() => setCreating('goal')} data-goal-new="">
                  <Plus className="size-4" aria-hidden /> {t('goals.newGoal')}
                </Button>
                <Button onClick={() => setCreating('risk')} data-risk-new="">
                  <Plus className="size-4" aria-hidden /> {t('goals.newRisk')}
                </Button>
              </div>
            ) : undefined
          }
        >
          <span className="block font-medium text-zinc-900 dark:text-zinc-100">{t('goals.emptyBoth')}</span>
          <span className="mt-1 block">{t('goals.goalIntro')}</span>
        </EmptyState>
      )}
      {/* ADR 0246: goals and risks at a glance – hideable; a matrix cell filters the risks below */}
      {!nothing && <GoalInsights goals={allGoals} risks={allRisks} cell={cell} onCell={setCell} />}
      {!nothing && (
      <>
      <section className="space-y-3">
        <div className="tool-section-head">
          <h2 className="flex flex-1 items-center gap-2 text-base font-semibold">
            <Target className="size-4" aria-hidden /> {t('goals.goals')}
          </h2>
          {canEdit && (
            <Button variant="primary" onClick={() => setCreating('goal')} data-goal-new="">
              <Plus className="size-4" aria-hidden /> {t('goals.newGoal')}
            </Button>
          )}
        </div>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('goals.goalIntro')}</p>
        {goals.length === 0 ? (
          <p className="text-sm text-zinc-500">{t('goals.noGoals')}</p>
        ) : (
          <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
            {goals.map((g) => (
              <li key={g.id}>
                <button type="button" onClick={() => open({ ziel: g.id })} className="flex w-full items-center gap-3 px-3 py-3 text-left text-sm hover:bg-zinc-50 dark:hover:bg-zinc-900" data-goal={g.title} {...stepAttrs('goal', g.id)}>
                  <GoalRing g={g} size={52} />
                  <span className="block min-w-0 flex-1 space-y-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 truncate font-medium">{g.title}</span>
                    <AreaOriginChip static areaId={g.areaId} className="max-w-40" />
                    <GoalChip state={g.state} />
                  </span>
                  <span className="flex items-center gap-3">
                    <span className="min-w-0 flex-1"><Progress g={g} /></span>
                    {/* ADR 0246: measurements over time */}
                    {insights && g.measurements.length > 1 && <Sparkline values={[...g.measurements].sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt)).map((m) => m.value)} width={88} height={26} zero={false} />}
                  </span>
                  <span className="block text-xs text-zinc-500">
                    {[g.dueDate ? t('goals.until', { date: day(g.dueDate) }) : null, nameOf(g.ownerId), g.measures.total ? t('goals.measuresCount', { done: g.measures.done, total: g.measures.total }) : null].filter(Boolean).join(' · ')}
                  </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3">
        <div className="tool-section-head">
          <h2 className="flex flex-1 items-center gap-2 text-base font-semibold">
            <ShieldAlert className="size-4" aria-hidden /> {t('goals.risks')}
          </h2>
          {canEdit && (
            <Button onClick={() => setCreating('risk')} data-risk-new="">
              <Plus className="size-4" aria-hidden /> {t('goals.newRisk')}
            </Button>
          )}
        </div>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('goals.riskIntro')}</p>
        {cell && insights && (
          <p className="flex flex-wrap items-center gap-2 text-sm" data-risk-cell-filter="">
            <span className="rounded-full bg-zinc-100 px-2 py-0.5 dark:bg-zinc-800">{t('insights.goals.cellFilter', { p: level(cell.p), s: level(cell.s) })}</span>
            <Button variant="ghost" onClick={() => setCell(null)}>
              {t('insights.goals.cellReset')}
            </Button>
          </p>
        )}
        {risks.length === 0 ? (
          <p className="text-sm text-zinc-500">{t('goals.noRisks')}</p>
        ) : (
          <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
            {risks.map((r) => (
              <li key={r.id}>
                <button type="button" onClick={() => open({ risiko: r.id })} className="w-full space-y-1 px-3 py-3 text-left text-sm hover:bg-zinc-50 dark:hover:bg-zinc-900" data-risk={r.title} {...stepAttrs('goal', r.id)}>
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 truncate font-medium">{r.title}</span>
                    <AreaOriginChip static areaId={r.areaId} className="max-w-40" />
                    <RiskChip state={r.state} />
                  </span>
                  <span className="block text-xs">{t('goals.assessment', { p: level(r.probability), s: level(r.severity) })}</span>
                  <span className="block text-xs text-zinc-500">
                    {[r.nextReview ? t(r.reviewDue ? 'goals.reviewDue' : 'goals.nextReview', { date: day(r.nextReview) }) : null, nameOf(r.ownerId), r.measures.total ? t('goals.measuresCount', { done: r.measures.done, total: r.measures.total }) : null].filter(Boolean).join(' · ')}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      </>
      )}

      {creating === 'goal' && (
        <Sheet open onClose={() => setCreating(null)} title={t('goals.newGoal')}>
          <GoalForm pid={pid} areas={areas} members={members} defaultArea={newAreaId(areaFilter ?? 'alle')} onDone={(id) => (setCreating(null), id && open({ ziel: id }))} />
        </Sheet>
      )}
      {creating === 'risk' && (
        <Sheet open onClose={() => setCreating(null)} title={t('goals.newRisk')}>
          <RiskForm pid={pid} areas={areas} members={members} defaultArea={newAreaId(areaFilter ?? 'alle')} onDone={(id) => (setCreating(null), id && open({ risiko: id }))} />
        </Sheet>
      )}
      {goal && (
        <Sheet open dock detail="goal" step={{ id: goal.id, onOpen: stepTo }} onClose={() => open({})} title={goal.title} wide tinted header={<DetailHead title={goal.title} meta={<><GoalChip state={goal.state} /><AreaPath areaId={goal.areaId} /></>} contentKey={`goal:${goal.id}`} />}>
          <GoalSheet pid={pid} snapshot={snapshot} goal={goal} canEdit={canEdit} nameOf={nameOf} onOpenTask={onOpenTask} />
        </Sheet>
      )}
      {risk && (
        <Sheet open dock detail="goal" step={{ id: risk.id, onOpen: stepTo }} onClose={() => open({})} title={risk.title} wide tinted header={<DetailHead title={risk.title} meta={<><RiskChip state={risk.state} /><AreaPath areaId={risk.areaId} /></>} contentKey={`risk:${risk.id}`} />}>
          <RiskSheet pid={pid} snapshot={snapshot} risk={risk} canEdit={canEdit} nameOf={nameOf} onOpenTask={onOpenTask} />
        </Sheet>
      )}
    </div>
  );
}

function GoalChip({ state }: { state: GoalState }) {
  const tone = state === 'achieved' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' : state === 'missed' ? 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300' : 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300';
  return (
    <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${tone}`} data-goal-state={state}>
      {t(`goals.gstate.${state}` as MessageKey)}
    </span>
  );
}

function RiskChip({ state }: { state: RiskState }) {
  const tone = state === 'closed' ? 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400' : state === 'watching' ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300' : 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300';
  return (
    <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${tone}`} data-risk-state={state}>
      {t(`goals.rstate.${state}` as MessageKey)}
    </span>
  );
}

/** Share of the way from baseline to target (measured values only, never from measures – ADR 0084). */
function shareOf(g: GoalDto): number | null {
  const cur = g.current?.value ?? null;
  return g.target !== null && cur !== null && g.baseline !== null && g.target !== g.baseline ? Math.max(0, Math.min(1, (cur - g.baseline) / (g.target - g.baseline))) : null;
}

/** ADR 0245: ring for the measured share; without a measurable target an empty placeholder keeps rows aligned. */
function GoalRing({ g, size }: { g: GoalDto; size: number }) {
  const share = shareOf(g);
  if (share === null) return <span aria-hidden className="shrink-0" style={{ width: size }} />;
  const pct = Math.round(share * 100);
  return (
    <Ring value={pct} max={100} size={size} stroke={size > 60 ? 8 : 6} label={t('goals.ringAlt', { pct })}>
      <span className={`${size > 60 ? 'text-lg' : 'text-xs'} font-semibold leading-none`}><Num value={pct} />%</span>
    </Ring>
  );
}

/** Messwert-Stand: Ausgangswert → aktuell → Zielwert (kein Aufgabenfortschritt) */
function Progress({ g }: { g: GoalDto }) {
  if (g.target === null && !g.current) return g.criterion ? <span className="block text-xs text-zinc-600 dark:text-zinc-400">{g.criterion}</span> : null;
  const cur = g.current?.value ?? null;
  const share = shareOf(g);
  return (
    <span className="block space-y-1" data-goal-progress="">
      <span className="block text-xs text-zinc-600 tabular-nums dark:text-zinc-400">{t('goals.values', { base: num(g.baseline, g.unit), cur: num(cur, g.unit), target: num(g.target, g.unit) })}</span>
      {share !== null && (
        <span className="block h-1.5 overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800" aria-hidden>
          <span className="chart-grow block h-full rounded-full" style={{ width: `${Math.round(share * 100)}%`, background: 'linear-gradient(90deg, var(--color-accent), color-mix(in srgb, var(--color-accent) 45%, #ffffff))' }} />
        </span>
      )}
    </span>
  );
}

type Member = { userId: string; name: string };

function GoalForm({ pid, areas, members, defaultArea, onDone }: { pid: string; areas: AreaDto[]; members: Member[]; defaultArea?: string | null; onDone: (id?: string) => void }) {
  const [f, setF] = useState({ title: '', criterion: '', unit: '', baseline: '', target: '', dueDate: '', ownerId: '', areaId: defaultArea ?? '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }));
  async function submit(e: FormEvent) {
    e.preventDefault();
    const baseline = parseNum(f.baseline);
    const target = parseNum(f.target);
    if (baseline === undefined || target === undefined) return setErr(t('goals.badNumber'));
    setBusy(true);
    try {
      const id = newUuid();
      await api.post(`/api/projects/${pid}/goals`, { opId: newOpId(), id, title: f.title.trim(), criterion: f.criterion.trim() || null, unit: f.unit.trim() || null, baseline, target, dueDate: f.dueDate || null, ownerId: f.ownerId || null, areaId: f.areaId || null });
      reload(pid);
      onDone(id);
    } catch (x) {
      fail(x);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-3" data-goal-form="">
      <Field label={t('goals.goalTitle')} hint={t('goals.goalTitleHint')}>
        <Input required autoFocus value={f.title} maxLength={300} onChange={(e) => set('title', e.target.value)} />
      </Field>
      <Field label={t('goals.criterion')}>
        <Input value={f.criterion} maxLength={1000} onChange={(e) => set('criterion', e.target.value)} />
      </Field>
      <div className="grid grid-cols-3 gap-3">
        <Field label={t('goals.baseline')} error={err ?? undefined}>
          <Input inputMode="decimal" value={f.baseline} onChange={(e) => (set('baseline', e.target.value), setErr(null))} />
        </Field>
        <Field label={t('goals.target')}>
          <Input inputMode="decimal" value={f.target} onChange={(e) => (set('target', e.target.value), setErr(null))} />
        </Field>
        <Field label={t('goals.unit')}>
          <Input value={f.unit} maxLength={40} onChange={(e) => set('unit', e.target.value)} />
        </Field>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t('goals.dueDate')}>
          <Input type="date" value={f.dueDate} onChange={(e) => set('dueDate', e.target.value)} />
        </Field>
        <OwnerSelect members={members} value={f.ownerId} onChange={(v) => set('ownerId', v)} />
        {areas.length > 0 && <AreaSelect areas={areas} value={f.areaId} onChange={(v) => set('areaId', v)} />}
      </div>
      <div className="flex justify-end">
        <Button type="submit" variant="primary" busy={busy}>
          {t('common.save')}
        </Button>
      </div>
    </form>
  );
}

function OwnerSelect({ members, value, onChange }: { members: Member[]; value: string; onChange: (v: string) => void }) {
  return (
    <Field label={t('goals.owner')}>
      <Select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t('goals.nobody')}</option>
        {members.map((m) => (
          <option key={m.userId} value={m.userId}>
            {m.name}
          </option>
        ))}
      </Select>
    </Field>
  );
}

function AreaSelect({ areas, value, onChange }: { areas: AreaDto[]; value: string; onChange: (v: string) => void }) {
  return (
    <Field label={t('goals.area')}>
      <Select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t('areas.all')}</option>
        {areas.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
      </Select>
    </Field>
  );
}

function LevelSelect({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <Field label={label}>
      <Select value={String(value)} onChange={(e) => onChange(Number(e.target.value))}>
        {LEVELS.map((n) => (
          <option key={n} value={n}>
            {level(n)}
          </option>
        ))}
      </Select>
    </Field>
  );
}

function RiskForm({ pid, areas, members, defaultArea, onDone }: { pid: string; areas: AreaDto[]; members: Member[]; defaultArea?: string | null; onDone: (id?: string) => void }) {
  const [f, setF] = useState({ title: '', cause: '', event: '', impact: '', probability: 2, severity: 2, ownerId: '', nextReview: '', areaId: defaultArea ?? '' });
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const id = newUuid();
      await api.post(`/api/projects/${pid}/risks`, { opId: newOpId(), id, title: f.title.trim(), cause: f.cause.trim() || null, event: f.event.trim() || null, impact: f.impact.trim() || null, probability: f.probability, severity: f.severity, ownerId: f.ownerId || null, nextReview: f.nextReview || null, areaId: f.areaId || null });
      reload(pid);
      onDone(id);
    } catch (x) {
      fail(x);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-3" data-risk-form="">
      <Field label={t('goals.riskTitle')}>
        <Input required autoFocus value={f.title} maxLength={300} onChange={(e) => setF({ ...f, title: e.target.value })} />
      </Field>
      <Field label={t('goals.cause')}>
        <Input value={f.cause} maxLength={2000} onChange={(e) => setF({ ...f, cause: e.target.value })} />
      </Field>
      <Field label={t('goals.event')}>
        <Input value={f.event} maxLength={2000} onChange={(e) => setF({ ...f, event: e.target.value })} />
      </Field>
      <Field label={t('goals.impact')}>
        <Input value={f.impact} maxLength={2000} onChange={(e) => setF({ ...f, impact: e.target.value })} />
      </Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <LevelSelect label={t('goals.probability')} value={f.probability} onChange={(v) => setF({ ...f, probability: v })} />
        <LevelSelect label={t('goals.severity')} value={f.severity} onChange={(v) => setF({ ...f, severity: v })} />
        <OwnerSelect members={members} value={f.ownerId} onChange={(v) => setF({ ...f, ownerId: v })} />
        <Field label={t('goals.nextReviewLabel')}>
          <Input type="date" value={f.nextReview} onChange={(e) => setF({ ...f, nextReview: e.target.value })} />
        </Field>
        {areas.length > 0 && <AreaSelect areas={areas} value={f.areaId} onChange={(v) => setF({ ...f, areaId: v })} />}
      </div>
      <p className="text-xs text-zinc-500">{t('goals.scaleHint')}</p>
      <div className="flex justify-end">
        <Button type="submit" variant="primary" busy={busy}>
          {t('common.save')}
        </Button>
      </div>
    </form>
  );
}

function MeasureAdd({ pid, kind, id }: { pid: string; kind: 'goal' | 'risk'; id: string }) {
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    await send(false);
  }
  async function send(safeList: boolean) {
    if (!title.trim()) return;
    setBusy(true);
    try {
      await api.post(`/api/projects/${pid}/${kind === 'goal' ? 'goals' : 'risks'}/${id}/measures`, { opId: newOpId(), title: title.trim(), ...(safeList ? { safeList } : {}) });
      setTitle('');
      reload(pid);
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'links'] });
      toast(t('goals.measureAdded'));
    } catch (x) {
      if (!safeListHandled(x, () => void send(true))) fail(x);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="flex gap-2" data-measure-form="">
      <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={500} placeholder={t('goals.measurePlaceholder')} aria-label={t('goals.measure')} className="min-w-0 flex-1" />
      <Button type="submit" busy={busy}>
        <Plus className="size-4" aria-hidden /> {t('goals.addMeasure')}
      </Button>
    </form>
  );
}

/** ADR 0091: Freigabe für Gäste im Statusbericht – eigene kleine Änderung, nur Titel und Stand werden sichtbar */
function SharedToggle({ pid, kind, item }: { pid: string; kind: 'goals' | 'risks'; item: { id: string; version: number; shared: boolean } }) {
  const [busy, setBusy] = useState(false);
  async function toggle(shared: boolean) {
    setBusy(true);
    try {
      // ADR 0176: Eigenschaft – Bestätigung im Kopf statt Toast
      await track(`${kind === 'goals' ? 'goal' : 'risk'}:${item.id}`, `${kind}.shared`, t('goals.shared'), api.patch(`/api/projects/${pid}/${kind}/${item.id}`, { opId: newOpId(), expectedVersion: item.version, patch: { shared } }), { projectId: pid });
      reload(pid);
    } catch (x) {
      fail(x);
    } finally {
      setBusy(false);
    }
  }
  return (
    <label className="flex min-h-11 items-start gap-2 text-sm">
      <input type="checkbox" className="mt-1 size-4" checked={item.shared} disabled={busy} onChange={(e) => void toggle(e.target.checked)} data-shared-toggle="" />
      <span>
        {t('goals.shared')}
        <span className="block text-xs text-zinc-500">{t('goals.sharedHint')}</span>
      </span>
    </label>
  );
}

function GoalSheet({ pid, snapshot, goal: g, canEdit, nameOf, onOpenTask }: { pid: string; snapshot: ProjectSnapshotDto; goal: GoalDto; canEdit: boolean; nameOf: (id: string | null) => string | null; onOpenTask: (id: string) => void }) {
  const [value, setValue] = useState('');
  const [date, setDate] = useState(() => todayIn('Europe/Berlin'));
  const [note, setNote] = useState('');
  const [state, setState] = useState<GoalState>(g.state);
  const [reason, setReason] = useState('');
  async function measure(e: FormEvent) {
    e.preventDefault();
    const v = parseNum(value);
    if (v === undefined || v === null) return toast(t('goals.badNumber'), { kind: 'error' });
    try {
      await api.post(`/api/projects/${pid}/goals/${g.id}/measurements`, { opId: newOpId(), id: newUuid(), value: v, date, note: note.trim() || null });
      setValue('');
      setNote('');
      reload(pid);
    } catch (x) {
      fail(x);
    }
  }
  async function saveState(e: FormEvent) {
    e.preventDefault();
    try {
      await track(`goal:${g.id}`, 'goals.state', t('goals.state'), api.patch(`/api/projects/${pid}/goals/${g.id}`, { opId: newOpId(), expectedVersion: g.version, patch: { state }, ...(reason.trim() ? { reason: reason.trim() } : {}) }), { projectId: pid });
      setReason('');
      reload(pid);
    } catch (x) {
      fail(x);
    }
  }
  return (
    <div className="space-y-4" data-goal-sheet="">
      {/* ADR 0176 (S4): Eigenschaften und Zustand · Bewertung (Messwerte, Stand) · Maßnahmen und verknüpfte Arbeit */}
      <DetailSection id={`goal-${g.id}-props`} title={t('goals.sec.props')} icon={Target} data-detail-section="eigenschaften" actions={<JournalCapture source={{ projectId: pid, kind: 'goal', id: g.id, title: g.title, areaId: g.areaId }} />}>
        {g.stateReason && <p className="text-xs text-zinc-500">{g.stateReason}</p>}
        {g.criterion ? <p className="text-sm">{t('goals.criterionIs', { text: g.criterion })}</p> : <p className="text-sm text-zinc-500">{t('goals.noCriterion')}</p>}
        <p className="text-sm text-zinc-700 dark:text-zinc-300">{[g.dueDate ? t('goals.until', { date: day(g.dueDate) }) : null, nameOf(g.ownerId)].filter(Boolean).join(' · ')}</p>
        {canEdit && <SharedToggle pid={pid} kind="goals" item={g} />}
      </DetailSection>
      <DetailSection id={`goal-${g.id}-rating`} title={t('goals.sec.rating')} icon={Gauge} count={g.measurements.length} data-detail-section="bewertung">
        <div className="flex items-center gap-4">
          <GoalRing g={g} size={80} />
          <div className="min-w-0 flex-1"><Progress g={g} /></div>
        </div>
        {canEdit && (
          <form onSubmit={(e) => void measure(e)} className="grid grid-cols-2 gap-2 sm:grid-cols-[8rem_10rem_minmax(0,1fr)_auto]" data-measurement-form="">
            <Input inputMode="decimal" required value={value} onChange={(e) => setValue(e.target.value)} placeholder={g.unit ?? t('goals.value')} aria-label={t('goals.value')} />
            <Input type="date" required value={date} onChange={(e) => setDate(e.target.value)} aria-label={t('goals.date')} />
            <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} placeholder={t('goals.notePlaceholder')} aria-label={t('goals.note')} className="col-span-2 sm:col-span-1" />
            <Button type="submit">{t('goals.addMeasurement')}</Button>
          </form>
        )}
        {g.measurements.length === 0 ? (
          <p className="text-sm text-zinc-500">{t('goals.noMeasurements')}</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {g.measurements.map((m) => (
              <li key={m.id} className="flex gap-3" data-measurement="">
                <span className="w-24 shrink-0 text-zinc-500">{day(m.date)}</span>
                <span className="font-medium tabular-nums">{num(m.value, g.unit)}</span>
                {m.note && <span className="min-w-0 truncate text-zinc-500">{m.note}</span>}
              </li>
            ))}
          </ul>
        )}
      {canEdit && (
        <form onSubmit={(e) => void saveState(e)} className="space-y-2 border-t border-zinc-200 pt-3 dark:border-zinc-800" data-goal-state-form="">
          <h4 className="text-sm font-medium">{t('goals.setState')}</h4>
          <p className="text-xs text-zinc-500">{t('goals.setStateHint')}</p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[12rem_minmax(0,1fr)_auto]">
            <Select value={state} onChange={(e) => setState(e.target.value as GoalState)} aria-label={t('goals.state')}>
              {(['open', 'achieved', 'missed', 'dropped'] as const).map((s) => (
                <option key={s} value={s}>
                  {t(`goals.gstate.${s}` as MessageKey)}
                </option>
              ))}
            </Select>
            <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} placeholder={t('goals.reasonPlaceholder')} aria-label={t('goals.reason')} />
            <Button type="submit" disabled={state === g.state}>
              {t('common.save')}
            </Button>
          </div>
        </form>
      )}
      </DetailSection>
      <DetailSection id={`goal-${g.id}-measures`} title={t('goals.measures')} icon={ListChecks} data-detail-section="massnahmen">
        <p className="text-xs text-zinc-500" data-measures-hint="">{t('goals.measuresHint', { done: g.measures.done, total: g.measures.total })}</p>
        {canEdit && <MeasureAdd pid={pid} kind="goal" id={g.id} />}
        <Linked projectId={pid} self={{ kind: 'goal', id: g.id }} tools={snapshot.project.tools} projectKey={snapshot.project.key} onOpenTask={onOpenTask} />
      </DetailSection>
    </div>
  );
}

function RiskSheet({ pid, snapshot, risk: r, canEdit, nameOf, onOpenTask }: { pid: string; snapshot: ProjectSnapshotDto; risk: RiskDto; canEdit: boolean; nameOf: (id: string | null) => string | null; onOpenTask: (id: string) => void }) {
  const [f, setF] = useState({ probability: r.probability, severity: r.severity, state: r.state, nextReview: r.nextReview ?? '', note: '' });
  async function review(e: FormEvent) {
    e.preventDefault();
    try {
      await api.post(`/api/projects/${pid}/risks/${r.id}/review`, { opId: newOpId(), expectedVersion: r.version, probability: f.probability, severity: f.severity, state: f.state, nextReview: f.nextReview || null, note: f.note.trim() || null });
      setF((x) => ({ ...x, note: '' }));
      reload(pid);
      toast(t('goals.reviewed'));
    } catch (x) {
      fail(x);
    }
  }
  const row = (label: string, text: string | null) =>
    text && (
      <div>
        <dt className="text-xs text-zinc-500">{label}</dt>
        <dd className="text-sm">{text}</dd>
      </div>
    );
  return (
    <div className="space-y-4" data-risk-sheet="">
      {/* ADR 0176 (S4): Eigenschaften und Zustand · Bewertung (Prüfung, Verlauf) · Maßnahmen und verknüpfte Arbeit */}
      <DetailSection id={`risk-${r.id}-props`} title={t('goals.sec.props')} icon={ShieldAlert} data-detail-section="eigenschaften" actions={<JournalCapture source={{ projectId: pid, kind: 'risk', id: r.id, title: r.title, areaId: r.areaId, entryKind: 'issue' }} />}>
        <p className="text-sm">{t('goals.assessment', { p: level(r.probability), s: level(r.severity) })}</p>
        <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {row(t('goals.cause'), r.cause)}
          {row(t('goals.event'), r.event)}
          {row(t('goals.impact'), r.impact)}
        </dl>
        <p className={`text-sm ${r.reviewDue ? 'font-medium text-red-700 dark:text-red-400' : 'text-zinc-700 dark:text-zinc-300'}`}>{[r.nextReview ? t(r.reviewDue ? 'goals.reviewDue' : 'goals.nextReview', { date: day(r.nextReview) }) : null, nameOf(r.ownerId)].filter(Boolean).join(' · ')}</p>
        {canEdit && <SharedToggle pid={pid} kind="risks" item={r} />}
      </DetailSection>
      <DetailSection id={`risk-${r.id}-rating`} title={t('goals.review')} icon={Gauge} count={r.reviews.length} tone={r.reviewDue ? 'attention' : undefined} data-detail-section="bewertung">
      {canEdit && (
        <form onSubmit={(e) => void review(e)} className="space-y-2" data-risk-review-form="">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
            <LevelSelect label={t('goals.probability')} value={f.probability} onChange={(v) => setF({ ...f, probability: v })} />
            <LevelSelect label={t('goals.severity')} value={f.severity} onChange={(v) => setF({ ...f, severity: v })} />
            <Field label={t('goals.state')}>
              <Select value={f.state} onChange={(e) => setF({ ...f, state: e.target.value as RiskState })}>
                {(['open', 'watching', 'closed'] as const).map((s) => (
                  <option key={s} value={s}>
                    {t(`goals.rstate.${s}` as MessageKey)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t('goals.nextReviewLabel')}>
              <Input type="date" value={f.nextReview} onChange={(e) => setF({ ...f, nextReview: e.target.value })} />
            </Field>
          </div>
          <div className="flex gap-2">
            <Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} maxLength={1000} placeholder={t('goals.reviewNote')} aria-label={t('goals.reviewNote')} className="min-w-0 flex-1" />
            <Button type="submit" variant="primary">
              {t('goals.saveReview')}
            </Button>
          </div>
        </form>
      )}
        <h4 className="text-sm font-medium">{t('goals.history')}</h4>
        <ul className="space-y-1 text-sm">
          {r.reviews.map((v) => (
            <li key={v.id} className="flex flex-wrap gap-x-3" data-risk-review="">
              <span className="w-24 shrink-0 text-zinc-500">{new Date(v.reviewedAt).toLocaleDateString(locale)}</span>
              <span>{t('goals.assessment', { p: level(v.probability), s: level(v.severity) })}</span>
              <span className="text-zinc-500">{t(`goals.rstate.${v.state}` as MessageKey)}</span>
              {v.note && <span className="text-zinc-500">– {v.note}</span>}
            </li>
          ))}
        </ul>
      </DetailSection>
      <DetailSection id={`risk-${r.id}-measures`} title={t('goals.measures')} icon={ListChecks} data-detail-section="massnahmen">
        <p className="text-xs text-zinc-500">{t('goals.riskMeasuresHint', { done: r.measures.done, total: r.measures.total })}</p>
        {canEdit && <MeasureAdd pid={pid} kind="risk" id={r.id} />}
        <Linked projectId={pid} self={{ kind: 'risk', id: r.id }} tools={snapshot.project.tools} projectKey={snapshot.project.key} onOpenTask={onOpenTask} />
      </DetailSection>
    </div>
  );
}
