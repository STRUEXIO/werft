import { EventPlans } from './EventPlans.js';
import { PlaceLinks } from '../places/PlaceLinks.js';
import { UseSite } from '../places/UseSite.js';
import { ContentAreaDrag, useContentDrag, ContentDragItem } from '../areas/ContentAreaDrag.js';
import { ContentInlineMenu } from '../areas/ContentAreaMenuItem.js';
import { useBusinessAreaItems } from '../areas/businessAreaActions.js';
import { JournalCapture } from '../journal/JournalCapture.js';
import { EventInsights } from './EventInsights.js';
import { DateBlock, EventCard, relDay } from './EventCards.js';
import { useViewMode, CardSwitch, type ViewMode } from '../../ui/ViewSwitch.js';
import { useExportSource } from '../../platform/viewExport.js';
import { ExportButton } from '../export/ExportButton.js';
import '../../i18n/deLazy.js';
import { useDetailFull } from '../../ui/detailMode.js';
import { EmptyState, ToolHeader } from '../../ui/Tool.js';
import { LoadError, ViewSkeleton } from '../../ui/Skeleton.js';
import { lazy, Suspense, useEffect, useId, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { useAiStatus } from '../ai/useAi.js';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { Armchair, CalendarClock, CalendarPlus, CheckSquare, FileText, ListOrdered, MapPin, Plus, Sparkles, Timer, UserPlus, Users, Video, X } from 'lucide-react';
import { meetingLink, monthlyOptions, onlineUrl, todayIn, weekdayPosition, type SeriesMonthly } from '@werft/domain';
import { OnlineJoin, onlineShort, placeText } from './OnlineJoin.js';
import type { BoundTaskMove, AttendeeResponse, AreaDto, ContactDto, EventAgendaItem, EventListDto, LinkedItemDto, EventRegistrationsDto, LinkedMoveDto, ProjectEventDto, ProjectSnapshotDto, RegistrationDto } from '@werft/contracts';
import { t, type MessageKey, locale } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { qdefs, queryClient, useLinks, useMe } from '../../platform/queries.js';
import { createPage } from '../docs/docActions.js';
import { nameOr } from '../../platform/names.js';
import { useRights } from '../../platform/rights.js';
import { safeListHandled } from '../../platform/derive.js';
import { toast } from '../../platform/toast.js';
import { stepAttrs } from '../../ui/ListStepper.js';
import { Sheet } from '../../ui/Sheet.js';
import { DetailNav, DetailPanel } from '../../ui/DetailNav.js';
import { rememberReturn } from '../../platform/returnPath.js';
import { Button, Field, Input, Notice, Select } from '../../ui/ui.js';
import { areaMatcher, newAreaId, type AreaFilter } from '../areas/areaActions.js';
import { ICON, Linked } from '../project/Linked.js';
import { DetailSection } from '../../ui/DetailSection.js';
import { DetailHead } from '../../ui/DetailHead.js';
import { AreaOriginChip, AreaPath } from '../areas/areaOrigin.js';
import { track } from '../../platform/saveStatus.js';
import { usePeopleAccess } from '../people/PeopleView.js';

/**
 * Termine & Ablauf, Stufe 1 (W3, ADR 0072): Agenda – Kommendes zuerst, Entwürfe ohne Datum getrennt, Vergangenes
 * eingeklappt. Ein Termin ist keine Aufgabe; Vorbereitung entsteht als Aufgabe mit Herkunft. Absagen bleibt sichtbar.
 */
const key = (pid: string, ...rest: unknown[]) => ['p', pid, 'events', ...rest];
/** = EVENT_AGENDA_MAX (contracts) – kein Wert-Import: der zöge die zod-Schemas der Termine ins Startpaket */
const EVENT_AGENDA_MAX = 30;
const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const dayFmt = new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const dayFmtYear = new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
/** Kalendertag ohne Zonenumrechnung; das Jahr nur, wenn es nicht das laufende ist */
const fmtDay = (day: string) => (day.slice(0, 4) === String(new Date().getFullYear()) ? dayFmt : dayFmtYear).format(new Date(`${day}T00:00:00Z`));

export function whenText(e: ProjectEventDto): string {
  if (!e.startDay) return t('events.noDate');
  const days = e.endDay && e.endDay !== e.startDay ? `${fmtDay(e.startDay)} – ${fmtDay(e.endDay)}` : fmtDay(e.startDay);
  if (e.allDay) return `${days} · ${t('events.allDay')}`;
  return `${days} · ${e.startTime}–${e.endTime}${e.endDay !== e.startDay ? ` (${fmtDay(e.endDay!)})` : ''}`;
}

const RunSheetsSheet = lazy(() => import('./RunSheets.js'));
const GuestsSheet = lazy(() => import('./GuestsSheet.js'));

export function EventsView({ snapshot, areas, areaFilter, eventId, runSheetId, onOpenTask }: { snapshot: ProjectSnapshotDto; areas: AreaDto[]; areaFilter?: AreaFilter; eventId?: string; runSheetId?: string; onOpenTask: (id: string) => void }) {
  const pid = snapshot.project.id;
  const navigate = useNavigate();
  const rights = useRights();
  const canWrite = rights.edit && !rights.guest && !snapshot.project.limits;
  const q = useQuery({ queryKey: key(pid, 'list'), queryFn: () => api.get<EventListDto>(`/api/projects/${pid}/events`) });
  const projectedEvents = useBusinessAreaItems(pid, 'event', q.data?.items ?? []);
  const [creating, setCreating] = useState(false);
  // ADR 0342: Ablaufpläne (Minutenregie) – eigenes Fenster, erst bei Bedarf geladen
  const [runsheets, setRunsheets] = useState(!!runSheetId);
  // ADR 0352: Link auf einen Ablaufplan (`?ablauf=`) öffnet ihn – auch aus der schon offenen Ansicht
  useEffect(() => {
    if (runSheetId) setRunsheets(true);
  }, [runSheetId]);
  const [showPast, setShowPast] = useState(false);
  const match = areaMatcher(areas, areaFilter ?? 'alle');
  const today = todayIn(localZone());
  const groups = useMemo(() => {
    const all = projectedEvents.filter((e) => match(e.areaId));
    return {
      upcoming: all.filter((e) => e.startDay && e.endDay! >= today),
      drafts: all.filter((e) => !e.startDay),
      past: all.filter((e) => e.startDay && e.endDay! < today).reverse(),
    };
  }, [projectedEvents, today, match]);
  const open = (id?: string) => void navigate({ to: '/p/$projectId/termine', params: { projectId: pid }, search: id ? { termin: id } : {} });
  const names = new Map(snapshot.members.map((m) => [m.userId, m.name]));
  const me = useMe().data?.user.id ?? '';
  const zone = q.data?.timeZone ?? 'Europe/Berlin';
  // ADR 0250: Zeilen oder Karten, gemerkt je Person
  const [view, setView] = useViewMode('events');
  const gp = { pid, names, me, canWrite, onOpen: open, view, today, members: snapshot.members };
  // 0.201.0: „Ansicht exportieren“ – kommende Termine, Entwürfe und (wenn aufgeklappt) vergangene, wie angezeigt
  useExportSource(q.data ? async () => {
    const m = await import('../export/taskExport.js');
    const row = (e: ProjectEventDto) => [whenText(e), e.title, [e.location, e.onlineUrl].filter(Boolean).join(' · '), e.responsibleIds.map((id) => names.get(id) ?? '').filter(Boolean).join(', '), e.capacity ? `${e.seats.confirmed}/${e.capacity}` : e.seats.confirmed ? String(e.seats.confirmed) : '', areas.find((a) => a.id === e.areaId)?.name ?? (areas.length ? t('areas.general') : '')];
    const groupsOut = [
      { title: t('events.upcoming'), rows: groups.upcoming.map(row) },
      { title: t('events.drafts'), rows: groups.drafts.map(row) },
      ...(showPast ? [{ title: t('export.pastGroup'), rows: groups.past.map(row) }] : []),
    ].filter((g) => g.rows.length);
    const columns = [{ label: t('export.colWhen'), width: 30 }, { label: t('export.colTitle'), width: 36 }, { label: t('export.colPlace'), width: 24 }, { label: t('export.colResponsible'), width: 24 }, { label: t('export.colSeats'), width: 10, align: 'right' as const }, ...(areas.length ? [{ label: t('export.colArea'), width: 18 }] : [])];
    return { title: t('tools.events'), scope: [m.areaScopeText(areas, areaFilter ?? 'alle'), showPast ? t('export.scopePast') : null].filter((x): x is string => !!x), columns, groups: groupsOut.map((g) => ({ ...g, rows: areas.length ? g.rows : g.rows.map((r) => r.slice(0, 5)) })), file: t('tools.events') };
  } : null);

  return (<ContentAreaDrag>
    <div className="space-y-6" data-events="">
      <ToolHeader
        data-events-header=""
        title={<p className="text-sm font-normal text-zinc-600 dark:text-zinc-400">{t('events.intro')}</p>}
        secondary={
          <>
            <CardSwitch mode={view} onChange={setView} />
            <Button variant="ghost" onClick={() => setRunsheets(true)} data-runsheets-open="">
              <Timer className="size-4" aria-hidden /> {t('rs.open')}
            </Button>
            <ExportButton />
          </>
        }
        primary={
          canWrite ? (
            <Button variant="primary" onClick={() => setCreating(true)} data-event-new="">
              <Plus className="size-4" aria-hidden /> {t('events.new')}
            </Button>
          ) : undefined
        }
      />
      {/* ADR 0246: events at a glance – hideable */}
      {q.data && <EventInsights upcoming={groups.upcoming} today={today} onOpen={open} />}
      {creating && (
        <Sheet open onClose={() => setCreating(false)} title={t('events.new')}>
          <EventForm projectId={pid} snapshot={snapshot} areas={areas} defaultArea={newAreaId(areaFilter ?? 'alle')} zone={zone} onDone={(id) => (setCreating(false), id && open(id))} />
        </Sheet>
      )}
      {q.isError ? (
        <Notice kind="error">{(q.error as Error).message}</Notice>
      ) : !q.data ? (
        <ViewSkeleton kind="cards" />
      ) : !groups.upcoming.length && !groups.drafts.length && !groups.past.length ? (
        <EmptyState data-events-empty="">{t(canWrite ? 'events.empty' : 'events.emptyRead')}</EmptyState>
      ) : (
        <>
          {groups.upcoming.length > 0 && <Group {...gp} title={t('events.upcoming')} items={groups.upcoming} id="upcoming" />}
          {groups.drafts.length > 0 && <Group {...gp} title={t('events.drafts')} items={groups.drafts} id="drafts" />}
          {groups.past.length > 0 && (
            <section>
              <Button variant="ghost" onClick={() => setShowPast((x) => !x)} aria-expanded={showPast} data-events-past="">
                {t(showPast ? 'events.pastHide' : 'events.pastShow', { n: groups.past.length })}
              </Button>
              {showPast && <Group {...gp} items={groups.past} id="past" />}
            </section>
          )}
        </>
      )}
      {eventId && <Detail snapshot={snapshot} areas={areas} eventId={eventId} zone={zone} canWrite={canWrite} onClose={() => open()} onOpen={(id) => open(id)} onOpenTask={onOpenTask} />}
      {runsheets && (
        <Suspense fallback={null}>
          <RunSheetsSheet key={runSheetId ?? 'list'} project={snapshot.project} events={q.data?.items ?? []} canWrite={canWrite} areaId={newAreaId(areaFilter ?? 'alle')} openId={runSheetId} onClose={() => setRunsheets(false)} />
        </Suspense>
      )}
    </div>
</ContentAreaDrag>
  );
}

/**
 * ADR 0226: derselbe Termin-Arbeitsplatz außerhalb des Werkzeugs (angedockt neben einer Notiz). Rechte und Zeitzone
 * wie in der Terminliste; Schließen entscheidet die aufrufende Ansicht.
 */
export function EventSheet({ snapshot, areas, eventId, onClose, onOpenTask, actions }: { snapshot: ProjectSnapshotDto; areas: AreaDto[]; eventId: string; onClose: () => void; onOpenTask: (id: string) => void; actions?: ReactNode }) {
  const pid = snapshot.project.id;
  const rights = useRights();
  const canWrite = rights.edit && !rights.guest && !snapshot.project.limits;
  const q = useQuery({ queryKey: key(pid, 'list'), queryFn: () => api.get<EventListDto>(`/api/projects/${pid}/events`) });
  return <Detail snapshot={snapshot} areas={areas} eventId={eventId} zone={q.data?.timeZone ?? 'Europe/Berlin'} canWrite={canWrite} onClose={onClose} onOpenTask={onOpenTask} actions={actions} />;
}

/**
 * ADR 0226: Protokoll zum Termin. Gibt es schon eine verknüpfte Notiz, öffnet sie (mit dem Termin daneben); sonst
 * entsteht eine Notiz aus der Vorlage „Besprechung“ mit dem Ablauf als Überschriften – der Server verknüpft beide.
 */
const AiMinutes = lazy(() => import('../ai/AiMinutes.js').then((m) => ({ default: m.AiMinutes })));
const AiAgenda = lazy(() => import('../ai/AiAgenda.js').then((m) => ({ default: m.AiAgenda })));

function ProtocolButton({ event: e, snapshot, canCreate }: { event: ProjectEventDto; snapshot: ProjectSnapshotDto; canCreate: boolean }) {
  const pid = snapshot.project.id;
  const rights = useRights();
  const navigate = useNavigate();
  const withDocs = snapshot.project.tools.includes('docs');
  const links = useLinks(pid, 'event', e.id, withDocs);
  const pages = useQuery({ ...qdefs.pages(pid), enabled: withDocs && canCreate });
  const me = useMe().data?.user.id ?? '';
  // ADR 0313: minutes assistant – only while there is no protocol note yet
  const ai = useAiStatus(pid, withDocs && canCreate);
  const [minutes, setMinutes] = useState(false);
  if (!withDocs || !links.data) return null;
  const go = (seite: string) => void navigate({ to: '/p/$projectId/notizen', params: { projectId: pid }, search: { seite, termin: e.id } });
  const existing = links.data.items.find((i) => i.kind === 'page');
  if (existing)
    return (
      <Button variant="ghost" onClick={() => go(existing.id)} data-protocol-open="">
        <FileText className="size-4" aria-hidden /> {t('protocol.open')}
      </Button>
    );
  if (!canCreate || !rights.edit || !pages.data || !me) return null;
  return (
    <>
      <Button
        title={t('protocol.hint')}
        onClick={() => go(createPage(pid, pages.data.items, null, me, e.title, e.areaId, { template: 'meeting', noteDate: e.startDay ?? null, eventId: e.id }))}
        data-protocol-create=""
      >
        <FileText className="size-4" aria-hidden /> {t('protocol.create')}
      </Button>
      {ai.data?.enabled && (
        <Button variant="secondary" onClick={() => setMinutes(true)} data-protocol-ai="">
          <Sparkles className="size-4" aria-hidden /> {t('aiMinutes.open')}
        </Button>
      )}
      {minutes && ai.data && (
        <Suspense fallback={null}>
          <AiMinutes event={e} projectId={pid} pages={pages.data.items} me={me} status={ai.data} onCreated={(id) => (setMinutes(false), go(id))} onClose={() => setMinutes(false)} />
        </Suspense>
      )}
    </>
  );
}

function Group({ pid, title, items, names, me, onOpen, id, view, today, members, canWrite }: { pid: string; title?: string; items: ProjectEventDto[]; names: Map<string, string>; me: string; onOpen: (id: string) => void; id: string; view: ViewMode; today: string; members: ProjectSnapshotDto['members']; canWrite: boolean }) {
  return (
    <section aria-label={title} data-events-group={id} className="space-y-3">
      {title && (
        <div className="tool-section-head">
          <h2 className="text-base font-semibold">
            {title}
            <span className="ml-2 font-normal text-zinc-500 tabular-nums">{items.length}</span>
          </h2>
        </div>
      )}
      {view === 'karten' ? (
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" data-events-cards="">
          {items.map((e) => (
            <EventCard canWrite={canWrite} key={e.id} pid={pid} event={e} today={today} members={members} me={me} onOpen={() => onOpen(e.id)} />
          ))}
        </ul>
      ) : (
      <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
        {items.map((e) => (
          <ContentDragItem enabled={canWrite} content={{kind:'event',projectId:pid,item:e}} key={e.id} className={`flex min-w-0 items-start hover:bg-zinc-50 dark:hover:bg-zinc-900 ${e.state === 'cancelled' || (e.endDay && e.endDay < today) ? 'opacity-75' : ''}`}>
            <button type="button" onClick={() => onOpen(e.id)} className="flex w-full min-w-0 flex-1 items-start gap-3 px-3 py-3 text-left" data-event-row={e.id} data-event-state={e.state} {...stepAttrs('event', e.id)}>
              <DateBlock day={e.startDay} size="sm" muted={e.state === 'cancelled' || (!!e.endDay && e.endDay < today)} />
              <span className="min-w-0 flex-1">
                <span className={`block break-words font-medium ${e.state === 'cancelled' ? 'text-zinc-500 line-through' : ''}`}>{e.title}</span>
                {/* ADR 0132: Datum, Ort und Status gut lesbar (eigene Zeile, nicht klein und blass) */}
                <span className="block text-sm text-zinc-700 dark:text-zinc-300" data-event-when="">
                  {whenText(e)}
                  {e.startDay && e.endDay! >= today && <span className="text-zinc-500"> · {relDay(e.startDay, today, e.endDay)}</span>}
                  {placeText(e) && (
                    <>
                      {' · '}
                      {e.location}
                      {e.location && e.onlineUrl && ' · '}
                      {e.onlineUrl && (
                        <span className="inline-flex items-center gap-1" data-event-online="">
                          <Video className="size-3.5 text-zinc-500" aria-hidden />
                          {onlineShort(e.onlineUrl)}
                        </span>
                      )}
                    </>
                  )}
                  {e.state === 'cancelled' && <span className="ml-2 rounded-full bg-red-100 px-2 text-xs font-medium text-red-800 dark:bg-red-950 dark:text-red-300">{t('events.cancelled')}</span>}
                  {e.state === 'completed' && <span className="ml-2 rounded-full bg-zinc-100 px-2 text-xs font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">{t('events.completed')}</span>}
                </span>
                {e.responsibleIds.length > 0 && <span className="block text-xs text-zinc-500">{e.responsibleIds.map((u) => nameOr(names, u)).join(', ')}</span>}
                {/* ADR 0242: was am Termin hängt – Aufgaben mit Personen, dazu Notizen, Dateien, Personen als Zähler */}
                <EventLinks projectId={pid} eventId={e.id} />
              </span>
              {/* ADR 0101: eigener Beteiligungsstatus auf einen Blick */}
              {(() => {
                const mine = e.attendees.find((a) => a.userId === me);
                return mine && e.state === 'scheduled' ? (
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${RESPONSE_TONE[mine.response]}`} data-my-response={mine.response}>
                    {t(`events.resp.${mine.response}`)}
                  </span>
                ) : null;
              })()}
            </button>
            {/* ADR 0232: Herkunft aus Unterbereich – neben dem Zeilenknopf, damit sie selbst wählbar ist */}
            <AreaOriginChip areaId={e.areaId} className="mt-3 mr-3 max-w-40" />
            <ContentInlineMenu available={canWrite} content={{kind:'event',projectId:pid,item:e}} />
          </ContentDragItem>
        ))}
      </ul>
      )}
    </section>
  );
}

type FormState = { repeat: '' | 'day' | 'week' | 'week2' | 'month'; monthBy: SeriesMonthly; until: string; count: string; scope: 'one' | 'following'; title: string; allDay: boolean; startDay: string; endDay: string; startTime: string; endTime: string; timeZone: string; location: string; onlineUrl: string; notes: string; responsibleIds: string[]; areaId: string };

function fromEvent(e: ProjectEventDto | null, zone: string, areaId: string | null): FormState {
  return {
    repeat: '',
    monthBy: 'day',
    until: '',
    count: '',
    scope: 'one',
    title: e?.title ?? '',
    allDay: e ? e.allDay || !e.startDay : true,
    startDay: e?.startDay ?? '',
    endDay: e?.endDay && e.endDay !== e.startDay ? e.endDay : '',
    startTime: e?.startTime ?? '',
    endTime: e?.endTime ?? '',
    timeZone: e?.timeZone ?? zone,
    location: e?.location ?? '',
    onlineUrl: e?.onlineUrl ?? '',
    notes: e?.notes ?? '',
    responsibleIds: e?.responsibleIds ?? [],
    areaId: e?.areaId ?? areaId ?? '',
  };
}

function whenOf(f: FormState, pick?: 'earlier' | 'later') {
  if (!f.startDay) return null;
  if (f.allDay) return { allDay: true as const, startDay: f.startDay, endDay: f.endDay || null };
  return { allDay: false as const, startDay: f.startDay, startTime: f.startTime, endDay: f.endDay || null, endTime: f.endTime, timeZone: f.timeZone, ...(pick ? { pick } : {}) };
}

/** Anlegen oder bearbeiten. Zeitumstellung: der Server fragt zurück, hier wird gewählt (nie still) */
function EventForm({ projectId, snapshot, areas, event, defaultArea, zone, onDone }: { projectId: string; snapshot: ProjectSnapshotDto; areas: AreaDto[]; event?: ProjectEventDto; defaultArea?: string | null; zone: string; onDone: (id?: string) => void }) {
  const [f, setF] = useState<FormState>(() => fromEvent(event ?? null, zone, defaultArea ?? null));
  const [busy, setBusy] = useState(false);
  const [ambiguous, setAmbiguous] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // ADR 0089: Buchungsfolgen vor dem Verschieben – mitverschieben oder nur den Termin
  const [linked, setLinked] = useState<{ items: LinkedMoveDto[]; tasks: BoundTaskMove[]; pick?: 'earlier' | 'later' } | null>(null);
  // B1.4: einzelne Buchungen/Einsätze bewusst am alten Zeitpunkt lassen (Konflikt offen lassen statt alles abbrechen)
  const [keepIds, setKeepIds] = useState<Set<string>>(new Set());
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => (setF((x) => ({ ...x, [k]: v })), setAmbiguous(null), setError(null), setLinked(null));
  const people = snapshot.members.filter((m) => m.role !== 'guest');
  const timedIncomplete = !!f.startDay && !f.allDay && (!f.startTime || !f.endTime);
  const zones = [...new Set([zone, f.timeZone, localZone(), 'Europe/Berlin', 'Europe/London', 'Europe/Zurich', 'Europe/Vienna', 'America/New_York', 'Asia/Tokyo'])];

  async function save(pick?: 'earlier' | 'later', move?: 'move' | 'keep') {
    setBusy(true);
    setError(null);
    const opId = newOpId();
    const body = { title: f.title.trim(), when: whenOf(f, pick), location: f.location.trim() || null, onlineUrl: f.onlineUrl.trim() || null, notes: f.notes.trim() || null, responsibleIds: f.responsibleIds };
    // Zeit geändert und es hängen Buchungen/Einsätze am Termin: erst fragen
    if (event?.startDay && body.when && !move && JSON.stringify(body.when) !== JSON.stringify(whenOf(fromEvent(event, zone, null), pick))) {
      try {
        const pv = await api.post<{ items: LinkedMoveDto[]; tasks?: BoundTaskMove[] }>(`/api/events/${event.id}/move-preview`, { when: body.when, ...(event.series ? { scope: f.scope } : {}) });
        if (pv.items.length || pv.tasks?.length) {
          setKeepIds(new Set());
          setLinked({ items: pv.items, tasks: pv.tasks ?? [], pick });
          setBusy(false);
          return;
        }
      } catch {
        // ohne Vorschau (z. B. keine Planungsrechte) einfach den Termin ändern
      }
    }
    // ADR 0079: Serie – Einheit/Abstand aus der Auswahl, Ende als Tag oder Anzahl
    const series =
      !event && f.repeat && f.startDay
        ? { unit: f.repeat === 'week2' ? 'week' : f.repeat, interval: f.repeat === 'week2' ? 2 : 1, ...(f.until ? { until: f.until } : { count: Number(f.count) || 2 }), ...(f.repeat === 'month' && f.monthBy !== 'day' && monthlyOptions(f.startDay).includes(f.monthBy) ? { by: f.monthBy } : {}) }
        : undefined;
    try {
      if (event) {
        // ADR 0176: Bestätigung im Kopf (Speicherstatus), kein Erfolgs-Toast
        await track(`event:${event.id}`, 'event.patch', t('events.op.details'), api.patch(`/api/events/${event.id}`, { opId, expectedVersion: event.version, patch: body, ...(event.series ? { scope: f.scope } : {}), ...(move ? { linked: move } : {}), ...(move === 'move' && keepIds.size ? { keepLinked: [...keepIds] } : {}) }), { projectId });
        if (move === 'move') void queryClient.invalidateQueries({ queryKey: ['p', projectId, 'resources'] });
        if ((event.areaId ?? '') !== f.areaId) await api.put(`/api/events/${event.id}/area`, { opId: newOpId(), areaId: f.areaId || null });
        void queryClient.invalidateQueries({ queryKey: key(projectId) });
        onDone(event.id);
      } else {
        const id = newUuid();
        const r = await api.post<ProjectEventDto>(`/api/projects/${projectId}/events`, { opId, id, ...body, areaId: f.areaId || null, ...(series ? { series } : {}) });
        void queryClient.invalidateQueries({ queryKey: key(projectId) });
        if (r.series) toast(t('events.seriesCreated', { n: r.series.count }), { kind: 'success' });
        if (r.skipped?.length) toast(t('events.seriesSkipped', { days: r.skipped.map(fmtDay).join(', ') }));
        onDone(id);
      }
    } catch (e) {
      if (e instanceof ApiError && e.code === 'time_ambiguous') setAmbiguous(e.message);
      else if (e instanceof ApiError && e.status === 409) {
        void queryClient.invalidateQueries({ queryKey: key(projectId) });
        setError(t('events.conflict'));
      } else setError(e instanceof ApiError ? e.message : t('error.generic'));
    } finally {
      setBusy(false);
    }
  }
  const submit = (e: FormEvent) => (e.preventDefault(), void save());

  return (
    <form onSubmit={submit} className="space-y-3" data-event-form="">
      <Field label={t('events.title')}>
        <Input required autoFocus={!event} value={f.title} maxLength={200} onChange={(e) => set('title', e.target.value)} />
      </Field>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" checked={f.allDay} onChange={(e) => set('allDay', e.target.checked)} className="size-5" />
        {t('events.allDay')}
      </label>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t('events.startDay')} hint={!f.startDay ? t('events.draftHint') : undefined}>
          <Input type="date" value={f.startDay} onChange={(e) => set('startDay', e.target.value)} />
        </Field>
        <Field label={t('events.endDay')} hint={t('events.endDayHint')}>
          <Input type="date" value={f.endDay} min={f.startDay || undefined} onChange={(e) => set('endDay', e.target.value)} />
        </Field>
        {!f.allDay && (
          <>
            <Field label={t('events.startTime')}>
              <Input type="time" value={f.startTime} required={!!f.startDay} onChange={(e) => set('startTime', e.target.value)} />
            </Field>
            <Field label={t('events.endTime')}>
              <Input type="time" value={f.endTime} required={!!f.startDay} onChange={(e) => set('endTime', e.target.value)} />
            </Field>
            <Field label={t('events.timeZone')} hint={[t('events.zoneDefault', { zone }), f.timeZone !== localZone() ? t('events.zoneHint', { zone: localZone() }) : ''].filter(Boolean).join(' ')}>
              <Select value={f.timeZone} onChange={(e) => set('timeZone', e.target.value)}>
                {zones.map((z) => (
                  <option key={z} value={z}>
                    {z}
                  </option>
                ))}
              </Select>
            </Field>
          </>
        )}
      </div>
      {!event && f.startDay && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" data-event-repeat="">
          <Field label={t('events.repeat')}>
            <Select value={f.repeat} onChange={(e) => set('repeat', e.target.value as FormState['repeat'])}>
              <option value="">{t('events.repeat.none')}</option>
              <option value="day">{t('events.repeat.day')}</option>
              <option value="week">{t('events.repeat.week')}</option>
              <option value="week2">{t('events.repeat.week2')}</option>
              <option value="month">{t('events.repeat.month')}</option>
            </Select>
          </Field>
          {/* ADR 0240: monatlich am gleichen Tag oder am n-ten/letzten Wochentag (z. B. jeden 2. Mittwoch) */}
          {f.repeat === 'month' && monthlyOptions(f.startDay).length > 1 && (
            <Field label={t('events.repeatMonthBy')}>
              <Select value={monthlyOptions(f.startDay).includes(f.monthBy) ? f.monthBy : 'day'} onChange={(e) => set('monthBy', e.target.value as SeriesMonthly)} data-event-month-by="">
                {monthlyOptions(f.startDay).map((b) => (
                  <option key={b} value={b}>
                    {monthlyText(b, f.startDay)}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {f.repeat && (
            <div className="grid grid-cols-2 gap-2">
              <Field label={t('events.repeatUntil')}>
                <Input type="date" value={f.until} min={f.startDay} onChange={(e) => (set('until', e.target.value), e.target.value && set('count', ''))} />
              </Field>
              <Field label={t('events.repeatCount')}>
                <Input type="number" min={2} max={60} inputMode="numeric" value={f.count} onChange={(e) => (set('count', e.target.value), e.target.value && set('until', ''))} />
              </Field>
            </div>
          )}
          {f.repeat && <p className="text-xs text-zinc-500 sm:col-span-2">{t('events.repeatHint')}</p>}
        </div>
      )}
      {event?.series && (
        <fieldset className="space-y-1" data-event-scope="">
          <legend className="text-sm font-medium">{t('events.scope')}</legend>
          {(['one', 'following'] as const).map((x) => (
            <label key={x} className="flex min-h-11 items-center gap-2 text-sm">
              <input type="radio" name="scope" className="size-5" checked={f.scope === x} onChange={() => set('scope', x)} />
              {t(`events.scope.${x}`)}
            </label>
          ))}
        </fieldset>
      )}
      {/* ADR 0231: Ort und Online-Teilnahme getrennt – beides ausgefüllt = hybrid */}
      <Field label={t('events.location')} hint={onlineUrl(f.location) ? undefined : t('events.locationHint')}>
        <Input value={f.location} maxLength={500} onChange={(e) => set('location', e.target.value)} placeholder={t('events.locationPlaceholder')} data-event-location="" />
      </Field>
      <UseSite site={snapshot.project.site} value={f.location} onUse={(v) => set('location', v)} />
      {onlineUrl(f.location) && !f.onlineUrl.trim() && (
        <p className="-mt-2 flex flex-wrap items-center gap-2 text-sm text-zinc-600 dark:text-zinc-400" data-event-location-link="">
          {t('events.locationIsLink')}
          <Button type="button" variant="ghost" onClick={() => setF((x) => ({ ...x, onlineUrl: x.location.trim(), location: '' }))}>
            {t('events.moveToOnline')}
          </Button>
        </p>
      )}
      <Field label={t('events.onlineUrl')} hint={f.onlineUrl.trim() && !onlineUrl(f.onlineUrl) ? undefined : t('events.onlineHint')} error={f.onlineUrl.trim() && !onlineUrl(f.onlineUrl) ? t('events.onlineInvalid') : undefined}>
        <Input type="url" inputMode="url" value={f.onlineUrl} maxLength={2000} onChange={(e) => set('onlineUrl', e.target.value)} placeholder="https://teams.microsoft.com/…" data-event-online-input="" />
      </Field>
      {meetingLink(f.onlineUrl)?.known && <p className="-mt-2 flex items-center gap-2 text-sm text-zinc-600 dark:text-zinc-400" data-event-online-provider=""><Video className="size-4" aria-hidden />{t('online.recognized', { provider: meetingLink(f.onlineUrl)!.provider })}</p>}
      <Field label={t('events.notes')} hint={t('events.notesHint')}>
        <textarea value={f.notes} rows={3} maxLength={5000} onChange={(e) => set('notes', e.target.value)} className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-base sm:text-sm dark:border-zinc-700 dark:bg-zinc-900" />
      </Field>
      {people.length > 1 && (
        <fieldset className="space-y-1">
          <legend className="text-sm font-medium">{t('events.responsible')}</legend>
          <div className="flex flex-wrap gap-x-4">
            {people.map((m) => (
              <label key={m.userId} className="flex min-h-11 items-center gap-2 text-sm">
                <input type="checkbox" className="size-5" checked={f.responsibleIds.includes(m.userId)} onChange={(e) => set('responsibleIds', e.target.checked ? [...f.responsibleIds, m.userId] : f.responsibleIds.filter((x) => x !== m.userId))} />
                {m.name}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {areas.length > 0 && (
        <Field label={t('events.area')}>
          <Select value={f.areaId} onChange={(e) => set('areaId', e.target.value)}>
            <option value="">{t('areas.general')}</option>
            {areas.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {error && <Notice kind="error">{error}</Notice>}
      {linked ? (
        <div className="space-y-2 rounded-xl border border-sky-300 bg-sky-50 p-3 text-sm dark:border-sky-800 dark:bg-sky-950/40" data-event-linked="">
          {linked.tasks.length > 0 && (
            <>
              <p className="font-medium">{t('events.boundTitle')}</p>
              <ul className="space-y-1" data-bound-tasks="">
                {linked.tasks.map((x) => (
                  <li key={x.taskId} data-bound-task={x.taskId}>
                    {t('events.boundTask', { title: x.title, from: x.from ? fmtDay(x.from) : '–', to: fmtDay(x.to) })}
                  </li>
                ))}
              </ul>
            </>
          )}
          {linked.items.length > 0 && <p className="font-medium">{t('events.linkedTitle')}</p>}
          <ul className="space-y-1">
            {linked.items.map((x) => (
              <li key={x.id} data-linked-move={x.kind} className="space-y-1">
                {t(x.kind === 'booking' ? 'events.linkedBooking' : 'events.linkedShift', { title: x.title, from: x.from, to: x.to })}
                {x.conflict && <span className="block text-xs text-red-700 dark:text-red-400">{x.conflict}</span>}
                <label className="flex min-h-11 items-center gap-2 text-xs sm:min-h-8" data-linked-keep={x.id}>
                  <input
                    type="checkbox"
                    className="size-4"
                    checked={keepIds.has(x.id)}
                    onChange={(e) =>
                      setKeepIds((k) => {
                        const n = new Set(k);
                        if (e.target.checked) n.add(x.id);
                        else n.delete(x.id);
                        return n;
                      })
                    }
                  />
                  {t('events.linkedKeepOne')}
                </label>
              </li>
            ))}
          </ul>
          {linked.items.length > 0 ? (
            <>
              <p className="text-xs text-zinc-600 dark:text-zinc-400">{t('events.linkedHint')}</p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="primary" onClick={() => void save(linked.pick, 'move')} busy={busy} disabled={linked.items.some((x) => !!x.conflict && !keepIds.has(x.id))} data-linked-move-all="">
                  {keepIds.size ? t('events.linkedMovePartly', { n: keepIds.size }) : t('events.linkedMove')}
                </Button>
                <Button type="button" onClick={() => void save(linked.pick, 'keep')} busy={busy}>
                  {t('events.linkedKeep')}
                </Button>
              </div>
            </>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="primary" onClick={() => void save(linked.pick, 'keep')} busy={busy} data-bound-confirm="">
                {t('events.boundConfirm')}
              </Button>
              <Button type="button" variant="ghost" onClick={() => setLinked(null)}>
                {t('common.cancel')}
              </Button>
            </div>
          )}
        </div>
      ) : ambiguous ? (
        <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-800 dark:bg-amber-950/40" data-event-ambiguous="">
          <p>{ambiguous}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" onClick={() => void save('earlier')} busy={busy}>
              {t('events.pickEarlier')}
            </Button>
            <Button type="button" onClick={() => void save('later')} busy={busy}>
              {t('events.pickLater')}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" busy={busy} disabled={!f.title.trim() || timedIncomplete || (!!f.onlineUrl.trim() && !onlineUrl(f.onlineUrl)) || (!event && !!f.repeat && !f.until && !f.count)}>
            {event ? t('common.save') : f.startDay ? t('events.create') : t('events.createDraft')}
          </Button>
          <Button type="button" variant="ghost" onClick={() => onDone(event?.id)}>
            {t('common.cancel')}
          </Button>
        </div>
      )}
    </form>
  );
}

function Detail({ snapshot, areas, eventId, zone, canWrite, onClose, onOpen, onOpenTask, actions: extra }: { snapshot: ProjectSnapshotDto; areas: AreaDto[]; eventId: string; zone: string; canWrite: boolean; onClose: () => void; onOpen?: (id: string) => void; onOpenTask: (id: string) => void; actions?: ReactNode }) {
  const pid = snapshot.project.id;
  const q = useQuery({ queryKey: key(pid, 'one', eventId), queryFn: () => api.get<ProjectEventDto>(`/api/events/${eventId}`), retry: false });
  const navigate = useNavigate();
  const e = useBusinessAreaItems(pid, 'event', q.data ? [q.data] : [])[0];
  const [mode, setMode] = useState<null | 'edit' | 'cancel' | 'prep'>(null);
  // U04: Bereiche wie bei Aufgaben – Übersicht zuerst, Ablauf/Beteiligte und Teilnahme nur, wo vorhanden
  // ADR 0361: `?terminbereich=gaeste` öffnet den Termin bei den Gästen (z. B. aus einem Plan)
  const bereich = (useSearch({ strict: false }) as { terminbereich?: string }).terminbereich;
  const [tab, setTab] = useState<'uebersicht' | 'ablauf' | 'teilnahme'>(bereich === 'gaeste' ? 'teilnahme' : 'uebersicht');
  const navId = useId();
  const me = useMe().data?.user.id ?? '';
  const [reason, setReason] = useState('');
  const [cancelScope, setCancelScope] = useState<'one' | 'following'>('one');
  const [prep, setPrep] = useState({ title: '', days: '', bind: true, workdays: false });
  const names = new Map(snapshot.members.map((m) => [m.userId, m.name]));
  const reload = () => void queryClient.invalidateQueries({ queryKey: key(pid) });
  const fail = (err: unknown) => toast(err instanceof ApiError ? err.message : t('error.generic'), { kind: 'error' });
  async function cancel(cancelled: boolean) {
    try {
      await api.post(`/api/events/${eventId}/cancel`, { opId: newOpId(), cancelled, reason: reason.trim() || null, ...(cancelled ? { scope: cancelScope } : {}) });
      reload();
      setMode(null);
      toast(t(cancelled ? 'events.didCancel' : 'events.didRestore'), { kind: 'success' });
    } catch (err) {
      fail(err);
    }
  }
  async function complete(completed: boolean) {
    try {
      await api.post(`/api/events/${eventId}/complete`, { opId: newOpId(), completed });
      reload();
      toast(t(completed ? 'events.didComplete' : 'events.didReopen'), { kind: 'success' });
    } catch (err) {
      fail(err);
    }
  }
  async function remove() {
    try {
      await api.del(`/api/events/${eventId}`, { opId: newOpId() });
      reload();
      onClose();
    } catch (err) {
      fail(err);
    }
  }
  async function toTask(ev: FormEvent) {
    ev.preventDefault();
    await sendTask(false);
  }
  async function sendTask(safeList: boolean) {
    try {
      const days = prep.days === '' ? undefined : Number(prep.days);
      await api.post(`/api/events/${eventId}/tasks`, { opId: newOpId(), title: prep.title.trim(), ...(days !== undefined ? { daysBefore: days, bind: prep.bind, unit: prep.workdays ? 'workdays' : 'days' } : {}), ...(safeList ? { safeList } : {}) });
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'links'] });
      setPrep({ title: '', days: '', bind: true, workdays: false });
      setMode(null);
      toast(t('events.prepDone'), { kind: 'success' });
    } catch (err) {
      if (!safeListHandled(err, () => void sendTask(true))) fail(err);
    }
  }
  const withAblauf = !!e && (canWrite || e.agenda.length > 0 || e.attendees.length > 0);
  // ADR 0361: Gäste sind immer zu finden – ohne Werkzeug „Personen“ mit Hinweis, wie man es zuschaltet
  // ADR 0361: auch ein Entwurf ohne Datum hat Gäste – Gästelisten entstehen oft, bevor der Termin feststeht
  const withTeilnahme = !!e && (snapshot.project.tools.includes('people') || e.capacity !== null || canWrite);
  const tabs =
    !e || mode === 'edit'
      ? []
      : [
          { id: 'uebersicht' as const, label: t('events.tab.overview'), icon: FileText },
          ...(withAblauf ? [{ id: 'ablauf' as const, label: t('events.tab.plan'), icon: ListOrdered, count: e.agenda.length + e.attendees.length }] : []),
          ...(withTeilnahme ? [{ id: 'teilnahme' as const, label: t('events.tab.participation'), icon: Users, count: e.seats.confirmed + e.seats.requested + e.seats.waitlist }] : []),
        ];
  const current = tabs.some((x) => x.id === tab) ? tab : 'uebersicht';
  const full = useDetailFull('event');
  const mine = e?.attendees.find((a) => a.userId === me);
  const planEl = e ? (
    <>

              <Agenda event={e} canWrite={canWrite && e.state !== 'cancelled'} onSaved={reload} onFail={fail} />
              <EventPlans project={snapshot.project} event={e} canWrite={canWrite} navId={navId} />
                </>
  ) : null;
  const participationEl = e ? (
    <>

              <Participation event={e} project={snapshot.project} canWrite={canWrite} withPeople={snapshot.project.tools.includes('people')} onSaved={reload} onFail={fail} />
                </>
  ) : null;
  const peopleEl = e ? (
    <>
      {withAblauf && <Attendees event={e} snapshot={snapshot} canWrite={canWrite} onSaved={reload} onFail={fail} />}
      {withTeilnahme && participationEl}
    </>
  ) : null;
  const overviewEl = e ? (
    <>

          {/* ADR 0176 (S4): Zweck und Stand · Zeitpunkt und Ort · Beteiligte · Vorbereitung und Material – feste Reihenfolge */}
          <DetailSection id={`${navId}-sec-stand`} title={t('events.sec.state')} icon={FileText} data-detail-section="stand">
            {e.state === 'cancelled' && (
              <Notice>
                {t('events.cancelledNote')}
                {e.cancelReason ? ` ${t('events.reasonIs', { reason: e.cancelReason })}` : ''}
              </Notice>
            )}
            {e.state === 'completed' && <Notice>{t('events.completedNote', { name: nameOr(names, e.completedBy ?? '') })}</Notice>}
            {e.notes ? <p className="whitespace-pre-wrap break-words text-sm text-zinc-700 dark:text-zinc-300">{e.notes}</p> : <p className="text-sm text-zinc-500">{t('events.noNotes')}</p>}
            {e.responsibleIds.length > 0 && <p className="text-sm">{t('events.responsibleAre', { names: e.responsibleIds.map((u) => nameOr(names, u)).join(', ') })}</p>}
            {/* eigene Antwort ist die Hauptaktion für Beteiligte */}
            {mine && e.state === 'scheduled' && <MyResponse event={e} mine={mine} onSaved={reload} onFail={fail} />}
            {canWrite && mode === null && (
<div className="flex flex-wrap gap-2" data-event-state-actions="">
                <JournalCapture source={{ projectId: pid, kind: 'event', id: e.id, title: e.title, areaId: e.areaId, entryKind: 'meeting' }} />
                <ProtocolButton event={e} snapshot={snapshot} canCreate />
                {e.state === 'scheduled' && started(e) && (
                  <Button onClick={() => void complete(true)} data-event-complete="">
                    {t('events.markCompleted')}
                  </Button>
                )}
                {e.state === 'completed' && (
                  <Button variant="ghost" onClick={() => void complete(false)}>
                    {t('events.reopen')}
                  </Button>
                )}
                {e.state === 'scheduled' && (
                  <Button variant="ghost" onClick={() => setMode('cancel')}>
                    {t('events.cancel')}
                  </Button>
                )}
                {e.state === 'cancelled' && (
                  <Button variant="ghost" onClick={() => void cancel(false)}>
                    {t('events.restore')}
                  </Button>
                )}
                {e.state === 'draft' && (
                  <Button variant="ghost" onClick={() => void remove()}>
                    {t('events.removeDraft')}
                  </Button>
                )}
              </div>
            )}
          {!(canWrite && mode === null) && <ProtocolButton event={e} snapshot={snapshot} canCreate={false} />}
          {mode === 'cancel' && (
            <form onSubmit={(ev) => (ev.preventDefault(), void cancel(true))} className="space-y-2" data-event-cancel="">
              <Field label={t('events.reason')} hint={t('events.cancelHint')}>
                <Input value={reason} maxLength={500} onChange={(ev) => setReason(ev.target.value)} />
              </Field>
              {e.series && (
                <fieldset className="space-y-1">
                  <legend className="text-sm font-medium">{t('events.scope')}</legend>
                  {(['one', 'following'] as const).map((x) => (
                    <label key={x} className="flex min-h-11 items-center gap-2 text-sm">
                      <input type="radio" name="cancel-scope" className="size-5" checked={cancelScope === x} onChange={() => setCancelScope(x)} />
                      {t(`events.scope.${x}`)}
                    </label>
                  ))}
                </fieldset>
              )}
              <div className="flex flex-wrap gap-2">
                <Button type="submit" variant="primary">
                  {t('events.cancelNow')}
                </Button>
                <Button type="button" variant="ghost" onClick={() => setMode(null)}>
                  {t('common.cancel')}
                </Button>
              </div>
            </form>
          )}
          </DetailSection>
          <DetailSection id={`${navId}-sec-zeit`} title={t('events.sec.when')} icon={CalendarClock} tone={e.linkedOff ? 'attention' : undefined} data-detail-section="zeit">
            {!!e.linkedOff && (
              <div className="space-y-1 text-sm" data-event-linked-off={e.linkedOff}>
                <p className="font-medium text-amber-800 dark:text-amber-300">{t('events.linkedOff', { n: e.linkedOff })}</p>
                {snapshot.project.tools.includes('resources') && (
                  <Button variant="ghost" onClick={() => void navigate({ to: '/p/$projectId/einsaetze', params: { projectId: pid }, search: { tag: e.startDay ?? undefined } })}>
                    {t('events.linkedOffOpen')}
                  </Button>
                )}
              </div>
            )}
            <p className="font-medium" data-event-when="">{whenText(e)}</p>
            {e.series && (
              <p className="text-xs text-zinc-500" data-event-series="">
                {t('events.seriesOf', { i: e.series.index, n: e.series.count })}
                {e.startDay && ` · ${seriesRuleText(e.series.rule, e.startDay)}`}
              </p>
            )}
            {!e.allDay && e.startDay && e.timeZone !== localZone() && <p className="text-xs text-zinc-500">{t('events.inZone', { zone: e.timeZone })}</p>}
            {e.location && (
              <p className="flex items-center gap-2 text-sm" data-event-place="">
                <MapPin className="size-4 shrink-0 text-zinc-500" aria-hidden /> <span className="min-w-0 break-words">{e.location}</span>
              </p>
            )}
            {e.location && <PlaceLinks address={e.location} site={snapshot.project.site} />}
            {/* ADR 0231: Teilnahmelink als Knopf statt langer Adresse */}
            <OnlineJoin url={e.onlineUrl} />
          </DetailSection>
          {!full && (withAblauf || withTeilnahme) && (
            <DetailSection id={`${navId}-sec-beteiligte`} title={t('events.sec.people')} icon={Users} data-detail-section="beteiligte">
              <div className="flex flex-wrap gap-2 text-sm" data-event-summary="">
                {withAblauf && (
                  <button type="button" onClick={() => setTab('ablauf')} className="min-h-11 rounded-lg border border-zinc-200 px-3 text-left hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-900">
                    {t('events.summaryPlan', { agenda: e.agenda.length, people: e.attendees.length })}
                  </button>
                )}
                {withTeilnahme && (
                  <button type="button" onClick={() => setTab('teilnahme')} className="min-h-11 rounded-lg border border-zinc-200 px-3 text-left hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-900">
                    {e.capacity !== null ? t('reg.seatsOf', { n: e.seats.confirmed, of: e.capacity }) : t('reg.seats', { n: e.seats.confirmed })}
                  </button>
                )}
              </div>
            </DetailSection>
          )}
          <DetailSection
            id={`${navId}-sec-vorbereitung`}
            title={t('events.sec.prep')}
            icon={CalendarPlus}
            data-detail-section="vorbereitung"
            actions={
              canWrite && mode === null ? (
                <Button variant="ghost" onClick={() => setMode('prep')} data-event-prep="">
                  <Plus className="size-4" aria-hidden /> {t('events.prep')}
                </Button>
              ) : undefined
            }
          >
          {mode === 'prep' && (
            <form onSubmit={(ev) => void toTask(ev)} className="space-y-2" data-event-prep-form="">
              {/* ADR 0171 (W5): das Angebot sagt, was entsteht und was getrennt bleibt */}
              <p className="text-sm text-zinc-600 dark:text-zinc-400" data-prep-effect="">{t('events.prepEffect')}</p>
              <Field label={t('events.prepTitle')}>
                <Input required autoFocus value={prep.title} maxLength={500} onChange={(ev) => setPrep((x) => ({ ...x, title: ev.target.value }))} />
              </Field>
              {e.startDay && (
                <Field label={t('events.prepDays')}>
                  <Input type="number" min={0} max={365} inputMode="numeric" value={prep.days} onChange={(ev) => setPrep((x) => ({ ...x, days: ev.target.value }))} />
                </Field>
              )}
              {/* ADR 0114: ausdrückliche Wahl – Frist wandert mit dem Termin (Vorgabe) oder bleibt fest */}
              {e.startDay && prep.days !== '' && (
                <fieldset className="space-y-1 text-sm" data-prep-binding="">
                  <label className="flex min-h-10 items-center gap-2">
                    <input type="radio" name="prep-bind" checked={prep.bind} onChange={() => setPrep((x) => ({ ...x, bind: true }))} /> {t('events.prepBind')}
                  </label>
                  <label className="flex min-h-10 items-center gap-2">
                    <input type="radio" name="prep-bind" checked={!prep.bind} onChange={() => setPrep((x) => ({ ...x, bind: false }))} /> {t('events.prepFixed')}
                  </label>
                  <label className="flex min-h-10 items-center gap-2">
                    <input type="checkbox" checked={prep.workdays} onChange={(ev) => setPrep((x) => ({ ...x, workdays: ev.target.checked }))} /> {t('events.prepWorkdays')}
                  </label>
                </fieldset>
              )}
              <div className="flex flex-wrap gap-2">
                <Button type="submit" variant="primary" disabled={!prep.title.trim()}>
                  {t('events.prepCreate')}
                </Button>
                <Button type="button" variant="ghost" onClick={() => setMode(null)}>
                  {t('common.cancel')}
                </Button>
              </div>
            </form>
          )}
            <p className="text-xs text-zinc-500">{t('events.sec.prepHint')}</p>
            <Linked projectId={pid} self={{ kind: 'event', id: e.id }} tools={snapshot.project.tools} projectKey={snapshot.project.key} onOpenTask={onOpenTask} emptyAction={false} />
          </DetailSection>
              </>
  ) : null;
  return (
    <Sheet
      open
      onClose={onClose}
      dock
      full={full}
      detail="event"
      fullLayout={mode === 'edit' ? undefined : 'own'}
      step={onOpen ? { id: eventId, onOpen } : undefined}
      title={e?.title ?? t('events.event')}
      wide
      tinted={mode !== 'edit'}
      header={
        <DetailHead
          title={e?.title ?? t('events.event')}
          meta={
            e && (
              <>
                <span className="text-xs text-zinc-500" data-event-state={e.state}>{t(`events.state.${e.state}`)}</span>
                <AreaPath areaId={e.areaId} />
              </>
            )
          }
          contentKey={`event:${eventId}`}
          actions={
            e && ((canWrite && mode === null) || extra) ? (
              <>
                {extra}
                {canWrite && <ContentInlineMenu content={{kind:'event',projectId:pid,item:e}} />}
                {canWrite && mode === null && (
                  <Button variant="ghost" onClick={() => setMode('edit')} data-event-edit="">
                    {t('events.edit')}
                  </Button>
                )}
              </>
            ) : undefined
          }
        />
      }
      navigation={tabs.length > 1 && !full ? <DetailNav id={navId} items={tabs} current={current} onChange={setTab} label={t('events.tabs')} /> : undefined}>
      {q.isError ? (
        <Notice kind="error">{t('events.gone')}</Notice>
      ) : !e ? (
        <ViewSkeleton kind="cards" />
      ) : mode === 'edit' ? (
        <EventForm projectId={pid} snapshot={snapshot} areas={areas} event={e} zone={zone} onDone={() => setMode(null)} />
      ) : (
        <div className={full ? "h-full" : "space-y-4"} data-event-detail={e.id}>
          {full ? (
            <EventFull overview={overviewEl} plan={withAblauf ? planEl : null} people={withAblauf || withTeilnahme ? peopleEl : null} />
          ) : (
            <>
              {current === 'ablauf' && (
                <DetailPanel id={navId} tab="ablauf">
                  {planEl}
                  <Attendees event={e} snapshot={snapshot} canWrite={canWrite} onSaved={reload} onFail={fail} />
                </DetailPanel>
              )}
              {current === 'teilnahme' && <DetailPanel id={navId} tab="teilnahme">{participationEl}</DetailPanel>}
              {current === 'uebersicht' && <DetailPanel id={navId} tab="uebersicht">{overviewEl}</DetailPanel>}
            </>
          )}
        </div>
      )}
    </Sheet>
  );
}

/**
 * ADR 0359: Termin im Vollbild – keine Bereiche: links Stand, Zeit und Ort, Vorbereitung; in der Mitte der Ablauf
 * (Programmpunkte, Ablaufplan und Material); rechts Beteiligte und Teilnahme. Jede Spalte scrollt für sich; fehlt ein
 * Teil, werden die anderen breiter.
 */
function EventFull({ overview, plan, people }: { overview: ReactNode; plan: ReactNode; people: ReactNode }) {
  const cols = [true, !!plan, !!people].filter(Boolean).length;
  const grid = cols === 3 ? 'grid-cols-[24rem_minmax(0,1fr)_28rem]' : cols === 2 ? 'grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]' : 'grid-cols-1';
  const col = 'min-h-0 overflow-y-auto p-4 lg:p-6 space-y-4';
  return (
    <div className={`grid h-full min-h-0 ${grid}`} data-event-full="">
      <section className={`${col} ${cols === 1 ? 'mx-auto w-full max-w-4xl' : 'border-r border-zinc-200 dark:border-zinc-800'}`} aria-label={t('events.tab.overview')} data-event-full-overview="">
        {overview}
      </section>
      {plan && (
        <section className={`${col} ${people ? 'border-r border-zinc-200 dark:border-zinc-800' : ''}`} aria-label={t('events.tab.plan')} data-event-full-plan="">
          {plan}
        </section>
      )}
      {people && (
        <section className={`${col} bg-white dark:bg-zinc-950`} aria-label={t('events.tab.participation')} data-event-full-people="">
          {people}
        </section>
      )}
    </div>
  );
}

/** Eigene Antwort auf die Einladung – Hauptaktion der Übersicht für Beteiligte */
function MyResponse({ event: e, mine, onSaved, onFail }: { event: ProjectEventDto; mine: { response: AttendeeResponse }; onSaved: () => void; onFail: (err: unknown) => void }) {
  async function respond(response: Exclude<AttendeeResponse, 'open'>) {
    try {
      await api.post(`/api/events/${e.id}/response`, { opId: newOpId(), response });
      onSaved();
      toast(t(`events.didResp.${response}`), { kind: 'success' });
    } catch (err) {
      onFail(err);
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl bg-zinc-100 p-2 dark:bg-zinc-900" role="group" aria-label={t('events.myResponse')} data-my-response-group="">
      <span className="text-sm">{t('events.myResponse')}</span>
      {(['yes', 'maybe', 'no'] as const).map((r) => (
        <Button key={r} variant={mine.response === r ? 'primary' : 'secondary'} aria-pressed={mine.response === r} onClick={() => void respond(r)}>
          {t(`events.answer.${r}`)}
        </Button>
      ))}
    </div>
  );
}

/**
 * Programmpunkte (W3 Stufe 2, ADR 0076): Ablauf im Termin. Mit Uhrzeit wird nach Zeit einsortiert, ohne Uhrzeit ans
 * Ende. Gespeichert wird der ganze Ablauf mit der Fassung des Termins (Konflikt → neu laden).
 */
function Agenda({ event: e, canWrite, onSaved, onFail }: { event: ProjectEventDto; canWrite: boolean; onSaved: () => void; onFail: (err: unknown) => void }) {
  const [time, setTime] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  // U04: Eingabe erst auf Wunsch – leerer Ablauf zeigt kein ganzes Formular
  const [adding, setAdding] = useState(false);
  if (!canWrite && e.agenda.length === 0) return null;
  async function save(agenda: EventAgendaItem[]) {
    setBusy(true);
    try {
      await track(`event:${e.id}`, 'event.agenda', t('events.op.agenda'), api.patch(`/api/events/${e.id}`, { opId: newOpId(), expectedVersion: e.version, patch: { agenda } }), { projectId: e.projectId });
      onSaved();
      return true;
    } catch (err) {
      onFail(err);
      onSaved();
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function add(ev: FormEvent) {
    ev.preventDefault();
    const item: EventAgendaItem = { id: newUuid(), time: time || null, title: title.trim() };
    const at = item.time ? e.agenda.findIndex((x) => x.time !== null && x.time > item.time!) : -1;
    const next = at === -1 ? (item.time ? [...e.agenda.filter((x) => x.time !== null), item, ...e.agenda.filter((x) => x.time === null)] : [...e.agenda, item]) : [...e.agenda.slice(0, at), item, ...e.agenda.slice(at)];
    if (await save(next)) {
      setTitle('');
      setTime('');
      setAdding(false);
    }
  }
  return (
    <section className="space-y-2" data-event-agenda="">
      <h3 className="flex items-center gap-2 text-sm font-medium">
        <ListOrdered className="size-4 text-zinc-500" aria-hidden /> {t('events.agenda')}
      </h3>
      {e.agenda.length > 0 ? (
        <ol className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 text-sm dark:divide-zinc-800 dark:border-zinc-800">
          {e.agenda.map((x) => (
            <li key={x.id} className="flex min-w-0 items-center gap-3 px-3 py-2" data-agenda-item="">
              <span className="w-12 shrink-0 tabular-nums text-zinc-500">{x.time ?? '–'}</span>
              <span className="min-w-0 flex-1 break-words">{x.title}</span>
              {canWrite && (
                <button type="button" disabled={busy} onClick={() => void save(e.agenda.filter((y) => y.id !== x.id))} aria-label={t('events.agendaRemove', { title: x.title })} className="grid size-11 place-items-center rounded-lg text-zinc-500 hover:bg-zinc-100 sm:size-8 dark:hover:bg-zinc-800">
                  <X className="size-4" aria-hidden />
                </button>
              )}
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-xs text-zinc-500">{t('events.agendaEmpty')}</p>
      )}
      {canWrite && e.agenda.length < EVENT_AGENDA_MAX && !adding && (
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setAdding(true)} data-agenda-open="">
            <Plus className="size-4" aria-hidden /> {t('events.agendaAddOpen')}
          </Button>
          {/* ADR 0329: Agenda mit KI */}
          <Suspense fallback={null}><AiAgenda event={e} onApply={(items) => save([...e.agenda, ...items])} /></Suspense>
        </div>
      )}
      {canWrite && e.agenda.length < EVENT_AGENDA_MAX && adding && (
        <form onSubmit={(ev) => void add(ev)} className="flex flex-wrap items-end gap-2" data-agenda-form="">
          <label className="space-y-1 text-xs">
            <span className="block font-medium">{t('events.agendaTime')}</span>
            <Input type="time" value={time} onChange={(ev) => setTime(ev.target.value)} className="w-28" />
          </label>
          <label className="min-w-40 flex-1 space-y-1 text-xs">
            <span className="block font-medium">{t('events.agendaTitle')}</span>
            <Input autoFocus value={title} maxLength={200} onChange={(ev) => setTitle(ev.target.value)} />
          </label>
          <Button type="submit" variant="secondary" disabled={!title.trim()} busy={busy}>
            <Plus className="size-4" aria-hidden /> {t('events.agendaAdd')}
          </Button>
          <Button type="button" variant="ghost" onClick={() => setAdding(false)}>
            {t('common.cancel')}
          </Button>
        </form>
      )}
    </section>
  );
}

/**
 * Teilnahme (ADR 0080): Plätze und Belegung sehen alle, die den Termin sehen (nur Zahlen). Anmeldungen mit Namen nur
 * mit gesondertem Recht. Bestätigen prüft den Platz auf dem Server; ein freier Platz rückt nur ausdrücklich nach.
 */
function Participation({ event: e, project, canWrite, withPeople, onSaved, onFail }: { event: ProjectEventDto; project: ProjectSnapshotDto['project']; canWrite: boolean; withPeople: boolean; onSaved: () => void; onFail: (err: unknown) => void }) {
  const pid = project.id;
  const access = usePeopleAccess(pid, withPeople);
  const allowed = withPeople && !!access.data?.allowed;
  const regs = useQuery({ queryKey: ['p', pid, 'people', 'event', e.id], queryFn: () => api.get<EventRegistrationsDto>(`/api/events/${e.id}/registrations`), enabled: allowed });
  const contacts = useQuery({ queryKey: ['p', pid, 'people', 'list', ''], queryFn: () => api.get<{ items: ContactDto[] }>(`/api/projects/${pid}/people`), enabled: allowed });
  const [cap, setCap] = useState<string | null>(null);
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  // ADR 0343: Gästeliste und Sitzplan
  const [guests, setGuests] = useState(false);
  const navigate = useNavigate();
  const reload = () => {
    onSaved();
    void queryClient.invalidateQueries({ queryKey: ['p', pid, 'people'] });
  };
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      reload();
    } catch (err) {
      onFail(err);
      reload();
    } finally {
      setBusy(false);
    }
  };
  const s = e.seats;
  const free = e.capacity === null || s.confirmed < e.capacity;
  const registered = new Set((regs.data?.items ?? []).map((r) => r.contactId));
  const candidates = (contacts.data?.items ?? []).filter((c) => !registered.has(c.id));
  const setState = (r: RegistrationDto, patch: object) => run(() => api.patch(`/api/projects/${pid}/registrations/${r.id}`, { opId: newOpId(), expectedVersion: r.version, patch }));
  return (
    <section className="space-y-2" data-event-participation="">
      <h3 className="text-sm font-medium">{t('reg.title')}</h3>
      {/* ADR 0361: Gästeliste und Sitzplan oben und gut sichtbar */}
      {allowed && (
        <div className="flex flex-wrap gap-2" data-guests-entry="">
          <Button variant="primary" onClick={() => setGuests(true)} data-guests-open="">
            <Users className="size-4" aria-hidden /> {t('gl.open')}
          </Button>
          <EventSeatingPlan event={e} project={project} canWrite={canWrite} />
        </div>
      )}
      {!withPeople && (
        <div className="space-y-2 rounded-lg bg-zinc-50 p-3 text-sm dark:bg-zinc-900" data-guests-needs-people="">
          <p>{t('reg.needsPeople')}</p>
          {project.role === 'lead' ? (
            <Button busy={busy} onClick={() => void run(async () => { const p = await api.get<{ version: number; tools: string[] }>(`/api/projects/${pid}`); await api.patch(`/api/projects/${pid}`, { opId: newOpId(), expectedVersion: p.version, patch: { tools: [...p.tools, 'people'] } }); void queryClient.invalidateQueries({ queryKey: ['p', pid] }); })} data-guests-enable-people="">
              <UserPlus className="size-4" aria-hidden /> {t('reg.enablePeople')}
            </Button>
          ) : (
            <p className="text-xs text-zinc-500">{t('reg.askLead')}</p>
          )}
        </div>
      )}
      <p className="text-sm" data-event-seats="">
        {e.capacity !== null ? t('reg.seatsOf', { n: s.confirmed, of: e.capacity }) : t('reg.seats', { n: s.confirmed })}
        {s.requested > 0 && ` · ${t('reg.requestedN', { n: s.requested })}`}
        {s.waitlist > 0 && ` · ${t('reg.waitlistN', { n: s.waitlist })}`}
      </p>
      {canWrite && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(ev) => {
            ev.preventDefault();
            void run(() => track(`event:${e.id}`, 'event.capacity', t('events.op.capacity'), api.patch(`/api/events/${e.id}`, { opId: newOpId(), expectedVersion: e.version, patch: { capacity: cap ? Number(cap) : null } }), { projectId: e.projectId })).then(() => setCap(null));
          }}
        >
          <label className="space-y-1 text-xs">
            <span className="block font-medium">{t('reg.capacity')}</span>
            <Input type="number" min={1} max={10000} inputMode="numeric" value={cap ?? (e.capacity?.toString() ?? '')} placeholder={t('reg.unlimited')} onChange={(ev) => setCap(ev.target.value)} className="w-32" />
          </label>
          {cap !== null && (
            <Button type="submit" variant="secondary" busy={busy}>
              {t('common.save')}
            </Button>
          )}
        </form>
      )}
      {withPeople && !allowed && access.data && <p className="text-xs text-zinc-500">{t('reg.locked')}</p>}
      {allowed && (
        <>
          <a href={`/api/events/${e.id}/registrations.csv`} download className="inline-flex min-h-11 items-center text-sm text-zinc-600 underline-offset-2 hover:underline sm:min-h-8 dark:text-zinc-400" data-reg-export="">
            {t('reg.export')}
          </a>
          {guests && (
            <Suspense fallback={null}>
              <GuestsSheet event={e} pid={pid} canWrite={canWrite} onClose={() => setGuests(false)} />
            </Suspense>
          )}
          {s.waitlist > 0 && free && (
            <Button variant="primary" busy={busy} onClick={() => void run(() => api.post(`/api/events/${e.id}/promote`, { opId: newOpId() }))} data-reg-promote="">
              {t('reg.promote')}
            </Button>
          )}
          <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 text-sm dark:divide-zinc-800 dark:border-zinc-800">
            {(regs.data?.items ?? [])
              .filter((r) => r.state !== 'cancelled')
              .map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-2 px-3 py-2" data-registration={r.state}>
                  <span className="min-w-0 flex-1 break-words">
                    {r.contactName}
                    <span className="block text-xs text-zinc-500">
                      {t(`reg.state.${r.state}`)}
                      {r.waitlistPosition ? ` · ${t('reg.position', { n: r.waitlistPosition })}` : ''}
                      {r.intakeItemId ? ` · ${t('reg.fromIntake')}` : ''}
                    </span>
                  </span>
                  {r.state !== 'confirmed' && (
                    <Button variant="secondary" disabled={busy || !free} onClick={() => void setState(r, { state: 'confirmed' })}>
                      {t('reg.confirm')}
                    </Button>
                  )}
                  {r.state === 'requested' && !free && (
                    <Button variant="secondary" disabled={busy} onClick={() => void setState(r, { state: 'waitlist' })}>
                      {t('reg.toWaitlist')}
                    </Button>
                  )}
                  {r.state === 'confirmed' && (
                    <label className="flex min-h-11 items-center gap-2 text-xs">
                      <input type="checkbox" className="size-5" checked={r.attended === true} onChange={(ev) => void setState(r, { attended: ev.target.checked ? true : null })} />
                      {t('reg.attended')}
                    </label>
                  )}
                  <Button variant="ghost" disabled={busy} onClick={() => void setState(r, { state: 'cancelled' })} aria-label={t('reg.cancelFor', { name: r.contactName })}>
                    {t('reg.cancel')}
                  </Button>
                </li>
              ))}
          </ul>
          {(e.state === 'scheduled' || e.state === 'draft') && !adding && (
            candidates.length > 0 ? (
              <Button onClick={() => setAdding(true)} data-reg-open="">
                <UserPlus className="size-4" aria-hidden /> {t('reg.addOpen')}
              </Button>
            ) : (
              contacts.data && (
                // U04: leerer Kontaktbestand bietet direkt „Kontakt anlegen“ statt eines gesperrten Knopfs
                <div className="flex flex-wrap items-center gap-2 text-sm" data-reg-empty="">
                  <span className="text-zinc-500">{t(contacts.data.items.length ? 'reg.allRegistered' : 'reg.noContacts')}</span>
                  <Button
                    onClick={() => {
                      rememberReturn(pid, 'event');
                      void navigate({ to: '/p/$projectId/personen', params: { projectId: pid }, search: { neu: '1' } });
                    }}
                    data-reg-new-contact=""
                  >
                    <Plus className="size-4" aria-hidden /> {t('reg.newContact')}
                  </Button>
                </div>
              )
            )
          )}
          {(e.state === 'scheduled' || e.state === 'draft') && adding && (
            <form
              className="flex flex-wrap items-end gap-2"
              data-reg-add=""
              onSubmit={(ev) => {
                ev.preventDefault();
                if (pick) void run(() => api.post(`/api/events/${e.id}/registrations`, { opId: newOpId(), id: newUuid(), contactId: pick, state: free ? 'confirmed' : 'requested' })).then(() => (setPick(''), setAdding(false)));
              }}
            >
              <label className="min-w-40 flex-1 space-y-1 text-xs">
                <span className="block font-medium">{t('reg.add')}</span>
                <Select value={pick} onChange={(ev) => setPick(ev.target.value)}>
                  <option value="">{t('reg.pick')}</option>
                  {candidates.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                </Select>
              </label>
              <Button type="submit" variant="secondary" disabled={!pick} busy={busy}>
                {t(free ? 'reg.addConfirmed' : 'reg.addRequested')}
              </Button>
              <Button type="button" variant="ghost" onClick={() => setAdding(false)}>
                {t('common.cancel')}
              </Button>
            </form>
          )}
        </>
      )}
    </section>
  );
}

const RESPONSE_TONE: Record<AttendeeResponse, string> = {
  open: 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300',
  yes: 'bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-200',
  maybe: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200',
  no: 'bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200',
};

/** Beginn erreicht (ganztägig: ab dem ersten Tag in der Zone des Termins) */
function started(e: ProjectEventDto) {
  if (e.startAt) return new Date(e.startAt).getTime() <= Date.now();
  return !!e.startDay && e.startDay <= todayIn(e.timeZone);
}

/**
 * ADR 0101: Beteiligte – Projektmitglieder mit Funktion und Antwort. Eigene Antwort per Knopf; wer bearbeitet, lädt ein
 * oder entfernt. Teilnahme ändert keine Rechte; externe Teilnehmende stehen unter „Teilnahme“.
 */
function Attendees({ event: e, snapshot, canWrite, onSaved, onFail }: { event: ProjectEventDto; snapshot: ProjectSnapshotDto; canWrite: boolean; onSaved: () => void; onFail: (err: unknown) => void }) {
  const [adding, setAdding] = useState(false);
  const [who, setWho] = useState('');
  const [role, setRole] = useState('');
  const names = new Map(snapshot.members.map((m) => [m.userId, m.name]));
  const candidates = snapshot.members.filter((m) => m.role !== 'guest' && !e.attendees.some((a) => a.userId === m.userId));
  const open = e.state === 'scheduled';
  if (!e.attendees.length && !(canWrite && e.state !== 'cancelled' && e.state !== 'completed')) return null;
  async function put(body: object) {
    try {
      await track(`event:${e.id}`, 'event.attendees', t('events.op.attendees'), api.put(`/api/events/${e.id}/attendees`, { opId: newOpId(), ...body }), { projectId: e.projectId });
      onSaved();
    } catch (err) {
      onFail(err);
    }
  }
  return (
    <section className="space-y-2" aria-label={t('events.attendees')} data-event-attendees="">
      <h3 className="text-sm font-semibold">{t('events.attendees')}</h3>
      {e.attendees.length > 0 && (
        <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
          {e.attendees.map((a) => (
            <li key={a.userId} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm" data-attendee={a.userId}>
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{nameOr(names, a.userId)}</span>
                {a.role && <span className="block text-xs text-zinc-500">{a.role}</span>}
              </span>
              <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${RESPONSE_TONE[a.response]}`} data-attendee-response={a.response}>
                {t(`events.resp.${a.response}`)}
              </span>
              {canWrite && open && (
                <Button variant="ghost" className="px-2" onClick={() => void put({ remove: [a.userId] })} aria-label={t('events.removeAttendee', { name: nameOr(names, a.userId) })}>
                  <X className="size-4" aria-hidden />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canWrite && open && candidates.length > 0 && (
        adding ? (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(ev) => {
              ev.preventDefault();
              if (!who) return;
              void put({ set: [{ userId: who, role: role.trim() || null }] }).then(() => (setWho(''), setRole(''), setAdding(false)));
            }}
            data-attendee-add=""
          >
            <Field label={t('events.attendeeWho')}>
              <Select value={who} onChange={(ev) => setWho(ev.target.value)}>
                <option value="">{t('events.attendeePick')}</option>
                {candidates.map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {m.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t('events.attendeeRole')}>
              <Input value={role} maxLength={60} onChange={(ev) => setRole(ev.target.value)} placeholder={t('events.attendeeRoleHint')} />
            </Field>
            <Button type="submit" variant="primary" disabled={!who}>
              {t('events.attendeeInvite')}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setAdding(false)}>
              {t('common.cancel')}
            </Button>
          </form>
        ) : (
          <Button onClick={() => setAdding(true)} data-attendee-open="">
            <Plus className="size-4" aria-hidden /> {t('events.attendeeAdd')}
          </Button>
        )
      )}
      <p className="text-xs text-zinc-500">{t('events.attendeesHint')}</p>
    </section>
  );
}

/* ---------- ADR 0240: Serienregel als Text ---------- */

const weekdayName = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString(locale, { weekday: 'long', timeZone: 'UTC' });

/** „am 9. jeden Monats“, „jeden 2. Mittwoch“, „jeden letzten Mittwoch“ */
export function monthlyText(by: SeriesMonthly, day: string): string {
  if (by === 'nth') return t('events.monthBy.nth', { n: weekdayPosition(day).n, weekday: weekdayName(day) });
  if (by === 'last') return t('events.monthBy.last', { weekday: weekdayName(day) });
  return t('events.monthBy.day', { d: Number(day.slice(8)) });
}

/** Regel einer Serie für die Anzeige am Termin (Wochentag vom Termin selbst – bei n-tem/letztem überall gleich) */
export function seriesRuleText(r: { unit: 'day' | 'week' | 'month'; interval: number; by?: SeriesMonthly | null }, day: string): string {
  if (r.unit === 'day') return r.interval > 1 ? t('events.rule.days', { n: r.interval }) : t('events.repeat.day');
  if (r.unit === 'week') return r.interval > 1 ? t('events.rule.weeks', { n: r.interval }) : t('events.repeat.week');
  const base = r.interval > 1 ? t('events.rule.months', { n: r.interval }) : t('events.repeat.month');
  return r.by === 'nth' || r.by === 'last' ? `${base}, ${monthlyText(r.by, day)}` : base;
}

/* ---------- ADR 0242: Bezüge in der Terminübersicht ---------- */

const TASKS_SHOWN = 3;

/**
 * Wie bei Aufgabenkarten: auf einen Blick, was am Termin hängt. Aufgaben (Terminfeld, Vorbereitung, gebundene Frist,
 * verknüpft) mit Titel und Personenfeldern, übrige Arten als Zähler. Daten aus denselben Bezügen wie im Termin
 * (gemeinsamer Cache); leer = nichts (Regel R2).
 */
function EventLinks({ projectId, eventId }: { projectId: string; eventId: string }) {
  const q = useLinks(projectId, 'event', eventId);
  const items = q.data?.items ?? [];
  if (!items.length) return null;
  const tasks = items.filter((x) => x.kind === 'task').sort((a, b) => Number(a.done) - Number(b.done));
  const counts = new Map<LinkedItemDto['kind'], number>();
  for (const x of items) if (x.kind !== 'task') counts.set(x.kind, (counts.get(x.kind) ?? 0) + 1);
  return (
    <span className="mt-1 block space-y-0.5" data-event-links="">
      {tasks.slice(0, TASKS_SHOWN).map((x) => (
        <span key={x.id} className="flex min-w-0 items-baseline gap-2 text-sm" data-event-link-task={x.id} title={x.fieldName ? t('link.rel.fieldOf', { field: x.fieldName }) : undefined}>
          <CheckSquare className="size-3.5 shrink-0 translate-y-0.5 text-zinc-500" aria-hidden />
          <span className="min-w-0 truncate">
            <span className={x.done ? 'text-zinc-500 line-through' : 'text-zinc-800 dark:text-zinc-200'}>{x.title}</span>
            {x.fieldValues?.map((v) => (
              <span key={v.name} className="text-zinc-500">
                {' · '}
                {v.name}: <span className="text-zinc-700 dark:text-zinc-300">{v.value}</span>
              </span>
            ))}
          </span>
        </span>
      ))}
      {(tasks.length > TASKS_SHOWN || counts.size > 0) && (
        <span className="flex flex-wrap items-center gap-x-3 text-xs text-zinc-500" data-event-link-counts="">
          {tasks.length > TASKS_SHOWN && <span>{t('events.moreTasks', { n: tasks.length - TASKS_SHOWN })}</span>}
          {[...counts].map(([kind, n]) => {
            const Icon = ICON[kind];
            return (
              <span key={kind} className="inline-flex items-center gap-1" title={t(`link.kind.${kind}` as MessageKey)} aria-label={`${t(`link.kind.${kind}` as MessageKey)}: ${n}`}>
                <Icon className="size-3.5" aria-hidden />
                {n}
              </span>
            );
          })}
        </span>
      )}
    </span>
  );
}

/** ADR 0361: Sitzplan zum Termin – vorhandenen Plan öffnen oder einen neuen, mit dem Termin verbundenen zeichnen */
function EventSeatingPlan({ event: e, project, canWrite }: { event: ProjectEventDto; project: ProjectSnapshotDto['project']; canWrite: boolean }) {
  const pid = project.id;
  const on = project.tools.includes('plans');
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const q = useQuery({ queryKey: ['p', pid, 'plans'], queryFn: () => api.get<{ items: { id: string; title: string; eventId: string | null }[]; canDraw: boolean }>(`/api/projects/${pid}/plans`), enabled: on, retry: false });
  if (!on || !q.data) return null;
  const mine = q.data.items.filter((p) => p.eventId === e.id);
  const open = (id: string) => void navigate({ to: '/p/$projectId/plaene', params: { projectId: pid }, search: { plan: id } });
  if (mine.length)
    return (
      <>
        {mine.map((p) => (
          <Button key={p.id} variant="secondary" onClick={() => open(p.id)} data-guests-plan={p.id}>
            <Armchair className="size-4" aria-hidden /> {t('reg.planLinked', { title: p.title })}
          </Button>
        ))}
      </>
    );
  if (!canWrite || !q.data.canDraw) return null;
  async function create() {
    setBusy(true);
    try {
      const d = await api.post<{ id: string }>(`/api/projects/${pid}/plans`, { opId: newOpId(), id: newUuid(), title: t('reg.planTitle', { title: e.title }).slice(0, 200), eventId: e.id });
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'plans'] });
      open(d.id);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Button variant="secondary" busy={busy} onClick={() => void create()} data-guests-plan-new="">
      <Armchair className="size-4" aria-hidden /> {t('reg.planNew')}
    </Button>
  );
}
