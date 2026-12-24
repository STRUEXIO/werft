import { PlaceLinks } from '../places/PlaceLinks.js';
import { UseSite } from '../places/UseSite.js';
import '../../i18n/deLazy.js';
import { useExportSource } from '../../platform/viewExport.js';
import { ExportButton } from '../export/ExportButton.js';
import { lazy, Suspense, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { CalendarClock, ChevronLeft, ChevronRight, ClipboardList, MapPin, Package, Plus, UserRound } from 'lucide-react';

const MaterialLists = lazy(() => import('./MaterialLists.js'));
import { ResourceInsights } from './ResourceInsights.js';
import { DetailSection } from '../../ui/DetailSection.js';
import { DetailHead } from '../../ui/DetailHead.js';
import { AreaOriginChip, AreaPath } from '../areas/areaOrigin.js';
import { track } from '../../platform/saveStatus.js';
import type { AreaDto, BookingDto, EventListDto, ProjectSiteDto, ProjectSnapshotDto, ResourceDto, ResourceKind, ResourcesDto, ShiftDto, Slot } from '@werft/contracts';
import { addDays, todayIn } from '@werft/domain';
import { t, type MessageKey, locale } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { stepAttrs } from '../../ui/ListStepper.js';
import { Sheet } from '../../ui/Sheet.js';
import { LoadError, ViewSkeleton } from '../../ui/Skeleton.js';
import { Button, Field, Input, Notice, Select } from '../../ui/ui.js';
import { EmptyState, Section, ToolHeader, ViewSwitch } from '../../ui/Tool.js';
import { areaMatcher, newAreaId, type AreaFilter } from '../areas/areaActions.js';
import { Linked } from '../project/Linked.js';

/**
 * Ressourcen & Einsätze (W6/G09, ADR 0083): Tages-/Wochenliste statt Ziehplanung. Planen dürfen Leitung und Mitglieder
 * mit „Bearbeiten“; alle anderen sehen nur ihre eigenen Einsätze mit Treffpunkt, Anweisung und Material.
 */
const key = (pid: string, ...rest: unknown[]) => ['p', pid, 'resources', ...rest];
const fail = (e: unknown) => toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
const reload = (pid: string) => void queryClient.invalidateQueries({ queryKey: key(pid) });
const ZONE = 'Europe/Berlin';
const dayLabel = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(locale, { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });
const short = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.`;
function monday(d: string) {
  const wd = new Date(`${d}T12:00:00Z`).getUTCDay();
  return addDays(d, -((wd + 6) % 7));
}
const timeOf = (x: { startDay: string; startTime: string; endDay: string; endTime: string }) => (x.startDay === x.endDay ? `${x.startTime}–${x.endTime}` : `${x.startTime} – ${short(x.endDay)} ${x.endTime}`);
/** Ende vor/gleich Beginn = über Mitternacht */
const slotOf = (day: string, start: string, end: string): Slot => ({ startDay: day, startTime: start, endTime: end, endDay: end <= start ? addDays(day, 1) : day });

export function ResourcesView({ snapshot, areas, areaFilter, shiftId, day, materialId, onOpenTask }: { snapshot: ProjectSnapshotDto; areas: AreaDto[]; areaFilter?: AreaFilter; shiftId?: string; day?: string; materialId?: string; onOpenTask?: (id: string) => void }) {
  const pid = snapshot.project.id;
  const navigate = useNavigate();
  // ADR 0117: Sprung zu einem Einsatz (aus einer Aufgabe) öffnet dessen Woche
  const [week, setWeek] = useState(() => monday(day ?? todayIn(ZONE)));
  const [tab, setTab] = useState<'shifts' | 'resources' | 'materials'>(materialId ? 'materials' : 'shifts');
  useEffect(() => {
    if (materialId) setTab('materials');
  }, [materialId]);
  const [creating, setCreating] = useState<null | 'shift' | 'resource' | { booking: string | null }>(null);
  const to = addDays(week, 6);
  const q = useQuery({ queryKey: key(pid, week), queryFn: () => api.get<ResourcesDto>(`/api/projects/${pid}/resources?from=${week}&to=${to}`), refetchInterval: 60000 });
  const match = areaMatcher(areas, areaFilter ?? 'alle');
  const open = (id?: string) => void navigate({ to: '/p/$projectId/einsaetze', params: { projectId: pid }, search: id ? { einsatz: id } : {} });
  const data = q.data;
  const shifts = useMemo(() => (data?.shifts ?? []).filter((s) => match(s.areaId)), [data, match]);
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(week, i)), [week]);
  const selected = shiftId ? data?.shifts.find((s) => s.id === shiftId) : undefined;
  // 0.201.0: „Ansicht exportieren“ – die angezeigte Woche: Einsätze (je Tag) bzw. Buchungen der Ressourcen
  useExportSource(data ? async () => {
    const m = await import('../export/taskExport.js');
    const dayTitle = (d: string) => `${m.day(d)} · ${new Date(`${d}T12:00:00`).toLocaleDateString(locale, { weekday: 'long' })}`;
    const scope = [m.areaScopeText(areas, areaFilter ?? 'alle'), t('export.scopePeriod', { from: m.day(week), until: m.day(to) })].filter((x): x is string => !!x);
    if (tab === 'resources' && data.planner) {
      const bookings = data.bookings.filter((b) => match(data.resources.find((r) => r.id === b.resourceId)?.areaId ?? null));
      return {
        title: t('tools.resources'),
        scope: [...scope, t('export.scopeView', { name: t('res.tab.resources') })],
        columns: [{ label: t('export.colTime'), width: 14, nowrap: true }, { label: t('export.colResource'), width: 26 }, { label: t('export.colQty'), width: 8, align: 'right' as const }, { label: t('export.colState'), width: 14 }, { label: t('export.colResponsible'), width: 22 }, { label: t('export.colEvent'), width: 26 }],
        groups: days.map((d) => ({ title: dayTitle(d), rows: bookings.filter((b) => b.startDay === d).map((b) => [timeOf(b), b.resourceName, String(b.quantity), t(`res.bstate.${b.state}` as MessageKey), snapshot.members.find((x) => x.userId === b.responsibleId)?.name ?? '', b.eventTitle ?? '']) })).filter((g) => g.rows.length),
        file: `${t('tools.resources')} ${week}`,
      };
    }
    return {
      title: t('tools.resources'),
      scope: [...scope, ...(data.planner ? [] : [t('res.mine')])],
      columns: [{ label: t('export.colTime'), width: 14, nowrap: true }, { label: t('export.colShift'), width: 30 }, { label: t('export.colPerson'), width: 22 }, { label: t('export.colPlace'), width: 22 }, { label: t('export.colEvent'), width: 24 }, { label: t('export.colState'), width: 14 }],
      groups: days.map((d) => ({ title: dayTitle(d), rows: shifts.filter((x) => x.startDay === d).map((x) => [timeOf(x), x.title, x.userName ?? t('res.unassigned'), x.location ?? '', x.eventTitle ?? '', t(`res.state.${x.state}` as MessageKey)]) })).filter((g) => g.rows.length),
      file: `${t('tools.resources')} ${week}`,
    };
  } : null);

  if (!data) return (q.error ? <LoadError onRetry={() => void q.refetch()} /> : <ViewSkeleton kind="cards" />);
  const nav = (
    <div className="flex items-center gap-1" data-res-week="">
      <Button variant="ghost" onClick={() => setWeek(addDays(week, -7))} aria-label={t('res.prevWeek')}>
        <ChevronLeft className="size-4" aria-hidden />
      </Button>
      <span className="text-sm font-medium whitespace-nowrap tabular-nums">
        {short(week)} – {short(to)}
      </span>
      <Button variant="ghost" onClick={() => setWeek(addDays(week, 7))} aria-label={t('res.nextWeek')}>
        <ChevronRight className="size-4" aria-hidden />
      </Button>
      <Button variant="ghost" onClick={() => setWeek(monday(todayIn(ZONE)))} className="whitespace-nowrap">
        {t('res.thisWeek')}
      </Button>
    </div>
  );

  if (!data.planner)
    return (
      <div className="space-y-4" data-res-mine="">
        <ToolHeader title={t('res.mine')} filters={nav} secondary={<ExportButton />} />
        {shifts.length === 0 ? (
          <EmptyState>{t('res.mineEmpty')}</EmptyState>
        ) : (
          <ul className="space-y-3">
            {shifts.map((s) => (
              <li key={s.id}>
                <ShiftCard pid={pid} shift={s} mine site={snapshot.project.site} />
              </li>
            ))}
          </ul>
        )}
        {shiftId && !selected && <Notice>{t('res.notInWeek')}</Notice>}
      </div>
    );

  const shiftRow = (s: ShiftDto) => (
    <li key={s.id} className="flex min-w-0 items-center hover:bg-zinc-50 dark:hover:bg-zinc-900">
      <button type="button" onClick={() => open(s.id)} className="flex w-full min-w-0 flex-1 items-center gap-3 px-3 py-3 text-left text-sm" data-shift={s.title} {...stepAttrs('shift', s.id)}>
        <span className="w-24 shrink-0 tabular-nums text-zinc-600 dark:text-zinc-400">{timeOf(s)}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{s.title}</span>
          <span className="block truncate text-xs text-zinc-500">{[s.userName ?? t('res.unassigned'), s.location, s.eventTitle].filter(Boolean).join(' · ')}</span>
        </span>
        <StateChip state={s.state} />
      </button>
      {/* ADR 0232 */}
      <AreaOriginChip areaId={s.areaId} className="mr-3 max-w-40" />
    </li>
  );
  // Konflikte/Offenes getrennt vom Plan: unbesetzt, abgesagt, angefragte Buchungen
  const toClarify = shifts.filter((s) => s.state === 'open' || s.state === 'declined');
  const requested = data.bookings.filter((b) => b.state === 'requested' && match(data.resources.find((r) => r.id === b.resourceId)?.areaId ?? null));
  return (
    <div className="space-y-6" data-res="">
      <ToolHeader
        data-res-header=""
        views={
          <ViewSwitch
            label={t('res.views')}
            value={tab}
            onChange={setTab}
            panelId="res-panel"
            data-res-views=""
            items={[
              { id: 'shifts', label: t('res.tab.shifts'), icon: <CalendarClock className="size-4" aria-hidden /> },
              { id: 'resources', label: t('res.tab.resources'), icon: <Package className="size-4" aria-hidden />, badge: requested.length, badgeLabel: t('res.requestedN', { n: requested.length }) },
              // ADR 0347: Material- und Mietlisten
              { id: 'materials', label: t('mat.tab'), icon: <ClipboardList className="size-4" aria-hidden /> },
            ]}
          />
        }
        filters={nav}
        secondary={
          <>
            <ExportButton />
            {tab === 'resources' && (
              <Button onClick={() => setCreating('resource')} data-res-new-resource="">
                <Plus className="size-4" aria-hidden /> {t('res.newResource')}
              </Button>
            )}
          </>
        }
        primary={
          tab === 'materials' ? undefined : tab === 'shifts' ? (
            <Button variant="primary" onClick={() => setCreating('shift')} data-res-new-shift="">
              <Plus className="size-4" aria-hidden /> {t('res.newShift')}
            </Button>
          ) : (
            <Button variant="primary" onClick={() => setCreating({ booking: null })} disabled={!data.resources.some((r) => !r.archived && match(r.areaId))} data-res-new-booking="">
              <Plus className="size-4" aria-hidden /> {t('res.newBooking')}
            </Button>
          )
        }
      />
      {/* ADR 0246: week at a glance – hideable */}
      <ResourceInsights shifts={shifts} days={days} resources={data.resources.filter((r) => match(r.areaId))} bookings={data.bookings} onClarify={() => (setTab('shifts'), setTimeout(() => document.querySelector('[data-res-clarify]')?.scrollIntoView({ block: 'start' }), 0))} />
      <div id="res-panel" role="tabpanel" aria-labelledby={`res-panel-tab-${tab}`} className="space-y-6">
        {tab === 'materials' ? (
          <Suspense fallback={<p className="text-sm text-zinc-500">{t('common.loading')}</p>}>
            <MaterialLists key={materialId ?? 'list'} pid={snapshot.project.id} openId={materialId} canWrite={!snapshot.project.limits && snapshot.project.role !== 'guest'} areaId={newAreaId(areaFilter ?? 'alle')} />
          </Suspense>
        ) : tab === 'shifts' ? (
          <>
            {toClarify.length > 0 && (
              <Section title={t('res.toClarify')} count={toClarify.length} data-res-clarify="">
                <ul className="divide-y divide-zinc-100 rounded-xl border border-amber-300 dark:divide-zinc-800 dark:border-amber-800">{toClarify.map(shiftRow)}</ul>
              </Section>
            )}
            <Section title={t('res.plan')} count={shifts.length} data-res-plan="">
              {days.map((d) => {
                const list = shifts.filter((s) => s.startDay === d);
                if (!list.length) return null;
                return (
                  <div key={d} className="space-y-1">
                    <h3 className="text-xs font-semibold tracking-wide text-zinc-500 uppercase">{dayLabel(d)}</h3>
                    <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">{list.map(shiftRow)}</ul>
                  </div>
                );
              })}
              {/* ADR 0121/0132: leerer Zustand ohne zweite Anlegen-Aktion – die steht im Werkzeugkopf */}
              {shifts.length === 0 && <EmptyState data-res-empty="">{t('res.noShifts')}</EmptyState>}
            </Section>
          </>
        ) : (
          <ResourceList pid={pid} data={data} days={days} match={match} onBook={(id) => setCreating({ booking: id })} />
        )}
      </div>
      {creating === 'shift' && (
        <Sheet open onClose={() => setCreating(null)} title={t('res.newShift')}>
          <ShiftForm pid={pid} snapshot={snapshot} areas={areas} day={days.find((d) => d >= todayIn(ZONE)) ?? week} defaultArea={newAreaId(areaFilter ?? 'alle')} onDone={() => setCreating(null)} />
        </Sheet>
      )}
      {creating === 'resource' && (
        <Sheet open onClose={() => setCreating(null)} title={t('res.newResource')}>
          <ResourceForm pid={pid} areas={areas} defaultArea={newAreaId(areaFilter ?? 'alle')} onDone={() => setCreating(null)} />
        </Sheet>
      )}
      {creating && typeof creating === 'object' && (
        <Sheet open onClose={() => setCreating(null)} title={t('res.newBooking')}>
          <BookingForm pid={pid} resources={data.resources.filter((r) => !r.archived)} resourceId={creating.booking} day={days.find((d) => d >= todayIn(ZONE)) ?? week} onDone={() => setCreating(null)} />
        </Sheet>
      )}
      {selected && (
        <Sheet open dock detail="shift" step={{ id: selected.id, onOpen: (id) => open(id) }} onClose={() => open()} title={selected.title} tinted header={<DetailHead title={selected.title} meta={<><StateChip state={selected.state} /><AreaPath areaId={selected.areaId} /></>} contentKey={`shift:${selected.id}`} />}>
          {/* ADR 0176 (S4): Stand und Zeitpunkt · Besetzung und Angaben · Vorbereitung und Material (verknüpfte Arbeit) */}
          <div className="space-y-4">
            <DetailSection id={`shift-${selected.id}-state`} title={t('res.sec.state')} icon={CalendarClock} data-detail-section="stand">
              <ShiftCard pid={pid} shift={selected} mine={false} site={snapshot.project.site} />
            </DetailSection>
            <DetailSection id={`shift-${selected.id}-edit`} title={t('res.sec.edit')} icon={UserRound} data-detail-section="besetzung">
              <ShiftForm pid={pid} snapshot={snapshot} areas={areas} shift={selected} day={selected.startDay} onDone={() => open()} />
            </DetailSection>
            {/* ADR 0117: Aufgaben zu diesem Einsatz (Aufbau, Material …) – nur Planende */}
            <DetailSection id={`shift-${selected.id}-links`} title={t('res.sec.links')} icon={Package} data-detail-section="vorbereitung">
              <Linked projectId={pid} self={{ kind: 'shift', id: selected.id }} tools={snapshot.project.tools} projectKey={snapshot.project.key} onOpenTask={onOpenTask} />
            </DetailSection>
          </div>
        </Sheet>
      )}
    </div>
  );
}

function StateChip({ state }: { state: ShiftDto['state'] }) {
  const tone = state === 'confirmed' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' : state === 'declined' ? 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300' : state === 'open' ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300' : 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300';
  return (
    <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${tone}`} data-shift-state={state}>
      {t(`res.state.${state}` as MessageKey)}
    </span>
  );
}

function ShiftCard({ pid, shift: s, mine, site }: { pid: string; shift: ShiftDto; mine: boolean; site?: ProjectSiteDto | null }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  async function respond(answer: 'confirmed' | 'declined') {
    setBusy(true);
    try {
      await api.post(`/api/projects/${pid}/shifts/${s.id}/respond`, { opId: newOpId(), expectedVersion: s.version, answer, ...(note.trim() ? { note: note.trim() } : {}) });
      toast(t(answer === 'confirmed' ? 'res.confirmedToast' : 'res.declinedToast'));
      reload(pid);
    } catch (x) {
      fail(x);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={mine ? 'space-y-2 rounded-xl border border-zinc-200 p-4 dark:border-zinc-800' : 'space-y-2'} data-shift-card={s.title}>
      <div className="flex flex-wrap items-center gap-2">
        {mine && <span className="font-semibold">{s.title}</span>}
        {mine && <StateChip state={s.state} />}
      </div>
      <p className="text-sm tabular-nums">
        {dayLabel(s.startDay)} · {timeOf(s)}
      </p>
      {s.location && (
        <p className="flex items-start gap-2 text-sm">
          <MapPin className="mt-0.5 size-4 shrink-0 text-zinc-500" aria-hidden /> {s.location}
        </p>
      )}
      {s.location && <PlaceLinks address={s.location} site={site} />}
      {s.eventTitle && <p className="text-sm text-zinc-600 dark:text-zinc-400">{t(s.eventCancelled ? 'res.eventCancelled' : 'res.event', { title: s.eventTitle })}</p>}
      {s.instructions && <p className="text-sm whitespace-pre-line" data-shift-instructions="">{s.instructions}</p>}
      {s.material && (
        <p className="flex items-start gap-2 text-sm">
          <Package className="mt-0.5 size-4 shrink-0 text-zinc-500" aria-hidden /> {s.material}
        </p>
      )}
      {!mine && s.responseNote && <p className="text-xs text-zinc-500">{t('res.responseNote', { note: s.responseNote })}</p>}
      {mine && (
        <div className="flex flex-wrap items-end gap-2 pt-1">
          <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder={t('res.notePlaceholder')} aria-label={t('res.note')} className="w-full sm:w-auto sm:min-w-0 sm:flex-1" />
          <Button variant="primary" busy={busy} disabled={s.state === 'confirmed'} onClick={() => void respond('confirmed')}>
            {t('res.confirm')}
          </Button>
          <Button busy={busy} disabled={s.state === 'declined'} onClick={() => void respond('declined')}>
            {t('res.decline')}
          </Button>
        </div>
      )}
    </div>
  );
}

function useEvents(pid: string) {
  return useQuery({ queryKey: ['p', pid, 'events', 'list'], queryFn: () => api.get<EventListDto>(`/api/projects/${pid}/events`) });
}

function ShiftForm({ pid, snapshot, areas, shift, day, defaultArea, onDone }: { pid: string; snapshot: ProjectSnapshotDto; areas: AreaDto[]; shift?: ShiftDto; day: string; defaultArea?: string | null; onDone: () => void }) {
  const events = useEvents(pid);
  const [f, setF] = useState({ title: shift?.title ?? '', userId: shift?.userId ?? '', day: shift?.startDay ?? day, start: shift?.startTime ?? '09:00', end: shift?.endTime ?? '13:00', location: shift?.location ?? '', eventId: shift?.eventId ?? '', instructions: shift?.instructions ?? '', material: shift?.material ?? '', areaId: shift?.areaId ?? defaultArea ?? '' });
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }));
  const people = snapshot.members.filter((m) => !m.viaLink);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const body = { title: f.title.trim(), userId: f.userId || null, when: slotOf(f.day, f.start, f.end), location: f.location.trim() || null, eventId: f.eventId || null, instructions: f.instructions.trim() || null, material: f.material.trim() || null };
    try {
      if (shift) await track(`shift:${shift.id}`, 'shift.patch', t('res.sec.edit'), api.patch(`/api/projects/${pid}/shifts/${shift.id}`, { opId: newOpId(), expectedVersion: shift.version, patch: body }), { projectId: pid });
      else await api.post(`/api/projects/${pid}/shifts`, { opId: newOpId(), id: newUuid(), ...body, areaId: f.areaId || null });
      reload(pid);
      onDone();
    } catch (x) {
      fail(x);
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (!shift) return;
    try {
      await api.del(`/api/projects/${pid}/shifts/${shift.id}`, { opId: newOpId() });
      reload(pid);
      onDone();
    } catch (x) {
      fail(x);
    }
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-3" data-shift-form="">
      <Field label={t('res.shiftTitle')} hint={t('res.shiftTitleHint')}>
        <Input required autoFocus={!shift} value={f.title} maxLength={200} onChange={(e) => set('title', e.target.value)} />
      </Field>
      <Field label={t('res.person')} hint={t('res.personHint')}>
        <Select value={f.userId} onChange={(e) => set('userId', e.target.value)}>
          <option value="">{t('res.unassigned')}</option>
          {people.map((m) => (
            <option key={m.userId} value={m.userId}>
              {m.name}
            </option>
          ))}
        </Select>
      </Field>
      <div className="grid grid-cols-3 gap-3">
        <Field label={t('res.day')}>
          <Input required type="date" value={f.day} onChange={(e) => set('day', e.target.value)} />
        </Field>
        <Field label={t('res.from')}>
          <Input required type="time" value={f.start} onChange={(e) => set('start', e.target.value)} />
        </Field>
        <Field label={t('res.to')}>
          <Input required type="time" value={f.end} onChange={(e) => set('end', e.target.value)} />
        </Field>
      </div>
      <Field label={t('res.location')}>
        <Input value={f.location} maxLength={500} onChange={(e) => set('location', e.target.value)} data-shift-location="" />
        <UseSite site={snapshot.project.site} value={f.location} onUse={(v) => set('location', v)} />
      </Field>
      <Field label={t('res.instructions')}>
        <textarea value={f.instructions} maxLength={5000} rows={3} onChange={(e) => set('instructions', e.target.value)} className="w-full rounded-lg border border-zinc-300 bg-white p-2 text-sm dark:border-zinc-700 dark:bg-zinc-900" />
      </Field>
      <Field label={t('res.material')}>
        <Input value={f.material} maxLength={2000} onChange={(e) => set('material', e.target.value)} />
      </Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t('res.eventLink')}>
          <Select value={f.eventId} onChange={(e) => set('eventId', e.target.value)}>
            <option value="">{t('res.noEvent')}</option>
            {(events.data?.items ?? []).filter((x) => x.state === 'scheduled').map((x) => (
              <option key={x.id} value={x.id}>
                {x.title} ({x.startDay ? short(x.startDay) : ''})
              </option>
            ))}
          </Select>
        </Field>
        {!shift && areas.length > 0 && (
          <Field label={t('res.area')}>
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
      </div>
      <div className="flex justify-end gap-2">
        {shift && (
          <Button variant="ghost" onClick={() => void remove()}>
            {t('res.removeShift')}
          </Button>
        )}
        <Button type="submit" variant="primary" busy={busy}>
          {t('common.save')}
        </Button>
      </div>
    </form>
  );
}

function ResourceList({ pid, data, days, match, onBook }: { pid: string; data: ResourcesDto; days: string[]; match: (a: string | null) => boolean; onBook: (id: string | null) => void }) {
  const res = data.resources.filter((r) => match(r.areaId));
  async function setState(b: BookingDto, state: 'confirmed' | 'cancelled') {
    try {
      await api.patch(`/api/projects/${pid}/bookings/${b.id}`, { opId: newOpId(), expectedVersion: b.version, patch: { state } });
      reload(pid);
    } catch (x) {
      fail(x);
    }
  }
  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('res.bookingIntro')}</p>
      {res.length === 0 && <EmptyState data-res-empty="">{t('res.noResources')}</EmptyState>}
      {res.map((r) => {
        const bs = data.bookings.filter((b) => b.resourceId === r.id);
        const others = (data.busy ?? []).filter((b) => b.resourceId === r.id);
        return (
          <section key={r.id} className="rounded-xl border border-zinc-200 dark:border-zinc-800" data-resource={r.name}>
            <header className="flex flex-wrap items-center gap-2 border-b border-zinc-100 px-3 py-2 dark:border-zinc-800">
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className="truncate font-medium">{r.name}</span>
                  <AreaOriginChip areaId={r.areaId} className="max-w-40" />
                  {/* ADR 0096: gemeinsame Ressource der Arbeitsgruppe */}
                  {r.projectId === null && <span className="shrink-0 rounded-full bg-zinc-100 px-2 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300" data-res-shared="">{t('res.shared')}</span>}
                </span>
                <span className="block text-xs text-zinc-500">{[t(`res.kind.${r.kind}` as MessageKey), r.units > 1 ? t('res.units', { n: r.units }) : t('res.exclusive'), r.bufferMinutes ? t('res.buffer', { n: r.bufferMinutes }) : null, r.archived ? t('res.archived') : null].filter(Boolean).join(' · ')}</span>
              </span>
              {!r.archived && (
                <Button variant="ghost" onClick={() => onBook(r.id)} aria-label={t('res.bookOf', { name: r.name })}>
                  {t('res.book')}
                </Button>
              )}
            </header>
            <ul className="divide-y divide-zinc-100 text-sm dark:divide-zinc-800">
              {days.map((d) => {
                const onDay = <T extends { startDay: string; endDay: string; endTime: string }>(b: T) => b.startDay <= d && b.endDay >= d && !(b.endDay === d && b.endTime === '00:00' && b.startDay !== d);
                const list = bs.filter(onDay);
                const busy = others.filter(onDay);
                return (
                  <li key={d} className="flex gap-3 px-3 py-2">
                    <span className="w-20 shrink-0 text-xs text-zinc-500">{new Date(`${d}T12:00:00`).toLocaleDateString(locale, { weekday: 'short', day: '2-digit', month: '2-digit' })}</span>
                    <span className="min-w-0 flex-1 space-y-1">
                      {busy.map((b, i) => (
                        <span key={`busy-${i}`} className="flex flex-wrap items-center gap-2 text-zinc-500" data-busy="">
                          <span className="tabular-nums">{timeOf(b)}</span>
                          {r.units > 1 && <span className="text-xs">× {b.quantity}</span>}
                          <span className="text-xs">{t('res.busyOther')}</span>
                        </span>
                      ))}
                      {list.length === 0 && busy.length === 0 ? (
                        <span className="text-xs text-emerald-700 dark:text-emerald-400">{t('res.free')}</span>
                      ) : (
                        list.map((b) => (
                          <span key={b.id} className={`flex flex-wrap items-center gap-2 ${b.state === 'cancelled' ? 'text-zinc-400 line-through' : ''}`} data-booking={b.state}>
                            <span className="tabular-nums">{timeOf(b)}</span>
                            {r.units > 1 && <span className="text-xs">× {b.quantity}</span>}
                            <span className="text-xs text-zinc-500">{[t(`res.bstate.${b.state}` as MessageKey), b.eventTitle, b.cancelReason, b.note].filter(Boolean).join(' · ')}</span>
                            {b.state === 'requested' && (
                              <Button variant="ghost" onClick={() => void setState(b, 'confirmed')}>
                                {t('res.confirmBooking')}
                              </Button>
                            )}
                            {b.state !== 'cancelled' && (
                              <Button variant="ghost" onClick={() => void setState(b, 'cancelled')} aria-label={t('res.cancelBooking', { time: timeOf(b) })}>
                                {t('res.cancel')}
                              </Button>
                            )}
                          </span>
                        ))
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function ResourceForm({ pid, areas, defaultArea, onDone }: { pid: string; areas: AreaDto[]; defaultArea?: string | null; onDone: () => void }) {
  const [f, setF] = useState({ name: '', kind: 'room' as ResourceKind, units: '1', buffer: '0', note: '', areaId: defaultArea ?? '' });
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api.post(`/api/projects/${pid}/resources`, { opId: newOpId(), id: newUuid(), name: f.name.trim(), kind: f.kind, units: Math.max(1, Number(f.units) || 1), bufferMinutes: Math.max(0, Number(f.buffer) || 0), note: f.note.trim() || null, areaId: f.areaId || null });
      reload(pid);
      onDone();
    } catch (x) {
      fail(x);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-3" data-resource-form="">
      <Field label={t('res.name')}>
        <Input required autoFocus value={f.name} maxLength={200} onChange={(e) => setF({ ...f, name: e.target.value })} />
      </Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label={t('res.kind')}>
          <Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as ResourceKind })}>
            {(['room', 'material', 'vehicle', 'other'] as const).map((k) => (
              <option key={k} value={k}>
                {t(`res.kind.${k}` as MessageKey)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('res.unitsLabel')} hint={t('res.unitsHint')}>
          <Input type="number" min={1} max={10000} value={f.units} onChange={(e) => setF({ ...f, units: e.target.value })} />
        </Field>
        <Field label={t('res.bufferLabel')}>
          <Input type="number" min={0} max={1440} value={f.buffer} onChange={(e) => setF({ ...f, buffer: e.target.value })} />
        </Field>
      </div>
      {areas.length > 0 && (
        <Field label={t('res.area')}>
          <Select value={f.areaId} onChange={(e) => setF({ ...f, areaId: e.target.value })}>
            <option value="">{t('areas.all')}</option>
            {areas.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <div className="flex justify-end">
        <Button type="submit" variant="primary" busy={busy}>
          {t('common.save')}
        </Button>
      </div>
    </form>
  );
}

function BookingForm({ pid, resources, resourceId, day, onDone }: { pid: string; resources: ResourceDto[]; resourceId: string | null; day: string; onDone: () => void }) {
  const events = useEvents(pid);
  const [f, setF] = useState({ resourceId: resourceId ?? resources[0]?.id ?? '', day, start: '09:00', end: '12:00', quantity: '1', state: 'confirmed' as 'confirmed' | 'requested', eventId: '', note: '' });
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState<string | null>(null);
  const r = resources.find((x) => x.id === f.resourceId);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setConflict(null);
    try {
      await api.post(`/api/projects/${pid}/bookings`, { opId: newOpId(), id: newUuid(), resourceId: f.resourceId, when: slotOf(f.day, f.start, f.end), quantity: Math.max(1, Number(f.quantity) || 1), state: f.state, eventId: f.eventId || null, note: f.note.trim() || null });
      reload(pid);
      onDone();
    } catch (x) {
      if (x instanceof ApiError && x.body.code === 'resource_conflict') setConflict(x.message);
      else fail(x);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-3" data-booking-form="">
      <Field label={t('res.resource')}>
        <Select value={f.resourceId} onChange={(e) => setF({ ...f, resourceId: e.target.value })}>
          {resources.map((x) => (
            <option key={x.id} value={x.id}>
              {x.projectId === null ? `${x.name} (${t('res.shared')})` : x.name}
            </option>
          ))}
        </Select>
      </Field>
      <div className="grid grid-cols-3 gap-3">
        <Field label={t('res.day')}>
          <Input required type="date" value={f.day} onChange={(e) => setF({ ...f, day: e.target.value })} />
        </Field>
        <Field label={t('res.from')}>
          <Input required type="time" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} />
        </Field>
        <Field label={t('res.to')}>
          <Input required type="time" value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} />
        </Field>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {r && r.units > 1 && (
          <Field label={t('res.quantity')}>
            <Input type="number" min={1} max={r.units} value={f.quantity} onChange={(e) => setF({ ...f, quantity: e.target.value })} />
          </Field>
        )}
        <Field label={t('res.bookingState')}>
          <Select value={f.state} onChange={(e) => setF({ ...f, state: e.target.value as 'confirmed' | 'requested' })}>
            <option value="confirmed">{t('res.bstate.confirmed')}</option>
            <option value="requested">{t('res.bstate.requested')}</option>
          </Select>
        </Field>
        <Field label={t('res.eventLink')}>
          <Select value={f.eventId} onChange={(e) => setF({ ...f, eventId: e.target.value })}>
            <option value="">{t('res.noEvent')}</option>
            {(events.data?.items ?? []).filter((x) => x.state === 'scheduled').map((x) => (
              <option key={x.id} value={x.id}>
                {x.title} ({x.startDay ? short(x.startDay) : ''})
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label={t('res.note')}>
        <Input value={f.note} maxLength={2000} onChange={(e) => setF({ ...f, note: e.target.value })} />
      </Field>
      {conflict && (
        <div role="alert" data-booking-conflict="">
          <Notice kind="error">{conflict}</Notice>
        </div>
      )}
      <div className="flex justify-end">
        <Button type="submit" variant="primary" busy={busy}>
          {t('res.saveBooking')}
        </Button>
      </div>
    </form>
  );
}
