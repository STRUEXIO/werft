import '../../i18n/deLazy.js';
import { useExportSource } from '../../platform/viewExport.js';
import { ExportButton } from '../export/ExportButton.js';
import { BudgetInsights } from './BudgetInsights.js';
import { EmptyArt } from '../../ui/Tool.js';
import { ACCENT_FROM, ACCENT_SOFT, ACCENT_TO, DANGER, Meter } from '../../ui/charts.js';
import { useMemo, useState, type FormEvent } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Linked } from '../project/Linked.js';
import { useQuery } from '@tanstack/react-query';
import { Calculator, Handshake, Link2, Lock, Plus, Receipt, Trash2 } from 'lucide-react';
import { DetailSection } from '../../ui/DetailSection.js';
import { DetailHead } from '../../ui/DetailHead.js';
import { AreaOriginChip, AreaPath } from '../areas/areaOrigin.js';
import { track } from '../../platform/saveStatus.js';
import { nameOr } from '../../platform/names.js';
import type { AreaDto, BudgetDto, BudgetLineDto, BudgetSumsDto, CommitmentDto, ExpenseCreatedDto, ExpenseDto, ExpenseTimeBreakdownDto, ProjectSnapshotDto } from '@werft/contracts';
import { todayIn } from '@werft/domain';
import { t, locale, parseDecimal, decimalText } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { useRights } from '../../platform/rights.js';
import { toast } from '../../platform/toast.js';
import { stepAttrs } from '../../ui/ListStepper.js';
import { Sheet } from '../../ui/Sheet.js';
import { LoadError, ViewSkeleton } from '../../ui/Skeleton.js';
import { Button, Field, Input, Notice, Select } from '../../ui/ui.js';
import { areaMatcher, newAreaId, type AreaFilter } from '../areas/areaActions.js';

/**
 * Budget & Kosten (W6/G08, ADR 0082): Plan → Zusage → Ist. Verfügbar = Plan − Ist − offene Zusagen. Kein Zahlungsverkehr,
 * keine Buchhaltung – Belege und Angebote sind Dateien der Ablage. Nur Leitung und Mitglieder mit „Bearbeiten“.
 */
export const key = (pid: string, ...rest: unknown[]) => ['p', pid, 'budget', ...rest];
const fail = (e: unknown) => toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
const euro = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });
export const money = (cents: number) => euro.format(cents / 100);
const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(locale, { day: '2-digit', month: '2-digit', year: 'numeric' });

/** „1.234,56“, „1234,5“, „1234.50“, „800“ → Cent; sonst null */
export function parseEuro(raw: string): number | null {
  const n = parseDecimal(raw);
  if (n === null || n < 0) return null;
  const cents = Math.round(n * 100);
  return Math.abs(n * 100 - cents) < 1e-6 ? cents : null;
}
const centsText = (c: number) => decimalText(c / 100, 2);

export function reload(pid: string) {
  void queryClient.invalidateQueries({ queryKey: key(pid) });
}

export function BudgetView({ snapshot, areas, areaFilter, lineId, onOpenTask }: { snapshot: ProjectSnapshotDto; areas: AreaDto[]; areaFilter?: AreaFilter; lineId?: string; onOpenTask?: (id: string) => void }) {
  const pid = snapshot.project.id;
  const rights = useRights();
  const allowed = rights.edit && !rights.guest;
  const q = useQuery({ queryKey: key(pid, 'overview'), queryFn: () => api.get<BudgetDto>(`/api/projects/${pid}/budget`), enabled: allowed });
  const [creating, setCreating] = useState(false);
  // ADR 0116: geöffnete Position steht in der Adresse (`?position=`) – Sprünge aus Aufgaben öffnen sie direkt
  const navigate = useNavigate();
  const openId = lineId ?? null;
  const setOpenId = (id: string | null) => void navigate({ to: '/p/$projectId/budget', params: { projectId: pid }, search: id ? { position: id } : {} });
  const match = areaMatcher(areas, areaFilter ?? 'alle');
  const lines = useMemo(() => (q.data?.lines ?? []).filter((l) => match(l.areaId)), [q.data, match]);
  const totals = useMemo(() => lines.reduce<BudgetSumsDto>((s, l) => ({ planCents: s.planCents + l.sums.planCents, committedCents: s.committedCents + l.sums.committedCents, openCommittedCents: s.openCommittedCents + l.sums.openCommittedCents, actualCents: s.actualCents + l.sums.actualCents, availableCents: s.availableCents + l.sums.availableCents }), { planCents: 0, committedCents: 0, openCommittedCents: 0, actualCents: 0, availableCents: 0 }), [lines]);
  const groups = useMemo(() => {
    const m = new Map<string, BudgetLineDto[]>();
    for (const l of lines) m.set(l.category ?? '', [...(m.get(l.category ?? '') ?? []), l]);
    return [...m.entries()].sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b, locale)));
  }, [lines]);
  // 0.201.0: „Ansicht exportieren“ – Positionen je Kategorie mit Plan, offen zugesagt, Ist, verfügbar und Summenzeile
  useExportSource(allowed && q.data ? async () => {
    const m = await import('../export/taskExport.js');
    const money0 = (c: number) => money(c);
    const row = (title: string, x: BudgetSumsDto, tasks = '') => [title, money0(x.planCents), money0(x.openCommittedCents), money0(x.actualCents), money0(x.availableCents), tasks];
    const out = groups.map(([cat, ls]) => ({ title: cat || t('budget.noCategory'), rows: ls.map((l) => row(l.title, l.sums, l.tasks.map((x) => x.title).join(', '))) }));
    if (lines.length) out.push({ title: t('export.totals'), rows: [row(t('export.totals'), totals)] });
    return {
      title: t('tools.budget'),
      scope: [m.areaScopeText(areas, areaFilter ?? 'alle')].filter((x): x is string => !!x),
      columns: [{ label: t('budget.line'), width: 34 }, { label: t('budget.plan'), width: 14, align: 'right' as const }, { label: t('budget.open'), width: 14, align: 'right' as const }, { label: t('budget.actual'), width: 14, align: 'right' as const }, { label: t('budget.available'), width: 14, align: 'right' as const }, { label: t('export.colTasks'), width: 34 }],
      groups: out,
      file: t('tools.budget'),
    };
  } : null);

  if (!allowed)
    return (
      <div className="rounded-xl border border-dashed border-zinc-300 p-6 text-center text-sm text-zinc-600 dark:border-zinc-700 dark:text-zinc-400" data-budget-locked="">
        <Lock className="mx-auto mb-2 size-5" aria-hidden />
        {t('budget.locked')}
      </div>
    );
  if (!q.data) return (q.error ? <LoadError onRetry={() => void q.refetch()} /> : <ViewSkeleton kind="table" />);
  const open = openId ? q.data.lines.find((l) => l.id === openId) : undefined;
  return (
    <div className="space-y-4" data-budget="">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" onClick={() => setCreating(true)} data-budget-new="">
          <Plus className="size-4" aria-hidden /> {t('budget.newLine')}
        </Button>
        <span className="flex-1" />
        <ExportButton />
        <BasisSwitch pid={pid} basis={q.data.basis} lead={rights.lead} />
      </div>
      <Sums sums={totals} />
      <p className="text-xs text-zinc-500" data-budget-formula="">
        {t('budget.formula')}
      </p>
      {/* ADR 0246: spending over time – hideable */}
      <BudgetInsights lines={lines} today={todayIn('Europe/Berlin')} money={money} />
      {lines.length === 0 ? (
        <div className="rounded-xl border border-dashed border-zinc-300 p-6 text-center text-sm text-zinc-600 dark:border-zinc-700 dark:text-zinc-400" data-budget-empty="">
          <EmptyArt />
          <p>{t('budget.empty')}</p>
          {/* ADR 0121: leerer Zustand mit direktem nächsten Schritt */}
          <Button variant="secondary" className="mt-3" onClick={() => setCreating(true)} data-empty-action="">
            <Plus className="size-4" aria-hidden /> {t('budget.newLine')}
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          {/* U04: echte Spaltenköpfe am Desktop – gleiche Reihenfolge wie die Formel (Plan − offen zugesagt − Ist = verfügbar) */}
          <div aria-hidden className={`hidden gap-x-3 border border-transparent px-3 text-xs font-medium text-zinc-500 sm:grid ${COLS}`} data-budget-head="">
            <span>{t('budget.line')}</span>
            <span className="text-right">{t('budget.plan')}</span>
            <span className="text-right">{t('budget.open')}</span>
            <span className="text-right">{t('budget.actual')}</span>
            <span className="text-right">{t('budget.available')}</span>
          </div>
        {groups.map(([cat, ls]) => (
          <section key={cat || '_'} className="space-y-1">
            <h3 className="px-3 text-xs font-semibold tracking-wide text-zinc-500 uppercase">{cat || t('budget.noCategory')}</h3>
            <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
              {ls.map((l) => (
                <li key={l.id}>
                  <button
                    type="button"
                    onClick={() => setOpenId(l.id)}
                    aria-current={openId === l.id || undefined}
                    className={`grid w-full grid-cols-2 items-center gap-x-3 gap-y-2 px-3 py-3 text-left text-sm outline-none hover:bg-zinc-50 focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] aria-[current]:bg-[var(--color-accent)]/10 dark:hover:bg-zinc-900 ${COLS}`}
                    data-budget-line={l.title}
                    {...stepAttrs('budget', l.id)}
                  >
                    <span className="col-span-2 flex min-w-0 items-center gap-1 sm:col-span-1">
                      <span className="min-w-0 truncate font-medium">{l.title}</span>
                      {/* ADR 0232: in der Zeile (ein Knopf) nur zum Lesen; wählbar im Kopf der Position */}
                      <AreaOriginChip static areaId={l.areaId} className="max-w-32" />
                    </span>
                    <Amount label={t('budget.plan')} cents={l.sums.planCents} />
                    <Amount label={t('budget.open')} cents={l.sums.openCommittedCents} />
                    <Amount label={t('budget.actual')} cents={l.sums.actualCents} />
                    <Amount label={t('budget.available')} cents={l.sums.availableCents} warn />
                    {l.sums.planCents > 0 && <span className="col-span-2 sm:col-span-5"><BudgetMeter sums={l.sums} thin /></span>}
                    {l.tasks.length > 0 && (
                      <span className="col-span-2 flex min-w-0 flex-wrap gap-1 sm:col-span-5" data-budget-line-tasks="">
                        {l.tasks.map((x) => (
                          <span key={x.id} className="max-w-full truncate rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300" data-line-task-share={x.shareCents ?? ''}>
                            {x.title}
                            {x.shareCents !== null && ` · ${money(x.shareCents)}`}
                          </span>
                        ))}
                      </span>
                    )}
                    {/* ADR 0139: Aufteilung getrennt von den Kosten beschriftet */}
                    {l.allocatedCents > 0 && (
                      <span className={`col-span-2 text-xs sm:col-span-5 ${l.allocatedCents > l.planCents ? 'text-amber-700 dark:text-amber-400' : 'text-zinc-500'}`} data-budget-allocated={l.allocatedCents}>
                        {l.allocatedCents > l.planCents ? t('budget.allocatedOver', { v: money(l.allocatedCents) }) : t('budget.allocated', { v: money(l.allocatedCents), free: money(l.planCents - l.allocatedCents) })}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
        </div>
      )}
      {creating && (
        <Sheet open onClose={() => setCreating(false)} title={t('budget.newLine')}>
          <LineForm pid={pid} snapshot={snapshot} areas={areas} defaultArea={newAreaId(areaFilter ?? 'alle')} onDone={(id) => (setCreating(false), id && setOpenId(id))} />
        </Sheet>
      )}
      {open && <LineSheet pid={pid} snapshot={snapshot} areas={areas} line={open} onClose={() => setOpenId(null)} onOpen={setOpenId} onOpenTask={onOpenTask} />}
    </div>
  );
}

/** Spalten der Positionszeile (Desktop) – Kopf und Zeilen teilen dasselbe Raster */
const COLS = 'sm:grid-cols-[minmax(0,1fr)_repeat(4,8.5rem)]';

/** U04: Betrag rechtsbündig mit fester Ziffernbreite; am Handy mit Beschriftung darüber, am Desktop nur für Vorleser */
function Amount({ label, cents, warn }: { label: string; cents: number; warn?: boolean }) {
  return (
    <span className={`flex flex-col tabular-nums sm:text-right ${warn && cents < 0 ? 'font-semibold text-red-700 dark:text-red-400' : ''}`}>
      <span className="text-xs font-normal text-zinc-500 sm:sr-only">{label}</span>
      <span className="whitespace-nowrap">{money(cents)}</span>
    </span>
  );
}

function Sums({ sums }: { sums: BudgetSumsDto }) {
  const items: [string, number, string][] = [
    [t('budget.plan'), sums.planCents, 'plan'],
    [t('budget.open'), sums.openCommittedCents, 'open'],
    [t('budget.actual'), sums.actualCents, 'actual'],
    [t('budget.available'), sums.availableCents, 'available'],
  ];
  return (
    <div className="space-y-3">
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {items.map(([label, c, k]) => (
        <div key={k} className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800" data-budget-sum={k}>
          <dt className="text-xs text-zinc-500">{label}</dt>
          <dd className={`chart-fade text-2xl font-semibold tabular-nums ${k === 'available' && c < 0 ? 'text-red-700 dark:text-red-400' : ''}`}>{money(c)}</dd>
        </div>
      ))}
    </dl>
    {sums.planCents > 0 && <BudgetMeter sums={sums} />}
    </div>
  );
}

/** ADR 0245: Plan as one bar – actual, open commitments, available. Over plan: the bar turns red and grows to the sum. */
function BudgetMeter({ sums, thin }: { sums: BudgetSumsDto; thin?: boolean }) {
  const used = sums.actualCents + sums.openCommittedCents, over = used > sums.planCents;
  const pct = Math.round((sums.actualCents / sums.planCents) * 100);
  const parts = [
    { key: 'actual', value: sums.actualCents, color: over ? `linear-gradient(90deg, ${DANGER}, #f87171)` : `linear-gradient(90deg, ${ACCENT_FROM}, ${ACCENT_TO})`, label: `${t('budget.actual')}: ${money(sums.actualCents)}` },
    { key: 'open', value: sums.openCommittedCents, color: over ? '#fecaca' : ACCENT_SOFT, label: `${t('budget.open')}: ${money(sums.openCommittedCents)}` },
  ];
  const alt = t('budget.meterAlt', { pct, actual: money(sums.actualCents), open: money(sums.openCommittedCents), plan: money(sums.planCents) });
  if (thin) return <Meter parts={parts} max={Math.max(sums.planCents, used)} height="h-1.5" label={alt} />;
  return (
    <div data-budget-meter={pct}>
      <Meter parts={parts} max={Math.max(sums.planCents, used)} height="h-3" label={alt} />
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-zinc-500">
        <span className={`font-semibold ${over ? 'text-red-700 dark:text-red-400' : 'text-zinc-700 dark:text-zinc-300'}`}>{t('budget.meterUsed', { pct })}</span>
        <span className="flex items-center gap-1"><span className="size-2 rounded-full" style={{ background: ACCENT_FROM }} />{t('budget.actual')}</span>
        <span className="flex items-center gap-1"><span className="size-2 rounded-full" style={{ background: ACCENT_SOFT }} />{t('budget.open')}</span>
        <span className="flex items-center gap-1"><span className="size-2 rounded-full bg-zinc-200 dark:bg-zinc-700" />{t('budget.available')}</span>
        {over && <span className="font-semibold text-red-700 dark:text-red-400">{t('budget.meterOver', { v: money(used - sums.planCents) })}</span>}
      </div>
    </div>
  );
}

function BasisSwitch({ pid, basis, lead }: { pid: string; basis: 'gross' | 'net'; lead: boolean }) {
  if (!lead) return <span className="text-xs text-zinc-500">{t(basis === 'net' ? 'budget.basisNet' : 'budget.basisGross')}</span>;
  return (
    <label className="flex items-center gap-2 text-xs text-zinc-500">
      {t('budget.basis')}
      <Select
        value={basis}
        aria-label={t('budget.basis')}
        onChange={(e) => void api.put(`/api/projects/${pid}/budget/settings`, { opId: newOpId(), basis: e.target.value }).then(() => reload(pid), fail)}
        className="w-auto"
      >
        <option value="gross">{t('budget.gross')}</option>
        <option value="net">{t('budget.net')}</option>
      </Select>
    </label>
  );
}

type LineF = { title: string; category: string; plan: string; responsibleId: string; periodStart: string; periodEnd: string; note: string; areaId: string };

function LineForm({ pid, snapshot, areas, line, defaultArea, onDone }: { pid: string; snapshot: ProjectSnapshotDto; areas: AreaDto[]; line?: BudgetLineDto; defaultArea?: string | null; onDone: (id?: string) => void }) {
  const [f, setF] = useState<LineF>({ title: line?.title ?? '', category: line?.category ?? '', plan: line ? centsText(line.planCents) : '', responsibleId: line?.responsibleId ?? '', periodStart: line?.periodStart ?? '', periodEnd: line?.periodEnd ?? '', note: line?.note ?? '', areaId: line?.areaId ?? defaultArea ?? '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (k: keyof LineF, v: string) => setF((x) => ({ ...x, [k]: v }));
  const members = snapshot.members.filter((m) => m.role !== 'guest' && !m.viaLink);
  async function submit(e: FormEvent) {
    e.preventDefault();
    const planCents = parseEuro(f.plan || '0');
    if (planCents === null) return setErr(t('budget.badAmount'));
    setBusy(true);
    const body = { title: f.title.trim(), category: f.category.trim() || null, planCents, responsibleId: f.responsibleId || null, periodStart: f.periodStart || null, periodEnd: f.periodEnd || null, note: f.note.trim() || null };
    try {
      if (line) {
        await track(`budget:${line.id}`, 'budget.line', t('budget.op.line'), api.patch(`/api/projects/${pid}/budget/lines/${line.id}`, { opId: newOpId(), expectedVersion: line.version, patch: body }), { projectId: pid });
        reload(pid);
        onDone(line.id);
      } else {
        const id = newUuid();
        await api.post(`/api/projects/${pid}/budget/lines`, { opId: newOpId(), id, ...body, areaId: f.areaId || null });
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
    <form onSubmit={(e) => void submit(e)} className="space-y-3" data-budget-line-form="">
      <Field label={t('budget.lineTitle')}>
        <Input required autoFocus={!line} value={f.title} maxLength={200} onChange={(e) => set('title', e.target.value)} />
      </Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t('budget.planAmount')} error={err ?? undefined}>
          <Input inputMode="decimal" value={f.plan} placeholder="0,00" onChange={(e) => (set('plan', e.target.value), setErr(null))} />
        </Field>
        <Field label={t('budget.category')}>
          <Input value={f.category} maxLength={80} placeholder={t('budget.categoryHint')} onChange={(e) => set('category', e.target.value)} />
        </Field>
        <Field label={t('budget.responsible')}>
          <Select value={f.responsibleId} onChange={(e) => set('responsibleId', e.target.value)}>
            <option value="">{t('budget.nobody')}</option>
            {members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.name}
              </option>
            ))}
          </Select>
        </Field>
        {!line && areas.length > 0 && (
          <Field label={t('budget.area')}>
            <Select value={f.areaId} onChange={(e) => set('areaId', e.target.value)}>
              <option value="">{t('areas.all')}</option>
              {areas.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label={t('budget.periodStart')}>
          <Input type="date" value={f.periodStart} onChange={(e) => set('periodStart', e.target.value)} />
        </Field>
        <Field label={t('budget.periodEnd')}>
          <Input type="date" value={f.periodEnd} onChange={(e) => set('periodEnd', e.target.value)} />
        </Field>
      </div>
      <Field label={t('budget.note')}>
        <Input value={f.note} maxLength={2000} onChange={(e) => set('note', e.target.value)} />
      </Field>
      <div className="flex justify-end">
        <Button type="submit" variant="primary" busy={busy}>
          {t('common.save')}
        </Button>
      </div>
    </form>
  );
}

function FilePick({ pid, value, onChange, label }: { pid: string; value: string; onChange: (id: string) => void; label: string }) {
  const [q, setQ] = useState('');
  const files = useQuery({ queryKey: key(pid, 'files', q.trim()), queryFn: () => api.get<{ items: { id: string; name: string }[] }>(`/api/projects/${pid}/budget/files${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`) });
  return (
    <Field label={label} hint={t('budget.fileHint')}>
      <div className="flex gap-2">
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('budget.fileSearch')} aria-label={t('budget.fileSearch')} className="w-1/3" />
        <Select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} className="min-w-0 flex-1">
          <option value="">{t('budget.noFile')}</option>
          {(files.data?.items ?? []).map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </Select>
      </div>
    </Field>
  );
}

function LineSheet({ pid, snapshot, areas, line, onClose, onOpen, onOpenTask }: { pid: string; snapshot: ProjectSnapshotDto; areas: AreaDto[]; line: BudgetLineDto; onClose: () => void; onOpen: (id: string) => void; onOpenTask?: (id: string) => void }) {
  const [mode, setMode] = useState<'view' | 'edit' | 'commitment' | 'expense'>('view');
  const [correcting, setCorrecting] = useState<ExpenseDto | null>(null);
  const [breakdown, setBreakdown] = useState<string | null>(null);
  const empty = line.commitments.length === 0 && line.expenses.length === 0;
  async function remove() {
    try {
      await api.del(`/api/projects/${pid}/budget/lines/${line.id}`, { opId: newOpId() });
      reload(pid);
      onClose();
    } catch (x) {
      fail(x);
    }
  }
  async function cancel(c: CommitmentDto) {
    try {
      await api.patch(`/api/projects/${pid}/budget/commitments/${c.id}`, { opId: newOpId(), expectedVersion: c.version, patch: { cancelled: true } });
      reload(pid);
    } catch (x) {
      fail(x);
    }
  }
  return (
    <Sheet
      open
      onClose={onClose}
      dock
      detail="budget"
      step={{ id: line.id, onOpen }}
      title={line.title}
      wide
      tinted={mode !== 'edit'}
      header={
        <DetailHead
          title={line.title}
          meta={<>{line.category && <span className="text-xs text-zinc-500">{line.category}</span>}<AreaPath areaId={line.areaId} /></>}
          contentKey={`budget:${line.id}`}
          actions={mode !== 'edit' ? <Button variant="ghost" onClick={() => setMode('edit')}>{t('budget.editLine')}</Button> : undefined}
        />
      }
    >
      <div className="space-y-4" data-budget-sheet="">
        {/* ADR 0176 (S4): Stand und Berechnung · Zusagen · Ausgaben · verknüpfte Arbeit. Buchen bleibt ausdrücklich (Formular). */}
        <DetailSection id={`budget-${line.id}-sums`} title={t('budget.sec.state')} icon={Calculator} data-detail-section="stand">
          <Sums sums={line.sums} />
          {(line.responsibleId || line.periodStart || line.note) && (
            <p className="text-sm text-zinc-700 dark:text-zinc-300" data-budget-props="">
              {[line.responsibleId ? t('budget.responsibleIs', { name: nameOr(new Map(snapshot.members.map((m) => [m.userId, m.name])), line.responsibleId) }) : null, line.periodStart ? `${day(line.periodStart)}${line.periodEnd ? ` – ${day(line.periodEnd)}` : ''}` : null, line.note].filter(Boolean).join(' · ')}
            </p>
          )}
          {mode === 'edit' && <LineForm pid={pid} snapshot={snapshot} areas={areas} line={line} onDone={() => setMode('view')} />}
          {mode !== 'edit' && empty && (
            <div className="flex flex-wrap gap-2">
              <Button variant="ghost" onClick={() => void remove()} data-budget-remove="">
                <Trash2 className="size-4" aria-hidden /> {t('budget.removeLine')}
              </Button>
            </div>
          )}
        </DetailSection>
        <DetailSection
          id={`budget-${line.id}-commitments`}
          title={t('budget.commitments')}
          icon={Handshake}
          count={line.commitments.length}
          data-detail-section="zusagen"
          actions={
            mode !== 'edit' ? (
              <Button variant="ghost" onClick={() => setMode('commitment')} data-budget-add-commitment="">
                <Plus className="size-4" aria-hidden /> {t('budget.addCommitment')}
              </Button>
            ) : undefined
          }
        >
          {mode === 'commitment' && <CommitmentForm pid={pid} line={line} onDone={() => setMode('view')} />}
          {line.commitments.length === 0 ? (
            <p className="text-sm text-zinc-500">{t('budget.noCommitments')}</p>
          ) : (
            <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 text-sm dark:divide-zinc-800 dark:border-zinc-800">
              {line.commitments.map((c) => (
                <li key={c.id} className={`flex flex-wrap items-center gap-2 px-3 py-2 ${c.cancelled ? 'text-zinc-400 line-through' : ''}`} data-budget-commitment={c.title}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{c.title}</span>
                    <span className="block truncate text-xs text-zinc-500">{[c.vendor, day(c.date), c.fileName, c.taskTitle].filter(Boolean).join(' · ')}</span>
                  </span>
                  <span className="text-right tabular-nums">
                    {money(c.amountCents)}
                    {!c.cancelled && <span className="block text-xs text-zinc-500">{t('budget.realizedOpen', { realized: money(c.realizedCents), open: money(c.openCents) })}</span>}
                  </span>
                  {!c.cancelled && (
                    <Button variant="ghost" onClick={() => void cancel(c)} aria-label={t('budget.cancelCommitment', { title: c.title })}>
                      {t('budget.cancel')}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </DetailSection>
        <DetailSection
          id={`budget-${line.id}-expenses`}
          title={t('budget.expenses')}
          icon={Receipt}
          count={line.expenses.length}
          data-detail-section="ausgaben"
          actions={
            mode !== 'edit' ? (
              <Button variant="ghost" onClick={() => setMode('expense')} data-budget-add-expense="">
                <Plus className="size-4" aria-hidden /> {t('budget.addExpense')}
              </Button>
            ) : undefined
          }
        >
          {mode === 'expense' && <ExpenseForm pid={pid} line={line} onDone={() => setMode('view')} />}
          {line.expenses.length === 0 ? (
            <p className="text-sm text-zinc-500">{t('budget.noExpenses')}</p>
          ) : (
            <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 text-sm dark:divide-zinc-800 dark:border-zinc-800">
              {line.expenses.map((x) => (
                <li key={x.id} className="flex flex-wrap items-center gap-2 px-3 py-2" data-budget-expense={x.title}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{x.title}</span>
                    <span className="block truncate text-xs text-zinc-500">{[day(x.date), x.receiptName ?? t('budget.noReceipt'), x.commitmentId ? line.commitments.find((c) => c.id === x.commitmentId)?.title : null, x.taskTitle].filter(Boolean).join(' · ')}</span>
                  </span>
                  <span className="tabular-nums">{money(x.amountCents)}</span>
                  {/* N05 (0.141): Beträge aus Zeitkosten korrigiert man über die Zeit, nicht hier */}
                  {x.origin === 'time' ? (
                    <>
                      <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400" title={t('budget.fromTimeHint')} data-expense-origin="time">
                        {t('budget.fromTime')}
                      </span>
                      <Button variant="ghost" onClick={() => setBreakdown(breakdown === x.id ? null : x.id)} aria-expanded={breakdown === x.id} data-expense-breakdown-toggle="">
                        {t('budget.byTask')}
                      </Button>
                      {breakdown === x.id && <TimeBreakdown pid={pid} expenseId={x.id} />}
                    </>
                  ) : (
                    <Button variant="ghost" onClick={() => setCorrecting(x)} aria-label={t('budget.correctOf', { title: x.title })}>
                      {t('budget.correct')}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {correcting && <CorrectForm pid={pid} expense={correcting} onDone={() => setCorrecting(null)} />}
        </DetailSection>
        {/* ADR 0116: Aufgaben, die diese Kosten verursachen – derselbe Verknüpfungsweg wie überall */}
        <DetailSection id={`budget-${line.id}-links`} title={t('budget.sec.links')} icon={Link2} data-detail-section="verknuepft">
          <Linked projectId={pid} self={{ kind: 'budget', id: line.id }} tools={snapshot.project.tools} projectKey={snapshot.project.key} onOpenTask={onOpenTask} />
        </DetailSection>
      </div>
    </Sheet>
  );
}

export function CommitmentForm({ pid, line, taskId, onDone }: { pid: string; line: BudgetLineDto; taskId?: string; onDone: () => void }) {
  const [f, setF] = useState({ title: '', vendor: '', amount: '', date: todayIn('Europe/Berlin'), fileId: '' });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    const amountCents = parseEuro(f.amount);
    if (amountCents === null) return setErr(t('budget.badAmount'));
    setBusy(true);
    try {
      await api.post(`/api/projects/${pid}/budget/lines/${line.id}/commitments`, { opId: newOpId(), id: newUuid(), title: f.title.trim(), vendor: f.vendor.trim() || null, amountCents, date: f.date, fileId: f.fileId || null, ...(taskId ? { taskId } : {}) });
      reload(pid);
      onDone();
    } catch (x) {
      fail(x);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-3 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800" data-budget-commitment-form="">
      <p className="text-xs text-zinc-500">{t('budget.commitmentIntro')}</p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t('budget.commitmentTitle')}>
          <Input required autoFocus value={f.title} maxLength={200} onChange={(e) => setF({ ...f, title: e.target.value })} />
        </Field>
        <Field label={t('budget.vendor')}>
          <Input value={f.vendor} maxLength={200} onChange={(e) => setF({ ...f, vendor: e.target.value })} />
        </Field>
        <Field label={t('budget.amount')} error={err ?? undefined}>
          <Input required inputMode="decimal" placeholder="0,00" value={f.amount} onChange={(e) => (setF({ ...f, amount: e.target.value }), setErr(null))} />
        </Field>
        <Field label={t('budget.date')}>
          <Input required type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} />
        </Field>
      </div>
      <FilePick pid={pid} value={f.fileId} onChange={(fileId) => setF({ ...f, fileId })} label={t('budget.offer')} />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onDone}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" variant="primary" busy={busy}>
          {t('budget.saveCommitment')}
        </Button>
      </div>
    </form>
  );
}

export function ExpenseForm({ pid, line, taskId, onDone }: { pid: string; line: BudgetLineDto; taskId?: string; onDone: () => void }) {
  const active = line.commitments.filter((c) => !c.cancelled);
  const [f, setF] = useState({ title: '', amount: '', date: todayIn('Europe/Berlin'), receiptFileId: '', commitmentId: '' });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    const amountCents = parseEuro(f.amount);
    if (amountCents === null) return setErr(t('budget.badAmount'));
    setBusy(true);
    try {
      const r = await api.post<ExpenseCreatedDto>(`/api/projects/${pid}/budget/lines/${line.id}/expenses`, { opId: newOpId(), id: newUuid(), title: f.title.trim(), amountCents, date: f.date, receiptFileId: f.receiptFileId || null, commitmentId: f.commitmentId || null, ...(taskId ? { taskId } : {}) });
      if (r.similar.length) toast(t('budget.similar', { titles: r.similar.map((x) => `„${x.title}“`).join(', ') }));
      reload(pid);
      onDone();
    } catch (x) {
      fail(x);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-3 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800" data-budget-expense-form="">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t('budget.expenseTitle')}>
          <Input required autoFocus value={f.title} maxLength={200} onChange={(e) => setF({ ...f, title: e.target.value })} />
        </Field>
        <Field label={t('budget.amount')} error={err ?? undefined}>
          <Input required inputMode="decimal" placeholder="0,00" value={f.amount} onChange={(e) => (setF({ ...f, amount: e.target.value }), setErr(null))} />
        </Field>
        <Field label={t('budget.date')}>
          <Input required type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} />
        </Field>
        {active.length > 0 && (
          <Field label={t('budget.realizes')}>
            <Select value={f.commitmentId} onChange={(e) => setF({ ...f, commitmentId: e.target.value })}>
              <option value="">{t('budget.noCommitment')}</option>
              {active.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title} ({t('budget.openShort', { open: money(c.openCents) })})
                </option>
              ))}
            </Select>
          </Field>
        )}
      </div>
      <FilePick pid={pid} value={f.receiptFileId} onChange={(receiptFileId) => setF({ ...f, receiptFileId })} label={t('budget.receipt')} />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onDone}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" variant="primary" busy={busy}>
          {t('budget.saveExpense')}
        </Button>
      </div>
    </form>
  );
}

/** 0.144: Ausgabe aus Zeitkosten nach Aufgaben – dieselbe Herkunft wie an der Aufgabe; Summe = Betrag */
function TimeBreakdown({ pid, expenseId }: { pid: string; expenseId: string }) {
  const q = useQuery({ queryKey: key(pid, 'expense-time', expenseId), queryFn: () => api.get<ExpenseTimeBreakdownDto>(`/api/projects/${pid}/budget/expenses/${expenseId}/time`) });
  if (!q.data) return null;
  return (
    <ul className="basis-full space-y-0.5 pl-2 text-xs text-zinc-600 dark:text-zinc-400" data-expense-breakdown="">
      {q.data.rows.map((r, i) => (
        <li key={r.taskId ?? `x${i}`} className="flex gap-2">
          <span className="min-w-0 flex-1 truncate">{r.hidden ? t('budget.taskHidden') : (r.title ?? t('budget.noTask'))}</span>
          <span className="tabular-nums">{money(r.cents)}</span>
        </li>
      ))}
    </ul>
  );
}

function CorrectForm({ pid, expense, onDone }: { pid: string; expense: ExpenseDto; onDone: () => void }) {
  const [amount, setAmount] = useState(centsText(expense.amountCents));
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    const amountCents = parseEuro(amount);
    if (amountCents === null) return setErr(t('budget.badAmount'));
    setBusy(true);
    try {
      await api.patch(`/api/projects/${pid}/budget/expenses/${expense.id}`, { opId: newOpId(), expectedVersion: expense.version, patch: { amountCents }, reason: reason.trim() });
      reload(pid);
      onDone();
    } catch (x) {
      fail(x);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-3 rounded-xl border border-amber-300 p-3 dark:border-amber-700" data-budget-correct-form="">
      <Notice>{t('budget.correctIntro', { title: expense.title })}</Notice>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t('budget.amount')} error={err ?? undefined}>
          <Input required autoFocus inputMode="decimal" value={amount} onChange={(e) => (setAmount(e.target.value), setErr(null))} />
        </Field>
        <Field label={t('budget.reason')}>
          <Input required value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </div>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onDone}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" variant="primary" busy={busy}>
          {t('budget.saveCorrection')}
        </Button>
      </div>
    </form>
  );
}
