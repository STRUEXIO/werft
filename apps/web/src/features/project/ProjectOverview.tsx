import { lazy, Suspense, useContext, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowUpCircle, BadgeCheck, MapPin, CheckSquare, FileText, Gavel, Hourglass, Inbox, Layers, MessageSquare, MessagesSquare, NotebookText, Pin, Plus, UserPlus, UserX } from 'lucide-react';
import { daysBetween, dueState } from '@werft/domain';
import type { AreaDto, OverviewAttentionDto, PinnedItemDto, ProjectMemberDto, ProjectSnapshotDto, TaskDto, ViewFilters } from '@werft/contracts';
import { Popover } from '../../ui/Popover.js';
const PickerPanel = lazy(() => import('./PickerPanels.js'));
// ADR 0334: Widget-Raster nur, wenn die Leitung eines eingerichtet hat
const OverviewWidgets = lazy(() => import('./OverviewWidgets.js').then((m) => ({ default: m.OverviewWidgets })));
import { areaMatcher, newAreaId, areaBase, setAreaFilter, type AreaFilter } from '../areas/areaActions.js';
import { FirstTask } from './FirstTask.js';
import { WidgetTone } from '../lobby/widgets/fields.js';
import { formatDue, t, today, type MessageKey } from '../../i18n/index.js';
import '../../i18n/deLazy.js';
import { useNextSteps, useOverview, useSignals } from '../../platform/queries.js';
import { LoadError, StaleNotice, ViewSkeleton } from '../../ui/Skeleton.js';
import { Button, Input } from '../../ui/ui.js';
import { Menu, MenuItem } from '../../ui/Menu.js';
import { useRights } from '../../platform/rights.js';
import { uploadFiles } from '../files/fileActions.js';
import { AddTaskInput } from './TaskList.js';
import { ActivityList } from './Collab.js';
import { MilestoneMark } from './Pickers.js';
import { setPurpose, setSite, setTaskPinned } from './projectActions.js';
import { PlaceLinks } from '../places/PlaceLinks.js';
import { SiteEditor } from '../places/SiteEditor.js';
import { setItemPinned, usePinned } from './pins.js';
import { requestView } from './viewRequest.js';
import { BUILTIN } from './savedViews.js';
import { NextSteps } from './NextSteps.js';
import { OverviewLayout, OverviewCustomize } from './OverviewLayout.js';
import { OverviewStatistics, OverviewJournal } from './OverviewStatistics.js';
import { SignalCards } from './SignalCards.js';
import { Num, Ring, Segments } from '../../ui/charts.js';
import { BudgetGlance } from '../budget/BudgetGlance.js';
import { ProjectHero } from './ProjectHero.js';
import { ProjectStatus, StatusWidget } from './ProjectStatus.js';
import { useLively } from '../../platform/display.js';
import { useAiStatus } from '../ai/useAi.js';

/**
 * Projektübersicht (Projektmitte, ADR 0030) – getrennt geladen (Startpaket, Nachprüfung R4): die Aufgabenliste
 * braucht sie nicht.
 */


/** Projektübersicht: Status, Fortschritt, nächste Termine, Angeheftetes, letzte Aktivität */
export function OverviewView({
  snapshot,
  meId,
  onOpenTask,
  onShowActivity,
  areas = [],
  areaFilter = 'alle',
}: {
  snapshot: ProjectSnapshotDto;
  meId: string;
  onOpenTask: (id: string) => void;
  onShowActivity: () => void;
  /** Audit 0.36 F01: die Übersicht folgt der Bereichsleiste */
  areas?: AreaDto[];
  areaFilter?: AreaFilter;
}) {
  const { project, members } = snapshot;
  const scoped = areaFilter !== 'alle';
  const lively = useLively();
  const q = useOverview(project.id, today(), true, areaFilter);
  const o = q.data;
  const total = o ? o.open + o.done : 0;
  const pct = total ? Math.round(((o?.done ?? 0) / total) * 100) : 0;
  // Audit F07: Angeheftetes aller Werkzeuge; gerade Gelöstes sofort ausblenden
  const pinned = usePinned(project.id, project.role !== 'guest');
  const items = (o?.items ?? []).filter((x) => pinned(x.kind, x.id) || project.role === 'guest');
  const nothingPinned = !!o && !o.pinned.length && !items.length;
  const [newTask, setNewTask] = useState(false);
  const steps = useNextSteps(project.id, areaFilter);
  // 0.157 (ADR 0163): die primäre Gruppe (nächste Schritte, Angeheftetes, Stand, Signale) lädt parallel und erscheint
  // gemeinsam – nichts wird nachträglich davor eingeschoben. Fehler einer Gruppe blenden nur diese aus.
  const signals = useSignals(project.id, today(), areaFilter);
  const aiOn = useAiStatus(project.id, !!project.overviewWidgets && project.role !== 'guest');
  // Wiederholungen nach einem Fehler halten die Gruppe nicht auf: dann zählt der Teil als fehlgeschlagen
  const settled = (x: { isPending: boolean; failureCount: number }) => !x.isPending || x.failureCount > 0;
  const failed = (x: { data?: unknown; isError: boolean; failureCount: number }) => !x.data && (x.isError || x.failureCount > 0);
  const groupReady = settled(q) && settled(steps) && settled(signals);
  const stepIds = new Set((steps.data?.items ?? []).map((x) => x.target.id));
  const pinnedCard = (
    <Card title={t('overview.pinned')}>
      <TaskLines tasks={o?.pinned ?? []} onOpenTask={onOpenTask} unpin={project.role !== 'guest'} />
      <ItemLines projectId={project.id} items={items} unpin={project.role !== 'guest'} />
    </Card>
  );
  // ADR 0334: die Bereiche der Übersicht als Bausteine – gleich im bisherigen Aufbau und als Widgets
  const widgets = project.overviewWidgets ?? null;
  const stepsNode = <NextSteps projectId={project.id} members={members} area={areaFilter} onOpenTask={onOpenTask} />;
  const pinnedNode = nothingPinned ? (
    <p className="text-sm text-zinc-500" data-overview-pinned-hint="">
      {project.tools.length > 1 ? t('overview.noPinnedAll') : t('overview.noPinned')}
    </p>
  ) : (
    pinnedCard
  );
  const statusNode = <ProjectStatus snapshot={snapshot} meId={meId} projectWide={scoped} />;
  /** Kennzahlen; im bisherigen Aufbau mit dem Projektstand darin, als Widget ohne (der hat sein eigenes) */
  const stateNode = (asWidget: boolean) => (
    <section aria-label={t('overview.state')} data-project-state="" className="work-surface space-y-4">
      <h2 className="text-sm font-semibold text-zinc-600 dark:text-zinc-400">{t('overview.state')}</h2>
      {!asWidget && statusNode}
      <div className="grid grid-cols-1 items-start gap-x-6 gap-y-4 empty:hidden sm:grid-cols-2 xl:grid-cols-3">
        {(!lively || asWidget) && <section aria-label={scoped ? t('overview.progressArea') : t('overview.progressTasks')}>
          <h3 className="mb-2 text-xs font-semibold text-zinc-500">{scoped ? t('overview.progressArea') : t('overview.progressTasks')}</h3>
          {!o ? (
            <p className="text-sm text-zinc-500">{t('common.loading')}</p>
          ) : (
            <div className="flex items-center gap-4" data-overview-progress={pct}>
              <Ring value={o.done} max={total} size={84} stroke={9} label={t('glance.progressAlt', { pct, done: o.done, n: total })}>
                <span className="text-xl font-semibold leading-none">
                  <Num value={pct} />
                  <span className="text-xs font-normal text-zinc-500">%</span>
                </span>
              </Ring>
              <div className="min-w-0 flex-1">
                <span className="flex items-baseline gap-1">
                  <Num value={o.done} className="text-2xl font-semibold" />
                  <span className="text-sm text-zinc-500">/ {total}</span>
                </span>
                <span className="mb-2 block text-xs text-zinc-500">{t('glance.tasksDone')}</span>
                <Segments done={o.done} total={total} slots={16} />
              </div>
            </div>
          )}
        </section>}
        <BudgetGlance projectId={project.id} tools={project.tools} areas={areas} area={areaFilter} />
      </div>
      {o && hasAttention(o.attention) && <AttentionCard inSteps={stepIds} projectId={project.id} register={project.tools.includes('approvals')} a={o.attention} onOpenTask={onOpenTask} names={new Map(members.map((m) => [m.userId, m.name]))} members={members} />}
      {failed(q) && <LoadError onRetry={() => void q.refetch()} />}
    </section>
  );
  const signalsNode = failed(signals) ? <LoadError onRetry={() => void signals.refetch()} /> : <SignalCards project={project} area={areaFilter} onOpenTask={onOpenTask} />;
  const statisticsNode = <OverviewStatistics snapshot={snapshot} area={areaFilter} areas={areas} />;
  const journalNode = <OverviewJournal snapshot={snapshot} areas={areas} area={areaFilter} />;
  const upcomingNode = (
    <>
      {o && !o.overdue && !o.upcoming.length && !o.milestones.length ? (
        <p className="text-sm text-zinc-500" data-overview-upcoming-empty="">
          {t('overview.noUpcoming')}{' '}
          <Link to="/p/$projectId" params={{ projectId: project.id }} search={{ ansicht: 'kalender' }} className="font-medium text-[var(--color-accent-text)] hover:underline">
            {t('overview.allDue')}
          </Link>
        </p>
      ) : (
      <div className={`grid grid-cols-1 items-start gap-4 ${o && o.milestones.length > 0 ? 'sm:grid-cols-2' : ''}`}>
        <Card title={t('overview.upcoming')}>
          {o && o.overdue > 0 && (
            <>
              <h3 className="mb-1 text-xs font-semibold text-red-700 dark:text-red-400">{t('overview.overdueTitle', { n: o.overdue })}</h3>
              <TaskLines tasks={o.overdueTasks} onOpenTask={onOpenTask} showDue above={stepIds} />
              <h3 className="mt-3 mb-1 text-xs font-semibold text-zinc-600 dark:text-zinc-400">{t('overview.soon')}</h3>
            </>
          )}
          {o && !o.upcoming.length && <p className="text-sm text-zinc-500">{t('overview.noUpcoming')}</p>}
          <TaskLines tasks={o?.upcoming ?? []} onOpenTask={onOpenTask} showDue above={stepIds} />
          {o && (o.overdue > 0 || o.upcoming.length > 0) && (
            <Link to="/p/$projectId" params={{ projectId: project.id }} search={{ ansicht: 'kalender' }} className="mt-2 inline-flex min-h-10 items-center rounded-lg px-2 text-sm font-medium text-[var(--color-accent-text)] hover:bg-zinc-100 dark:hover:bg-zinc-800">
              {t('overview.allDue')}
            </Link>
          )}
        </Card>
        {o && o.milestones.length > 0 && <MilestoneCard milestones={o.milestones} onOpenTask={onOpenTask} />}
      </div>
      )}
    </>
  );
  const activityNode = (
    <Card title={t('overview.activity')}>
        <ActivityList projectId={project.id} members={members} onOpenTask={onOpenTask} limit={5} area={areaFilter} />
        <Button variant="ghost" className="mt-2" onClick={onShowActivity}>
          {t('overview.allActivity')}
        </Button>
      </Card>
  );
  // Nachprüfung R2: Projektmitte zuerst – Zweck, Angeheftetes, dann knapp die nächsten Schritte; lange Listen nur über
  // „Alle Termine“. Karten wachsen nicht auf die Höhe der Nachbarkarte (items-start).
  // Audit 0.36 F01: Neues landet im gewählten Bereich – in seiner ersten Liste oder (noch keine) in einer neuen
  const match = areaMatcher(areas, areaFilter);
  const targetList = scoped ? snapshot.lists.find((l) => match(l.areaId)) : (snapshot.lists.find((l) => !l.areaId) ?? snapshot.lists[0]);
  const areaName = areaFilter === 'allgemein' ? t('areas.general') : (areas.find((a) => a.id === areaBase(areaFilter))?.name ?? '');
  return (
    <div className="space-y-4">
      {/* ADR 0248: project head with cover picture, period and progress (lively style) */}
      <ProjectHero project={project} done={o?.done ?? 0} total={total} />
      {scoped && (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-xl bg-zinc-100 px-3 py-2 text-sm dark:bg-zinc-800">
          <Layers className="size-4 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">{t('overview.scopedTo', { name: areaName })}</span>
          <Button variant="ghost" onClick={() => setAreaFilter(project.id, 'alle')}>
            {t('overview.showWhole')}
          </Button>
        </div>
      )}
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 basis-56">
          <PurposeLine snapshot={snapshot} projectWide={scoped} />
          <SiteLine snapshot={snapshot} />
        </div>
        <OverviewCustomize project={project} />
        <CreateMenu snapshot={snapshot} onTask={() => setNewTask(true)} areaScoped={scoped} />
      </div>
      {newTask && (
        <section aria-label={t('create.task')} className="rounded-2xl border border-zinc-200 p-3 dark:border-zinc-800">
          {targetList ? (
            <AddTaskInput projectId={project.id} listId={targetList.id} autoFocus placeholder={scoped ? t('create.taskInArea', { name: areaName }) : t('create.taskPlaceholder')} draftKey={`overview.${project.id}.${areaFilter}`} />
          ) : (
            <FirstTask projectId={project.id} areaId={newAreaId(areaFilter)} areas={areas} allLists={snapshot.lists} canCreate />
          )}
          <Button variant="ghost" onClick={() => setNewTask(false)}>
            {t('common.done')}
          </Button>
        </section>
      )}
      {/* Abnahme 0.58 F03 / ADR 0334: dieselben Bereiche – entweder im bisherigen Aufbau oder als Widgets der Leitung */}
      {widgets ? (
        !groupReady ? (
          <ViewSkeleton kind="overview" />
        ) : (
          <>
            {(q.isRefetchError || steps.isRefetchError || signals.isRefetchError) && <StaleNotice onRetry={() => void Promise.all([q.refetch(), steps.refetch(), signals.refetch()])} />}
            <Suspense fallback={<ViewSkeleton kind="overview" />}>
              <OverviewWidgets project={project} widgets={widgets} ai={!!aiOn.data?.enabled} blocks={{ steps: stepsNode, pinned: pinnedNode, status: statusNode, state: stateNode(true), signals: signalsNode, statistics: statisticsNode, journal: journalNode, upcoming: upcomingNode, activity: activityNode }} members={snapshot.members} meId={meId} status={(w, title) => <StatusWidget snapshot={snapshot} meId={meId} projectWide={scoped} title={title} image={w.image} />} />
            </Suspense>
          </>
        )
      ) : (
      <OverviewLayout project={project}>
      {!groupReady ? (
        <ViewSkeleton kind="overview" />
      ) : (
      <>
      {/* T10: Aktualisierung fehlgeschlagen – vorhandene Daten bleiben, mit Hinweis und Wiederholung */}
      {(q.isRefetchError || steps.isRefetchError || signals.isRefetchError) && <StaleNotice onRetry={() => void Promise.all([q.refetch(), steps.refetch(), signals.refetch()])} />}
      {failed(steps) && <LoadError onRetry={() => void steps.refetch()} />}
      <div data-overview-block="steps">{stepsNode}</div>
      <div data-overview-block="pinned">{pinnedNode}</div>
      <div data-overview-block="state">{stateNode(false)}</div>
      <div data-overview-block="signals">{signalsNode}</div>
      <div data-overview-block="statistics">{statisticsNode}</div>
      <div data-overview-block="journal">{journalNode}</div>
      <div data-overview-block="upcoming">{upcomingNode}</div>
      </>
      )}
      <div data-overview-block="activity">{activityNode}</div>
      </OverviewLayout>
      )}
    </div>
  );
}

/**
 * Audit F07: „Erstellen“ auf der Startseite – Aufgabe, Notiz, Datei oder Thema, je nach zugeschalteten Werkzeugen und
 * Rechten; die Startseite des Projekts (bevorzugte Arbeitsart) steht vorn.
 */
function CreateMenu({ snapshot, onTask, areaScoped }: { snapshot: ProjectSnapshotDto; onTask: () => void; areaScoped?: boolean }) {
  const { project } = snapshot;
  const rights = useRights();
  const navigate = useNavigate();
  const file = useRef<HTMLInputElement>(null);
  const pid = project.id;
  type Entry = { key: 'tasks' | 'docs' | 'files' | 'talk' | 'journal'; label: string; icon: ReactNode; run: () => void };
  const all: Entry[] = [];
  if (rights.edit && snapshot.lists.length) all.push({ key: 'tasks', label: t('create.task'), icon: <CheckSquare className="size-4" aria-hidden />, run: onTask });
  if (rights.edit && project.tools.includes('docs'))
    all.push({ key: 'docs', label: t('create.page'), icon: <NotebookText className="size-4" aria-hidden />, run: () => void navigate({ to: '/p/$projectId/notizen', params: { projectId: pid }, search: { neu: '1' } }) });
  // Im Bereich: Dateien gehören in einen Ordner des Bereichs – dorthin führen statt ins Hauptverzeichnis hochzuladen
  if (rights.edit && project.tools.includes('files'))
    all.push({
      key: 'files',
      label: t('create.file'),
      icon: <FileText className="size-4" aria-hidden />,
      run: () => (areaScoped ? void navigate({ to: '/p/$projectId/dateien', params: { projectId: pid } }) : file.current?.click()),
    });
  if (rights.comment && project.tools.includes('talk'))
    all.push({ key: 'talk', label: t('create.topic'), icon: <MessagesSquare className="size-4" aria-hidden />, run: () => void navigate({ to: '/p/$projectId/gespraeche', params: { projectId: pid }, search: { neu: '1' } }) });
  if (rights.edit && !rights.guest && project.tools.includes('journal')) all.push({ key: 'journal', label: t('journal.new'), icon: <NotebookText className="size-4" aria-hidden />, run: () => void navigate({ to: '/p/$projectId/journal', params: { projectId: pid }, search: { neu: '1' } }) });
  if (!all.length) return null;
  const entries = [...all.filter((e) => e.key === project.home), ...all.filter((e) => e.key !== project.home)];
  return (
    <>
      <Menu
        label={t('create.menu')}
        text
        trigger={
          <span className="flex items-center gap-1 text-sm font-medium">
            <Plus className="size-4" aria-hidden /> {t('create.menu')}
          </span>
        }
      >
        {entries.map((e) => (
          <MenuItem key={e.key} onSelect={() => setTimeout(e.run, 0)}>
            {e.icon} {e.label}
          </MenuItem>
        ))}
      </Menu>
      <input
        ref={file}
        type="file"
        multiple
        hidden
        aria-label={t('create.file')}
        onChange={(e) => {
          const list = [...(e.target.files ?? [])];
          e.target.value = '';
          if (!list.length) return;
          uploadFiles(pid, null, list);
          void navigate({ to: '/p/$projectId/dateien', params: { projectId: pid } });
        }}
      />
    </>
  );
}

const ITEM_ICON = { page: NotebookText, file: FileText, topic: MessagesSquare } as const;

/** Angeheftete Seiten, Dateien und Themen – öffnen im jeweiligen Werkzeug (Audit F07) */
function ItemLines({ projectId, items, unpin }: { projectId: string; items: PinnedItemDto[]; unpin: boolean }) {
  const navigate = useNavigate();
  if (!items.length) return null;
  const open = (x: PinnedItemDto) =>
    x.kind === 'page'
      ? void navigate({ to: '/p/$projectId/notizen', params: { projectId }, search: { seite: x.id } })
      : x.kind === 'file'
        ? void navigate({ to: '/p/$projectId/dateien', params: { projectId }, search: { ...(x.folderId ? { ordner: x.folderId } : {}), datei: x.id } })
        : void navigate({ to: '/p/$projectId/gespraeche', params: { projectId }, search: { thema: x.id } });
  return (
    <ul className="-mx-2">
      {items.map((x) => {
        const Icon = ITEM_ICON[x.kind];
        return (
          <li key={`${x.kind}:${x.id}`} className="flex items-center gap-1">
            <button type="button" onClick={() => open(x)} className="flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800">
              <Icon className="size-4 shrink-0 text-zinc-500" aria-label={t(`pin.kind.${x.kind}` as MessageKey)} role="img" />
              <span className="min-w-0 flex-1 truncate">{x.title}</span>
            </button>
            {unpin && (
              <button type="button" onClick={() => setItemPinned(projectId, x.kind, x.id, x.title, false)} aria-label={t('pin.remove', { title: x.title })} className="grid size-10 place-items-center rounded-lg text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800">
                <Pin className="size-4" aria-hidden />
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

const hasAttention = (a: OverviewAttentionDto) => a.blocked + a.unassigned + a.decisions + (a.approvals ?? 0) + (a.feedback ?? 0) + (a.intake ?? 0) > 0;

/**
 * Audit 0.36 F07 „Braucht Aufmerksamkeit“ – seit der Nachprüfung 0.63 kompakt im Projektstand: je Anlass EINE Summe
 * als Weg in die passende Ansicht (Aufgaben, Abnahmen, Entscheidungen, Datei-Rückmeldungen gleichrangig). Einzelzeilen
 * nur für Inhalte, die NICHT schon unter „Jetzt wichtig“ stehen – zusammen höchstens vier, der Rest über die Summe.
 * Keine Hinweiszeilen mehr; Gesamtzahlen bleiben vollständig.
 */
const ROW_LIMIT = 4;
function AttentionCard({ projectId, register, a, onOpenTask, names, members, inSteps }: { projectId: string; register?: boolean; a: OverviewAttentionDto; onOpenTask: (id: string) => void; names: Map<string, string>; members: ProjectMemberDto[]; inSteps: Set<string> }) {
  // 0.371.8: on a dark photo widget the „wartet auf …“ hint is quiet white, not amber (hover: see .lw-on-dark)
  const onDark = useContext(WidgetTone) === 'dark';
  const navigate = useNavigate();
  const rights = useRights();
  const table = (filters: ViewFilters) => {
    requestView(projectId, BUILTIN.all, filters);
    void navigate({ to: '/p/$projectId', params: { projectId }, search: { ansicht: 'tabelle' } });
  };
  const openFile = (id: string, folderId: string | null) => void navigate({ to: '/p/$projectId/dateien', params: { projectId }, search: { ...(folderId ? { ordner: folderId } : {}), datei: id } });
  const openTopic = (id?: string) => void navigate({ to: '/p/$projectId/gespraeche', params: { projectId }, ...(id ? { search: { thema: id } } : {}) });
  const amber = 'size-4 shrink-0 text-amber-700 dark:text-amber-400';
  const [focus, setFocus] = useState<string | null>(null);
  type Chip = { key: string; n: number; icon: ReactNode; label: string; run: (() => void) | null };
  const chips: Chip[] = [
    { key: 'blocked', n: a.blocked, icon: <Hourglass className={amber} aria-hidden />, label: a.blocked === 1 ? t('attention.blocked1') : t('attention.blocked', { n: a.blocked }), run: () => table({ blocked: true }) },
    { key: 'unassigned', n: a.unassigned, icon: <UserX className="size-4 shrink-0 text-red-700 dark:text-red-400" aria-hidden />, label: a.unassigned === 1 ? t('attention.unassigned1') : t('attention.unassigned', { n: a.unassigned }), run: () => table({ urgent: true, assignee: 'none' }) },
    { key: 'decisions', n: a.decisions, icon: <Gavel className={amber} aria-hidden />, label: a.decisions === 1 ? t('attention.decisions1') : t('attention.decisions', { n: a.decisions }), run: () => openTopic(a.decisions === 1 ? a.decisionTopics[0]?.id : undefined) },
    // Abnahmen: mit Werkzeug „Freigaben“ (ADR 0071) führt die Summe ins Register, sonst klappt sie ihre Zeilen auf
    { key: 'approvals', n: a.approvals, icon: <BadgeCheck className={amber} aria-hidden />, label: a.approvals === 1 ? t('attention.approvals1') : t('attention.approvals', { n: a.approvals }), run: register ? () => void navigate({ to: '/p/$projectId/freigaben', params: { projectId }, search: { filter: 'open' } }) : () => setFocus((f) => (f === 'a' ? null : 'a')) },
    { key: 'feedback', n: a.feedback ?? 0, icon: <MessageSquare className={amber} aria-hidden />, label: a.feedback === 1 ? t('attention.feedback1') : t('attention.feedback', { n: a.feedback ?? 0 }), run: () => void navigate({ to: '/p/$projectId/dateien', params: { projectId } }) },
    // ADR 0064: neue Vorgänge/offene Rückfragen im Eingang – nur für Berechtigte (Server liefert sonst 0)
    { key: 'intake', n: a.intake ?? 0, icon: <Inbox className={amber} aria-hidden />, label: a.intake === 1 ? t('attention.intake1') : t('attention.intake', { n: a.intake ?? 0 }), run: () => void navigate({ to: '/p/$projectId/eingang', params: { projectId }, search: { zustand: 'new' } }) },
  ].filter((c) => c.n > 0);
  // Einzelzeilen: was nicht schon oben steht – Reihenfolge wie die Summen, zusammen höchstens ROW_LIMIT
  type Row = { key: string; icon: ReactNode; title: string; open: () => void; extra?: ReactNode; above?: boolean };
  const rows: Row[] = [];
  const waitingFor = (id: string) => a.waitingOn?.find((y) => y.taskId === id);
  for (const x of a.blockedTasks.filter((x) => !inSteps.has(x.id))) {
    const w = waitingFor(x.id);
    rows.push({
      key: `b:${x.id}`,
      icon: <Hourglass className={amber} aria-hidden />,
      title: x.title,
      open: () => onOpenTask(x.id),
      extra: w ? (
        <button type="button" onClick={() => onOpenTask(w.id)} className={`flex min-h-10 max-w-[45%] shrink-0 items-center gap-1 truncate rounded-lg px-2 text-xs ${onDark ? 'text-white/70 hover:bg-white/10 hover:text-white' : 'text-amber-800 hover:bg-amber-50 dark:text-amber-300 dark:hover:bg-amber-950'}`} data-waiting-on="" title={t('attention.waitingOn', { title: w.title })}>
          <span className="truncate">{t('attention.waitingOn', { title: w.title })}</span>
        </button>
      ) : null,
    });
  }
  for (const x of a.unassignedTasks.filter((x) => !inSteps.has(x.id)))
    rows.push({ key: `u:${x.id}`, icon: <UserX className="size-4 shrink-0 text-red-700 dark:text-red-400" aria-hidden />, title: x.title, open: () => onOpenTask(x.id), extra: rights.edit && members.length > 0 ? <AssignNow task={x} members={members} /> : null });
  for (const x of a.decisionTopics.filter((x) => !inSteps.has(x.id))) rows.push({ key: `d:${x.id}`, icon: <MessagesSquare className="size-4 shrink-0 text-zinc-500" aria-hidden />, title: x.title, open: () => openTopic(x.id) });
  for (const x of a.approvalItems) {
    const Icon = x.kind === 'task' ? CheckSquare : x.kind === 'page' ? NotebookText : FileText;
    const open = () => (x.kind === 'task' ? onOpenTask(x.targetId) : x.kind === 'page' ? void navigate({ to: '/p/$projectId/notizen', params: { projectId }, search: { seite: x.targetId } }) : openFile(x.targetId, x.folderId));
    rows.push({ key: `a:${x.id}`, above: inSteps.has(x.targetId), icon: <Icon className="size-4 shrink-0 text-zinc-500" aria-hidden />, title: x.title, open, extra: <span className="shrink-0 text-xs text-zinc-500">{t('attention.approvalBy', { name: names.get(x.approverId ?? '') ?? '?' })}</span> });
  }
  for (const x of (a.feedbackFiles ?? []).filter((x) => !inSteps.has(x.id)))
    rows.push({ key: `f:${x.id}`, icon: <FileText className="size-4 shrink-0 text-zinc-500" aria-hidden />, title: x.title, open: () => openFile(x.id, x.folderId), extra: <span className="shrink-0 text-xs text-zinc-500">{t('attention.feedbackOpen', { n: x.n })}</span> });
  // aufgeklappt: alle Zeilen dieses Anlasses (auch was oben steht); sonst nur Nicht-Wiederholtes, höchstens ROW_LIMIT
  const rest = rows.filter((r) => !r.above);
  const shown = focus ? rows.filter((r) => r.key.startsWith(`${focus}:`)) : rest.slice(0, ROW_LIMIT);
  return (
    <section aria-label={t('attention.title')} data-attention-card="">
      <h3 className="mb-2 text-xs font-semibold text-zinc-500">{t('attention.title')}</h3>
      <ul className="flex flex-wrap gap-2" aria-label={t('attention.sums')}>
        {chips.map((c) => (
          <li key={c.key} data-attention={c.key}>
            {c.run ? (
              <button
                type="button"
                onClick={c.run}
                aria-pressed={c.key === 'approvals' ? focus === 'a' : undefined}
                className={`flex min-h-10 items-center gap-2 rounded-full border px-3 text-left text-sm hover:border-[var(--color-accent)] ${c.key === 'approvals' && focus === 'a' ? 'border-[var(--color-accent)]' : 'border-zinc-200 dark:border-zinc-700'}`}
              >
                {c.icon}
                <span>{c.label}</span>
              </button>
            ) : (
              <span className="flex min-h-10 items-center gap-2 rounded-full border border-zinc-200 px-3 text-left text-sm dark:border-zinc-700">
                {c.icon}
                <span>{c.label}</span>
              </span>
            )}
          </li>
        ))}
      </ul>
      {shown.length > 0 && (
        <ul className="-mx-2 mt-2">
          {shown.map((r) => (
            <li key={r.key} className="flex items-center gap-1">
              <button type="button" onClick={r.open} className="flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800">
                {r.icon}
                <span className="min-w-0 flex-1 truncate">{r.title}</span>
              </button>
              {r.extra}
            </li>
          ))}
        </ul>
      )}
      {!focus && rest.length > ROW_LIMIT && <p className="mt-1 px-0 text-xs text-zinc-500">{t('attention.more', { n: rest.length - ROW_LIMIT })}</p>}
    </section>
  );
}

/**
 * Audit 0.36 F08: nächster offener Meilenstein – auch wenn er nach dem 14-Tage-Fenster liegt. Risiko erkennbar:
 * überfällig oder wartet noch auf Vorgänger. Mehrere am selben Tag stehen alle da.
 */
function MilestoneCard({ milestones, onOpenTask }: { milestones: TaskDto[]; onOpenTask: (id: string) => void }) {
  const now = today();
  return (
    <Card title={t('overview.nextMilestone')}>
      <ul className="-mx-2">
        {milestones.map((m) => {
          const days = m.dueDate ? daysBetween(now, m.dueDate) : null;
          return (
            <li key={m.id}>
              <button type="button" onClick={() => onOpenTask(m.id)} className="flex min-h-11 w-full flex-wrap items-center gap-x-2 rounded-lg px-2 py-1 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800">
                <span className="min-w-0 flex-1 truncate font-medium">
                  <MilestoneMark on />
                  {m.title}
                </span>
                {m.dueDate && (
                  <span className={`text-sm ${days !== null && days < 0 ? 'font-medium text-red-700 dark:text-red-400' : 'text-zinc-600 dark:text-zinc-300'}`}>
                    {formatDue(m.dueDate)} · {days === null ? '' : days === -1 ? t('milestone.overdue1') : days < 0 ? t('milestone.overdueBy', { n: -days }) : days === 0 ? t('milestone.today') : days === 1 ? t('milestone.tomorrow') : t('milestone.inDays', { n: days })}
                  </span>
                )}
                {m.blockers > 0 && <span className="basis-full text-xs text-amber-800 dark:text-amber-300">{t('milestone.waiting', { n: m.blockers })}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/** Audit F07: kurzer Zweck des Projekts – die Projektleitung pflegt ihn direkt hier */
function PurposeLine({ snapshot, projectWide }: { snapshot: ProjectSnapshotDto; projectWide?: boolean }) {
  const { project } = snapshot;
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(project.purpose ?? '');
  const lead = project.role === 'lead';
  if (!project.purpose && !lead) return null;
  if (editing) {
    return (
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setPurpose(project, value.trim() || null);
          setEditing(false);
        }}
      >
        <Input autoFocus value={value} maxLength={280} onChange={(e) => setValue(e.target.value)} placeholder={t('purpose.placeholder')} aria-label={t('purpose.label')} className="min-w-0 flex-1" />
        <Button type="submit" variant="primary">
          {t('common.save')}
        </Button>
        <Button variant="ghost" onClick={() => (setEditing(false), setValue(project.purpose ?? ''))}>
          {t('common.cancel')}
        </Button>
      </form>
    );
  }
  return project.purpose ? (
    <div className="flex items-start gap-2">
      <p className="min-w-0 flex-1 text-base text-zinc-700 dark:text-zinc-300">
        {projectWide && <ProjectWideTag />}
        {project.purpose}
      </p>
      {lead && (
        <Button variant="ghost" onClick={() => (setValue(project.purpose ?? ''), setEditing(true))}>
          {t('purpose.edit')}
        </Button>
      )}
    </div>
  ) : (
    <Button variant="ghost" className="text-zinc-500" onClick={() => setEditing(true)}>
      <Plus className="size-4" aria-hidden /> {t('purpose.add')}
    </Button>
  );
}

/** ADR 0350: place of the project (Baustelle, Objekt, Location) with map, route and directions note */
function SiteLine({ snapshot }: { snapshot: ProjectSnapshotDto }) {
  const { project } = snapshot;
  const [editing, setEditing] = useState(false);
  const site = project.site;
  const lead = project.role === 'lead';
  if (!site) return null;
  if (editing) return <SiteEditor site={site} onSave={(s) => (setSite(project, s), setEditing(false))} onCancel={() => setEditing(false)} />;
  if (!site.address) {
    return lead ? (
      <Button variant="ghost" className="text-zinc-500" onClick={() => setEditing(true)} data-site-add="">
        <MapPin className="size-4" aria-hidden /> {t('place.add', { label: site.label })}
      </Button>
    ) : null;
  }
  return (
    <div className="flex flex-wrap items-start gap-x-2 gap-y-1" data-site="">
      <MapPin className="mt-0.5 size-4 shrink-0 text-zinc-500" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-sm">
          <span className="font-medium">{site.label}:</span> <span data-site-text="">{site.address}</span>
        </p>
        {site.note && <p className="text-sm text-zinc-600 dark:text-zinc-400" data-site-note-text="">{site.note}</p>}
        <PlaceLinks address={site.address} />
      </div>
      {lead && (
        <Button variant="ghost" onClick={() => setEditing(true)} data-site-edit="">
          {t('place.edit', { label: site.label })}
        </Button>
      )}
    </div>
  );
}

/** Audit 0.36 F01: Projektweites bleibt in der Bereichsansicht sichtbar, aber erkennbar als „ganzes Projekt“ */
function ProjectWideTag() {
  return <span className="mr-2 inline-block rounded-full border border-zinc-300 px-2 py-0.5 align-middle text-xs text-zinc-500 dark:border-zinc-700">{t('overview.projectWide')}</span>;
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="work-surface">
      <h2 className="mb-3 text-sm font-semibold text-zinc-600 dark:text-zinc-400">{title}</h2>
      {children}
    </section>
  );
}

/** Briefing AF15: „Verantwortung klären“ – dasselbe Auswahlfenster wie an der Aufgabe, direkt in der Übersicht */
function AssignNow({ task, members }: { task: TaskDto; members: ProjectMemberDto[] }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      label={t('picker.people')}
      anchor={
        <button type="button" onClick={() => setOpen(true)} aria-label={t('attention.assign', { title: task.title })} className="flex min-h-10 shrink-0 items-center gap-1 rounded-lg px-2 text-xs font-medium text-[var(--color-accent-text)] hover:bg-zinc-100 dark:hover:bg-zinc-800">
          <UserPlus className="size-3.5" aria-hidden /> {t('attention.assignShort')}
        </button>
      }
    >
      {open && (
        <Suspense fallback={null}>
          <PickerPanel kind="people" task={task} members={members} labels={[]} onDone={() => setOpen(false)} />
        </Suspense>
      )}
    </Popover>
  );
}

/** `above`: Aufgaben, die schon unter „Jetzt wichtig“ stehen – im Terminplan als Zeitkontext leiser markiert (F03) */
function TaskLines({ tasks, onOpenTask, showDue, unpin, extra, above }: { tasks: TaskDto[]; onOpenTask: (id: string) => void; showDue?: boolean; unpin?: boolean; extra?: (t: TaskDto) => ReactNode; above?: Set<string> }) {
  if (!tasks.length) return null;
  const now = today();
  return (
    <ul className="-mx-2">
      {tasks.map((x) => {
        const state = x.dueDate && !x.completedAt ? dueState(x.dueDate, now) : null;
        return (
          <li key={x.id} className="flex items-center gap-1">
            <button type="button" onClick={() => onOpenTask(x.id)} className="flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800">
              <span className={`min-w-0 flex-1 truncate ${x.completedAt ? 'text-zinc-400 line-through' : ''}`}>
                <MilestoneMark on={x.milestone} />
                {x.title}
              </span>
              {above?.has(x.id) && (
                <ArrowUpCircle data-above="" className="size-3.5 shrink-0 text-zinc-400" role="img" aria-label={t('overview.aboveHint')} />
              )}
              {showDue && x.dueDate && (
                <span className={`shrink-0 text-xs ${state === 'overdue' ? 'font-medium text-red-700 dark:text-red-400' : state === 'today' ? 'font-medium text-[var(--color-accent-text)]' : 'text-zinc-500'}`}>
                  {formatDue(x.dueDate)}
                </span>
              )}
            </button>
            {extra?.(x)}
            {unpin && (
              <button type="button" onClick={() => setTaskPinned(x, false)} aria-label={t('pin.remove', { title: x.title })} className="grid size-10 place-items-center rounded-lg text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800">
                <Pin className="size-4" aria-hidden />
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

