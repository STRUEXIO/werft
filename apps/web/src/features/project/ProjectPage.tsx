import '../files/fileFolderSync.js';
import { useAiStatus } from '../ai/useAi.js';
import type { TaskDetailTab } from './detailTabs.js';
import { listOrder, orderListTasks, type ListOrder } from './listSort.js';
import { ViewSwitch as SharedViewSwitch } from '../../ui/Tool.js';
import { useNextStep } from './nextStep.js';
import { flushSync } from 'react-dom';
import { lazy, startTransition, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { dropArrived, dropReturn, useReturn } from '../../platform/returnPath.js';
import type { InfiniteData } from '@tanstack/react-query';
import { Archive, ArchiveRestore, Trash2, ArrowLeft, CalendarDays, CircleHelp, ListChecks, ClipboardList, Columns3, Copy, SlidersHorizontal, History, Layers, GanttChart, Keyboard, LayoutGrid, List, Rows3, MoreHorizontal, Plus, Search, Settings2, Share2, ShieldCheck, Sun, Table2, Tag, Upload, Users, Webhook, Workflow, Wrench } from 'lucide-react';
import { openPalette, openShortcuts, usePaletteActions } from '../palette/CommandPalette.js';
import { touchOnly } from '../../platform/pointer.js';
import { openPeople, PEOPLE_EVENT, type PeopleRequest } from '../share/shareIntent.js';
import { Menu } from '../../ui/Menu.js';
import type { TasksToolProps } from './ProjectMenus.js';
import { DndContext, closestCorners } from '@dnd-kit/core';
import { ContentAreaMoveHost } from '../areas/contentAreaMove.js';
import '../areas/contentAreaSync.js';
import '../areas/businessAreaActions.js';
import { TaskAreaDropProvider, TaskAreaDropTargets, withAreaTargets, dropTaskInArea } from '../areas/TaskAreaDrop.js';
import { TaskAreaMoveHost } from './taskAreaMove.js';
import { SortableContext } from '@dnd-kit/sortable';
import type { AreaDto, BoardDisplay, IntakeState, ProjectDto, LabelDto, ProjectMemberDto, SectionDto, TaskDto, TaskListDto, TaskPageDto, ViewFilters } from '@werft/contracts';
import { t, today } from '../../i18n/index.js';
import { ApiError } from '../../platform/api.js';
import { applyAreaOverlays, applyListOverlays, applyStatusOverlays, applyOverlays, useOutboxEntries, type OutboxEntry } from '../../platform/outbox.js';
import { qdefs, queryClient, useMe, useProjectSnapshot, useSavedViews, useTasks, useTaskTable } from '../../platform/queries.js';
import { useRememberWorkspace } from '../../platform/lobbyWorkspace.js';
import { registerPrepare, saveData } from '../../platform/prepare.js';
import { Loading, SkeletonBar, ViewSkeleton, type SkeletonKind } from '../../ui/Skeleton.js';
import { presence } from '../../platform/presence.js';
import { compareTasks, realtime, useProjectLive } from '../../platform/realtime.js';
import { storage } from '../../platform/storage.js';
import { toast } from '../../platform/toast.js';
import { outbox } from '../../platform/sync.js';
import { RightsProvider, rightsOf } from '../../platform/rights.js';
import { openTaskImport, useTaskImport } from '../import/store.js';
import { useTaskContacts } from './taskContacts.js';
import { viewportHeight } from '../../platform/pointer.js';
import { Shell } from '../../app/Shell.js';
import { Button, Notice, Select } from '../../ui/ui.js';
import { Sheet } from '../../ui/Sheet.js';
import TaskFilters from './TaskFilters.js';
const AddListForm=lazy(()=>import('./AddListForm.js'));
const FirstTask=lazy(()=>import('./FirstTask.js').then(m=>({default:m.FirstTask})));
const DoneRows=lazy(()=>import('./DoneRows.js'));
import { TaskFileDrop } from './TaskFileDrop.js';
import { ToolNav, type Tool } from './Overview.js';
import { StatusContext } from './StatusBadge.js';
import { CardFieldsContext } from './fieldView.js';
import { displayForList, DisplayContext, shownOfBoard, shownOfList, useDisplay } from './display.js';
import { Popover } from '../../ui/Popover.js';
import { requestView } from './viewRequest.js';
import { BUILTIN, narrows, type Filters } from './savedViews.js';
import type { TalkMode } from '../talk/TalkView.js';
// Log in the lazy loaded tools early: the starting basket sends immediately after reloading and
// discards entries without a trader (the modules are small, the editor remains lazy)
import '../docs/docActions.js';
import '../talk/talkActions.js';
import '../approvals/approvalActions.js';
import { AreaOriginContext } from '../areas/areaOrigin.js';
import { openViewExport, useExportSource, useViewExportOpen, type ExportModel } from '../../platform/viewExport.js';
import { PrivateCrossingHost } from '../areas/privateCrossing.js';
import { areaMatcher, newAreaId, setAreaFilter, useAreaBarCollapsed, useAreaFilter, useAreaSubInclude, scopedAreaFilter } from '../areas/areaActions.js';
import { PresenceAvatars } from './Presence.js';
import type { FilesMode } from '../files/FilesView.js';
import { selection, useSelectionEscape, useSelectionMode, useSelectionSize } from './selection.js';
import { hintStates, requests, setHintState } from '../hints/hints.js';
import type { HelpView } from '../hints/HelpSheet.js';
import { handleListDragEnd, ListSection, useDragSensors } from './TaskList.js';

export type View = 'liste' | 'board' | 'tabelle' | 'kalender' | 'zeitachse' | 'abhaengigkeiten';
// Starting basket: comment actions must be registered at start, otherwise the comparison discards offline written
import './collabActions.js';
import { FirstStepHint } from './FirstStepHint.js';
import { setArchived } from './projectActions.js';
const VIEWS: View[] = ['liste', 'board', 'tabelle', 'kalender', 'zeitachse', 'abhaengigkeiten'];
const DependencyGraphView = lazy(() => import('./DependencyGraphView.js').then(m => ({ default: m.DependencyGraphView })));

/** Load notes (P12) only when needed: the editor (Tiptap, Yjs) is large and does not belong in the start */
import '../journal/journalActions.js';
import { useJournalCapture, captureJournal } from '../journal/captureState.js';
import { ToolBanner } from './ToolBanner.js';
import TaskInsights from './TaskInsights.js';
const ContentLocation=lazy(()=>import('../search/ContentLocation.js'));
const JournalForm = lazy(() => import('../journal/JournalView.js').then(m => ({ default: m.JournalCaptureForm })));
const JournalView = lazy(() => import('../journal/JournalView.js').then(m => ({ default: m.JournalView })));
const TalkView = lazy(() => import('../talk/TalkView.js').then((m) => ({ default: m.TalkView })));
const DocsView = lazy(() => import('../docs/DocsView.js').then((m) => ({ default: m.DocsView })));
const IntakeView = lazy(() => import('../intake/IntakeView.js').then((m) => ({ default: m.IntakeView })));
const TimeView = lazy(() => import('../time/TimeView.js').then((m) => ({ default: m.TimeView })));
const GoalsView = lazy(() => import('../goals/GoalsView.js').then((m) => ({ default: m.GoalsView })));
const PollsView = lazy(() => import('../polls/PollsView.js').then((m) => ({ default: m.PollsView })));
const PlansView = lazy(() => import('../plans/PlansView.js').then((m) => ({ default: m.PlansView })));
const ResourcesView = lazy(() => import('../resources/ResourcesView.js').then((m) => ({ default: m.ResourcesView })));
const BudgetView = lazy(() => import('../budget/BudgetView.js').then((m) => ({ default: m.BudgetView })));
const PeopleView = lazy(() => import('../people/PeopleView.js').then((m) => ({ default: m.PeopleView })));
// ADR 0115: Draft “next step” loading only when opened
const NextStepDialog = lazy(() => import('./NextStepDialog.js').then((m) => ({ default: m.NextStepDialog })));
const EventsView = lazy(() => import('../schedule/EventsView.js').then((m) => ({ default: m.EventsView })));
// Load history only when opened (comments, attachments, mentions do not belong in the starting package)
const ActivityList = lazy(() => import('./Collab.js').then((m) => ({ default: m.ActivityList })));
const RegisterView = lazy(() => import('../approvals/RegisterView.js').then((m) => ({ default: m.RegisterView })));
// Audit F13: load more views separately and precharge in idle shortly after start – the change remains immediately
const loadTable = () => import('./TableView.js');
const loadGantt = () => import('./GanttView.js');
const loadCalendar = () => import('./CalendarView.js');
const loadFiles = () => import('../files/FilesView.js');
const loadBoard = () => import('./Board.js');
// Task details (with comments, attachments, fields) only when first opened or preloaded idle
let readyDetail: typeof import('./TaskDetail.js').TaskDetail | undefined;
const loadDetail = () => import('./TaskDetail.js').then(module => {
  readyDetail = module.TaskDetail;
  return module;
});
const LazyDetail = lazy(() => loadDetail().then(m => ({ default: m.TaskDetail })));

// A first React.lazy render suspends even when the idle import has already resolved.
function TaskDetail(props: React.ComponentProps<typeof LazyDetail>) {
  const [Detail] = useState(() => readyDetail ?? LazyDetail);
  return <Detail {...props} />;
}
const Board = lazy(() => loadBoard().then((m) => ({ default: m.Board })));
// Rarely open windows until they are opened
const MembersDialog = lazy(() => import('./MembersDialog.js').then((m) => ({ default: m.MembersDialog })));
const LabelsDialog = lazy(() => import('./PickerPanels.js').then((m) => ({ default: m.LabelsDialog })));
// 0.166.1: Manage fields (with color choice) only when opened – Start package budget (a3)
const ListWorkflowSheet = lazy(() => import('./ListWorkflowSheet.js'));
const FieldsDialog = lazy(() => import('./Fields.js').then((m) => ({ default: m.FieldsDialog })));
const SelectionBar = lazy(() => import('./SelectionBar.js').then((m) => ({ default: m.SelectionBar })));
const ShareStart = lazy(() => import('../share/ShareDialog.js').then((m) => ({ default: m.ShareStart })));
const DuplicateDialog = lazy(() => import('./DuplicateDialog.js').then((m) => ({ default: m.DuplicateDialog })));
const WebhooksSheet = lazy(() => import('../integrations/WebhooksSheet.js').then((m) => ({ default: m.WebhooksSheet })));
const ReportSheet = lazy(() => import('../reports/ReportSheet.js').then((m) => ({ default: m.ReportSheet })));
// ADR 0121: Setting up card loaded separately (starting package)
const TrashDialog = lazy(() => import('./TrashDialog.js').then((m) => ({ default: m.TrashDialog })));
const ArchiveDialog = lazy(() => import('./ArchiveDialog.js').then((m) => ({ default: m.ArchiveDialog })));
const SetupCard = lazy(() => import('./SetupCard.js').then((m) => ({ default: m.SetupCard })));
const PlanDialog = lazy(() => import('../blueprints/PlanDialog.js').then((m) => ({ default: m.PlanDialog })));
const AutomationsSheet = lazy(() => import('../automations/AutomationsSheet.js').then((m) => ({ default: m.AutomationsSheet })));
/** 0.63: “Import tasks...” – reloaded with readers */
const AiSheet = lazy(() => import('../ai/AiSheet.js').then((m) => ({ default: m.AiSheet })));
const TaskImportDialog = lazy(() => import('../import/TaskImportDialog.js').then((m) => ({ default: m.TaskImportDialog })));
const TableView = lazy(() => loadTable().then((m) => ({ default: m.TableView })));
const GanttView = lazy(() => loadGantt().then((m) => ({ default: m.GanttView })));
const CalendarView = lazy(() => loadCalendar().then((m) => ({ default: m.CalendarView })));
const FilesView = lazy(() => loadFiles().then((m) => ({ default: m.FilesView })));
const HelpSheet = lazy(() => import('../hints/HelpSheet.js'));
const DisplayPanel = lazy(() => import('./DisplayPanel.js'));
// 0.150/0.151: Contents of the menus only when opened or loaded when idle (start package F13)
const MoveProjectSheet = lazy(() => import('../workspace/Lifecycle.js').then(m => ({ default: m.MoveProjectSheet })));
const loadMenus = () => import('./ProjectMenus.js');
// Areas (P14) only in projects with areas – bar and dialogs loaded separately (start package F13)
const listAreaCollision = withAreaTargets(closestCorners);
const loadAreas = () => import('../areas/AreaBar.js');
const AreaBar = lazy(() => loadAreas().then((m) => ({ default: m.AreaBar })));
const loadAreaDialogs = () => import('../areas/AreaDialogs.js');
const AreaPickerSheet = lazy(() => loadAreaDialogs().then((m) => ({ default: m.AreaPickerSheet })));
const CreateArea = lazy(() => loadAreaDialogs().then((m) => ({ default: m.CreateArea })));
const ProjectAgents=lazy(()=>import('./TaskAgents.js').then(m=>({default:m.ProjectAgents})));
const ProjectMenuItems = lazy(() => loadMenus().then((m) => ({ default: m.ProjectMenuItems })));
const TasksToolItems = lazy(() => loadMenus().then((m) => ({ default: m.TasksToolItems })));
const StructureGuide = lazy(() => import('./StructureGuide.js').then((m) => ({ default: m.StructureGuide })));
const ToolsDialog = lazy(() => import('./ProjectDialogs.js').then((m) => ({ default: m.ToolsDialog })));
const ProjectSettingsDialog = lazy(() => import('./ProjectDialogs.js').then((m) => ({ default: m.ProjectSettingsDialog })));
const loadOverview = () => import('./ProjectOverview.js');
// 0.157: Guest entry only for guests – loaded separately (starting package)
// 0.201.0: “Export view” – loading the window and the body only when opened
const ExportSheet = lazy(() => import('../export/ExportSheet.js'));
const GuestStart = lazy(() => import('./GuestStart.js').then((m) => ({ default: m.GuestStart })));
const OverviewView = lazy(() => loadOverview().then((m) => ({ default: m.OverviewView })));
let preloaded = false;
function preloadViews() {
  if (preloaded) return;
  preloaded = true;
  // 0.158 (ADR 0164): code idle one after the other (never everything at once), nothing in data saving mode; data is loading first
  // the intention (prepare) or the view itself
  if (saveData()) return;
  const queue = [loadDetail, loadBoard, loadOverview, loadFiles, loadMenus, loadAreas, loadTable, loadCalendar, loadGantt];
  const idle = (fn: () => void) => ('requestIdleCallback' in window ? window.requestIdleCallback(fn, { timeout: 3000 }) : setTimeout(fn, 1500));
  const next = () => {
    const load = queue.shift();
    if (load) idle(() => void load().then(next, () => (preloaded = false)));
  };
  next();
}
// Deliberate sub-loading: target module and small first question per tool (common query definitions)
registerPrepare('files', (pid) => [loadFiles(), queryClient.prefetchQuery(qdefs.folder(pid, null))]);
registerPrepare('overview', (pid) => [loadOverview(), queryClient.prefetchQuery(qdefs.overview(pid, today())), queryClient.prefetchQuery(qdefs.nextSteps(pid)), queryClient.prefetchQuery(qdefs.signals(pid, today()))]);
registerPrepare('docs', (pid) => [import('../docs/DocsView.js'), queryClient.prefetchQuery(qdefs.pages(pid))]);
registerPrepare('talk', () => [import('../talk/TalkView.js')]);
registerPrepare('budget', () => [import('../budget/BudgetView.js')]);
registerPrepare('resources', () => [import('../resources/ResourcesView.js')]);
registerPrepare('events', () => [import('../schedule/EventsView.js')]);
registerPrepare('time', () => [import('../time/TimeView.js')]);
registerPrepare('goals', () => [import('../goals/GoalsView.js')]);
registerPrepare('polls', () => [import('../polls/PollsView.js')]);
registerPrepare('plans', () => [import('../plans/PlansView.js')]);
registerPrepare('people', () => [import('../people/PeopleView.js')]);
registerPrepare('intake', () => [import('../intake/IntakeView.js')]);
registerPrepare('approvals', () => [import('../approvals/RegisterView.js')]);

/** Recent view per project – personal preference, no project setting (ADR 0006) */
const viewKey = (projectId: string) => `werft.view.${projectId}`;

/**
 * Project Island, Home = To-Do List (Rule R3). As long as there is only one list, no list selection and no
 * heading (Rule R6) will appear. List and Board are views of the same tasks (P4).
 */
export function ProjectPage({
  projectId,
  taskId,
  taskTab = 'uebersicht',
  view: viewParam,
  graphFocus,
  personFilter = '',
  tool = 'tasks',
  files,
  pageId,
  noteSide,
  newPage,
  talk,
  journal,
  intake,
  register,
  events,
  persons,
  timeSection,
  shifts,
  goals,
  polls,
  plans,
  budget,
}: {
  projectId: string;
  taskId?: string;
  taskTab?: TaskDetailTab;
  view?: View;
  graphFocus?: string;
  personFilter?: string;
  tool?: Tool;
  /** File (P11): open folder, view, preview */
  files?: { folderId: string | null; mode: FilesMode; fileId?: string };
  /** Notes (P12): open page */
  pageId?: string;
  /** ADR 0226: File or event docked next to the open note */
  noteSide?: { fileId?: string; eventId?: string };
  /** Palette “New Page”: Create one page */
  newPage?: boolean;
  /** Conversations (P13): topics or chat, open topic, searched message */
  journal?: { entryId?: string; create?: boolean; source?: string };
  talk?: { mode: TalkMode; topicId?: string; messageId?: string; newTopic?: boolean };
  /** Project input (ADR 0064): open process, state filter */
  intake?: { itemId?: string; state?: IntakeState; forms?: boolean };
  /** Release Register (ADR 0071): Filter */
  register?: { filter?: 'mine' | 'open' | 'decided'; decisionId?: string; create?: boolean; topicId?: string };
  /** Dates (ADR 0072): Open date */
  events?: { eventId?: string; runSheetId?: string };
  /** People & Participation (ADR 0080): open contact */
  persons?: { contactId?: string; create?: boolean };
  timeSection?: 'erfassen' | 'auswerten' | 'nachweise';
  /** ADR 0083: Open insert */
  shifts?: { shiftId?: string; day?: string; materialId?: string };
  /** ADR 0084: open target/risk */
  goals?: { goalId?: string; riskId?: string };
  /** ADR 0307: Open voting */
  polls?: { pollId?: string };
  plans?: { planId?: string };
  /** ADR 0116: Open budget position */
  budget?: { lineId?: string };
}) {
  const nextStep = useNextStep();
  const navigate = useNavigate();
  const me = useMe();
  const startKey = `werft.start.${me.data?.user.id}.${projectId}`;
  const [dismissedStart, setDismissedStart] = useState('');
  const journalCapture = useJournalCapture();
  useEffect(() => () => captureJournal(null), [projectId]);
  // Incorporate details only when a task has been opened (start package, check R4)
  const [detailUsed, setDetailUsed] = useState(!!taskId);
  if (taskId && !detailUsed) setDetailUsed(true);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dupOpen, setDupOpen] = useState(false);
  const [planOpen, setPlanOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [hooksOpen, setHooksOpen] = useState(false);
  const [agentsOpen,setAgentsOpen]=useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  // F15 (ADR 0294): AI assistant only when the instance has an endpoint and the policy allows it (guests: never)
  const ai = useAiStatus(projectId, true);
  const [autoOpen, setAutoOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [workspaceMoveOpen, setWorkspaceMoveOpen] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const [fieldsOpen, setFieldsOpen] = useState(false);
  const [workflowOpen, setWorkflowOpen] = useState(false);
  const [chosenList, setChosenList] = useState(() => storage.get<string>(`werft.list.${projectId}`) ?? '');
  useEffect(() => setChosenList(storage.get<string>(`werft.list.${projectId}`) ?? ''), [projectId]);
  const [creatingArea, setCreatingArea] = useState(false);
  // Audit 0.36 F03: “Links...” – section, list or area explained, plus launching scaffolds
  const [structureOpen, setStructureOpen] = useState(false);
  const snap = useProjectSnapshot(projectId);
  const workspaceId = snap.data?.project.workspaceId;
  useRememberWorkspace(me.data?.user.id, me.data?.workspaces.some(w => w.id === workspaceId) ? workspaceId : undefined);
  // 0.158 (ADR 0164): Scroll position per project, tool and view – return (tool or browser back) sets
  // continue work where it was; a direct link to a content brings its target itself into the visible area
  useScrollMemory(`${projectId}:${tool}:${tool === 'tasks' ? (viewParam ?? '') : ''}`, !!snap.data && !taskId);
  // 0.63: “Import tasks...” dialog (opened from menus, palette or the request for insertion)
  const importTarget = useTaskImport();
  // 0.157 (ADR 0163): Load tasks in parallel to the project status (not only afterwards)
  const open = useTasks(projectId, 'open', true);
  const [showDone, setShowDone] = useState(false);
  // Audit 0.36 F10: “Open people” also on purpose (invite guest for a task...)
  const [people, setPeople] = useState<false | true | PeopleRequest>(false);
  // Loading the selection bar only when something is selected (start package)
  const selectionSize = useSelectionSize();
  const selectionMode = useSelectionMode();
  useSelectionEscape(selectionSize, selectionMode);
  const [sharingOpen, setSharingOpen] = useState(false);
  useEffect(() => {
    const on = (e: Event) => {
      const r = (e as CustomEvent<PeopleRequest>).detail;
      if (r.projectId === projectId) setPeople(r);
    };
    window.addEventListener(PEOPLE_EVENT, on);
    return () => window.removeEventListener(PEOPLE_EVENT, on);
  }, [projectId]);
  // AF10: Voluntary assistance per view
  const [helpOpen, setHelpOpen] = useState(false);
  // AF09: Proposal “View sections” adopted → Open structural aid
  useEffect(() => {
    const take = () => {
      if (requests.structure !== projectId) return;
      requests.structure = null;
      setStructureOpen(true);
    };
    take();
    window.addEventListener('werft:hint-request', take);
    return () => window.removeEventListener('werft:hint-request', take);
  }, [projectId]);
  const [activity, setActivity] = useState(false);
  const [labelsOpen, setLabelsOpen] = useState(false);
  /** “Add section” for a list (package P8) */
  const [sectionFor, setSectionFor] = useState<string | null>(null);
  // Load in the background: the switch appears only if there are any (Rule R2)
  const done = useTasks(projectId, 'done', !!snap.data);
  useProjectLive(projectId, snap.data?.cursor);
  const pending = useOutboxEntries(outbox, projectId);
  const areas = useMemo(() => applyAreaOverlays(snap.data?.areas ?? NO_AREAS, pending), [snap.data?.areas, pending]);
  // 0.199.0: `areaSelected` = Choice in the bar; `areaFilter` = effective (with "only this level" as `<id>!`)
  const areaSelected = useAreaFilter(projectId, areas, snap.data?.project.generalAreaHidden);
  const areaSubInclude = useAreaSubInclude(projectId);
  const areaFilter = useMemo(() => scopedAreaFilter(areas, areaSelected, areaSubInclude), [areas, areaSelected, areaSubInclude]);
  const areaOrigin = useMemo(() => ({ areas, selected: areaFilter, projectId }), [areas, areaFilter, projectId]);
  // ADR 0239: Fields with “Point to Cards”
  const cardFieldList = snap.data?.fields;
  const cardMembers = snap.data?.members;
  const cardFields = useMemo(() => ({ fields: (cardFieldList ?? []).filter((f) => f.showOnCard), members: cardMembers ?? [] }), [cardFieldList, cardMembers]);
  // 0.201.0: Export list and board what is currently visible (table, calendar, timeline log on themselves)
  const exportList = useRef<(() => Promise<ExportModel>) | null>(null);
  const exportOpen = useViewExportOpen();
  const areaBarCollapsed = useAreaBarCollapsed();
  const areaLists = useRef(new StableLists());
  // Submit more views in idle as soon as the project is ready (Audit F13)
  const ready = !!snap.data;
  useEffect(() => {
    if (ready) preloadViews();
  }, [ready]);
  // Linked area (?area=...): Take over once
  useEffect(() => {
    const b = new URLSearchParams(window.location.search).get('bereich');
    if (b) setAreaFilter(projectId, b);
  }, [projectId]);
  const sensors = useDragSensors();
  const groups = useRef(new StableGroups());
  const stableLists = useRef(new StableLists());
  const stored = storage.get<View>(viewKey(chosenList ? `${projectId}:${chosenList}` : projectId));
  const view: View = viewParam ?? (stored && VIEWS.includes(stored) ? stored : 'liste');
  useExportSource(tool === 'tasks' && (view === 'liste' || view === 'board') ? () => exportList.current!() : null);
  const helpView: HelpView = tool === 'tasks' ? view : HELP_OF_TOOL[tool];
  const sortKey = `werft.listSort.${me.data?.user.id}.${projectId}.${chosenList}`;
  const [sortValues, setSortValues] = useState<Record<string, ListOrder>>({});
  const ordering = sortValues[sortKey] ?? listOrder(storage.get(sortKey));
  const sorted = tool === 'tasks' && view === 'liste' && ordering.sort !== 'position';
  const personActive = tool === 'tasks' && (view === 'liste' || view === 'board') && !!personFilter;
  const subtaskKey = `werft.personFilter.subtasks.${me.data?.user.id}`;
  const [subtaskPreferences, setSubtaskPreferences] = useState<Record<string, boolean>>({});
  const includeSubtasks = subtaskPreferences[subtaskKey] ?? (storage.get(subtaskKey) !== false);
  const changeSubtasks = useCallback((value: boolean) => {
    setSubtaskPreferences(old => ({ ...old, [subtaskKey]: value }));
    storage.set(subtaskKey, value);
  }, [subtaskKey]);
  const serverOrdered = sorted || personActive;
  const serverPaged=serverOrdered || (tool==='tasks' && (view==='liste' || view==='board') && (!!chosenList || areaFilter!=='alle'));
  const sortCandidates = (snap.data?.lists ?? []).filter(l => areaMatcher(areas, areaFilter)(l.areaId));
  const sortLists = (sortCandidates.some(l => l.id === chosenList) ? sortCandidates.filter(l => l.id === chosenList) : sortCandidates).map(l => l.id);
  const sortScope = (sortLists.length <= 200 ? `&lists=${sortLists.join(',') || '00000000-0000-0000-0000-000000000000'}` : '') + (areaFilter !== 'alle' ? `&area=${encodeURIComponent(areaFilter)}` : '') + (personActive ? `${includeSubtasks ? '&subtasks=1' : ''}&assignee=${encodeURIComponent(personFilter)}` : '');
  const orderedOpen = useTaskTable(projectId, `state=open&sort=${sorted ? ordering.sort : 'position'}&dir=${sorted ? ordering.dir : 'asc'}${sortScope}`, serverPaged, !personActive);
  const orderedDone = useTaskTable(projectId, `state=done&sort=${sorted ? ordering.sort : 'position'}&dir=${sorted ? ordering.dir : 'asc'}${sortScope}`, serverPaged, !personActive);
  const changeOrder = useCallback((value: ListOrder) => { setSortValues(old => ({ ...old, [sortKey]: value })); storage.set(sortKey, value); },[sortKey]);
  const changePerson=useCallback((person:string)=>void navigate({to:'/p/$projectId',params:{projectId},search:{ansicht:view,aufgabe:taskId,person:person || undefined}}),[navigate,projectId,view,taskId]);
  useEffect(() => {
    if (viewParam !== 'abhaengigkeiten' || !graphFocus) return;
    setChosenList(''); storage.set(`werft.list.${projectId}`, ''); setAreaFilter(projectId, 'alle');
  }, [projectId, graphFocus, viewParam]);
  // Build stepwise (P5 measurement): show only the first lines, the rest interruptible in the background – on
  // The list appears immediately, even if a large project has loaded hundreds of lines.
  // Take-off 0.49 F05: tied to the view – when switching back to the list, the first display is immediately
  // Staggered (previously `full` from the previous view was considered one run long: all lines at once)
  const [fullFor, setFullFor] = useState<View | null>(null);
  const full = fullFor === view;
  useEffect(() => {
    const id = requestAnimationFrame(() => startTransition(() => setFullFor(view)));
    return () => cancelAnimationFrame(id);
  }, [view]);

  // Also a view opened via a link is considered to be last used
  useEffect(() => {
    if (viewParam) storage.set(viewKey(chosenList ? `${projectId}:${chosenList}` : projectId), viewParam);
  }, [projectId, viewParam]); // A list switch must not save the previous list's view into the new list.

  // Sections per list of stable arrays (memo of lists remains effective)
  const sectionsByList = useMemo(() => {
    const m = new Map<string, SectionDto[]>();
    for (const x of snap.data?.sections ?? []) (m.get(x.listId) ?? m.set(x.listId, []).get(x.listId)!).push(x);
    return m;
  }, [snap.data?.sections]);
  // Selection is per project; cancel when leaving
  // U02: Tool or View Change ends selection – no invisible selection in the background
  useEffect(() => () => selection.clear(), [projectId, tool, view]);

  // Presence (P9): I am in this project and have a task open; hidden tab = not there
  presence.meId = me.data?.user.id ?? null;
  useEffect(() => {
    const report = () => (document.visibilityState === 'visible' ? realtime.setPresence(projectId, taskId ?? null) : realtime.setPresence(null, null));
    report();
    document.addEventListener('visibilitychange', report);
    return () => document.removeEventListener('visibilitychange', report);
  }, [projectId, taskId]);
  useEffect(() => () => realtime.setPresence(null, null), [projectId]);

  const [revokedProject, setRevokedProject] = useState<string>();
  useEffect(
    () =>
      realtime.onRevoked((scope) => {
        if (scope.type === 'project' && scope.id === projectId) {
          // Remove project content, including preview portals, before the lobby route loads.
          flushSync(() => setRevokedProject(projectId));
          void navigate({ to: '/', search: { notice: 'project-gone' } });
        }
      }),
    [projectId, navigate],
  );

  const search = (s: { aufgabe?: string; ansicht?: View }) => ({ ...(personFilter ? { person: personFilter } : {}), ...(s.aufgabe ? { aufgabe: s.aufgabe } : {}), ...(s.ansicht ? { ansicht: s.ansicht } : {}), ...(s.ansicht === 'abhaengigkeiten' && graphFocus ? { netz: graphFocus } : {}) });
  // On the overview, tasks open there (the overview remains behind)
  const here =
    tool === 'overview'
      ? ('/p/$projectId/uebersicht' as const)
      : tool === 'files'
        ? ('/p/$projectId/dateien' as const)
        : tool === 'docs'
          ? ('/p/$projectId/notizen' as const)
          : tool === 'talk'
            ? ('/p/$projectId/gespraeche' as const)
            : tool === 'intake'
              ? ('/p/$projectId/eingang' as const)
              : tool === 'approvals'
                ? ('/p/$projectId/freigaben' as const)
                : tool === 'events'
                  ? ('/p/$projectId/termine' as const)
                  : tool === 'people'
                    ? ('/p/$projectId/personen' as const)
                  : tool === 'budget'
                    ? ('/p/$projectId/budget' as const)
                  : tool === 'resources'
                    ? ('/p/$projectId/einsaetze' as const)
                  : tool === 'goals'
                    ? ('/p/$projectId/ziele' as const)
                  : tool === 'time'
                    ? ('/p/$projectId/zeit' as const)
                  : tool === 'polls'
                    ? ('/p/$projectId/abstimmungen' as const)
                  : tool === 'plans'
                    ? ('/p/$projectId/plaene' as const)
                  : ('/p/$projectId' as const);
  // On overview and storage, the place is preserved (folder), the task opens over it
  const toolSearch =
    tool === 'files' && files
      ? // F01: even the open file remains – closing the task leads back to their workstation
        { ...(files.folderId ? { ordner: files.folderId } : {}), ...(files.mode !== 'ablage' ? { ablage: files.mode } : {}), ...(files.fileId ? { datei: files.fileId } : {}) }
      : tool === 'docs' && pageId
        ? // ADR 0226: a task opens above the note – file/date stay next to it (like F01)
          { seite: pageId, ...(noteSide?.fileId ? { datei: noteSide.fileId } : {}), ...(noteSide?.eventId ? { termin: noteSide.eventId } : {}) }
        : tool === 'talk' && talk
          ? { ...(talk.mode === 'chat' ? { ansicht: 'chat' as const } : {}), ...(talk.topicId ? { thema: talk.topicId } : {}) }
          : tool === 'intake' && intake
            ? { ...(intake.itemId ? { vorgang: intake.itemId } : {}), ...(intake.state ? { zustand: intake.state } : {}) }
            : tool === 'approvals' && (register?.filter || register?.decisionId)
              ? { ...(register.filter ? { filter: register.filter } : {}), ...(register.decisionId ? { entscheidung: register.decisionId } : {}) }
              : tool === 'events' && events?.eventId
                ? { termin: events.eventId }
                : tool === 'people' && persons?.contactId
                  ? { kontakt: persons.contactId }
                : tool === 'resources' && shifts?.shiftId
                  ? { einsatz: shifts.shiftId }
                : tool === 'budget' && budget?.lineId
                  ? { position: budget.lineId }
                : tool === 'goals' && (goals?.goalId || goals?.riskId)
                  ? { ...(goals.goalId ? { ziel: goals.goalId } : {}), ...(goals.riskId ? { risiko: goals.riskId } : {}) }
                : tool === 'polls' && polls?.pollId
                  ? { abstimmung: polls.pollId }
                : tool === 'plans' && plans?.planId
                  ? { plan: plans.planId }
                : {};
  // ADR 0227: Participants for the line notes in list and board (one query per project, only with right)
  useTaskContacts(projectId);
  const openTask = useCallback(
    (id: string, tab?: TaskDetailTab) =>
      void navigate({
        to: here,
        params: { projectId },
        search: { ...(tool === 'tasks' ? search({ aufgabe: id, ansicht: view }) : { ...toolSearch, aufgabe: id }), ...(tab && tab !== 'uebersicht' ? { aufgabenbereich: tab } : {}) },
      }),
    [navigate, projectId, view, here, JSON.stringify(toolSearch)], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const setTaskTab = (tab: TaskDetailTab) => void navigate({
    to: here, params: { projectId }, replace: true,
    search: { ...(tool === 'tasks' ? search({ aufgabe: taskId, ansicht: view }) : { ...toolSearch, aufgabe: taskId }), aufgabenbereich: tab === 'uebersicht' ? undefined : tab },
  });
  const clearSectionFor = useCallback(() => setSectionFor(null), []);
  const closeTask = () => void navigate({ to: here, params: { projectId }, search: tool === 'tasks' ? search({ ansicht: view }) : toolSearch });
  // Audit F16: Filters of the table apply only there – when changing say that everything is now visible again
  const tableFiltered = narrows(storage.get<Partial<Filters>>(`werft.table.${chosenList ? `${projectId}:${chosenList}` : projectId}`) ?? {});
  const setView = (v: View) => {
    if (view === 'tabelle' && v !== 'tabelle' && narrows(storage.get<Partial<Filters>>(`werft.table.${chosenList ? `${projectId}:${chosenList}` : projectId}`) ?? {})) toast(t('view.tableFilterStays'));
    storage.set(viewKey(chosenList ? `${projectId}:${chosenList}` : projectId), v);
    void navigate({ to: '/p/$projectId', params: { projectId }, search: search({ ansicht: v }), replace: true });
  };

  // P25: saved views (small; also for the command palette)
  const savedViews = useSavedViews(projectId);
  // Actions of this project in the command range
  usePaletteActions('project', [
    {
      id: 'new-task',
      label: t('palette.newTask'),
      keywords: 'anlegen erfassen hinzufügen',
      icon: <Plus className="size-4" />,
      run: () => {
        if (view !== 'liste') setView('liste');
        setTimeout(() => document.querySelector<HTMLInputElement>(`main input[aria-label="${t('task.add')}"]`)?.focus(), 50);
      },
    },
    ...(snap.data && rightsOf(snap.data.project).edit
      ? [{ id: 'import-tasks', label: t('import.menu'), keywords: 'importieren einfügen liste excel csv planner mehrere kaba board umzug', icon: <Upload className="size-4" />, run: () => openTaskImport({ projectId, areaFilter, listId: sortLists[0] }) }]
      : []),
    ...(
      [
        ['liste', t('palette.viewList'), 'liste ansicht', <List key="l" className="size-4" />],
        ['board', t('palette.viewBoard'), 'kanban spalten ansicht', <Columns3 key="b" className="size-4" />],
        ['tabelle', t('palette.viewTable'), 'tabelle sortieren filtern spalten', <Table2 key="t" className="size-4" />],
        ['kalender', t('palette.viewCalendar'), 'kalender termine monat abo', <CalendarDays key="k" className="size-4" />],
        ['zeitachse', t('palette.viewTimeline'), 'zeitachse gantt balken abhängigkeiten planung', <GanttChart key="z" className="size-4" />],
        ['abhaengigkeiten', t('view.dependencies'), 'netzplan abhängigkeiten vorgänger folgeschritte', <Workflow key="d" className="size-4" />],
      ] as const
    )
      .filter(([v]) => v !== view)
      .map(([v, label, keywords, icon]) => ({ id: `view-${v}`, label, keywords, icon, run: () => setView(v) })),
    // P25: Open views of the table directly
    ...[
      ...((snap.data?.members.length ?? 0) > 1 ? [{ id: BUILTIN.mine, name: t('views.mine'), filters: { assignee: 'me' } as ViewFilters }] : []),
      ...(savedViews.data?.items ?? []).filter((v) => !v.id.startsWith('tmp-')),
    ].map((v) => ({
      id: `saved-view-${v.id}`,
      label: t('views.palette', { name: v.name }),
      keywords: 'ansicht filter tabelle gespeichert',
      icon: <Table2 className="size-4" />,
      run: () => {
        requestView(projectId, v.id, v.filters);
        if (view !== 'tabelle') setView('tabelle');
      },
    })),
    { id: 'add-list', label: t('list.add'), keywords: 'neue liste', icon: <Plus className="size-4" />, run: () => document.querySelector<HTMLButtonElement>('main button[data-add-list]')?.click() },
    ...(snap.data?.project.tools.includes('docs') && tool !== 'docs'
      ? [{ id: 'new-page', label: t('docs.new'), keywords: 'notiz seite dokument protokoll anlegen', icon: <Plus className="size-4" />, run: () => void navigate({ to: '/p/$projectId/notizen', params: { projectId }, search: { neu: '1' as const } }) }]
      : []),
    ...(snap.data?.project.tools.includes('talk') && tool !== 'talk'
      ? [{ id: 'talk-chat', label: t('talk.chat'), keywords: 'gespräche nachricht chat', icon: <Plus className="size-4" />, run: () => void navigate({ to: '/p/$projectId/gespraeche', params: { projectId }, search: { ansicht: 'chat' as const } }) }]
      : []),
    { id: 'help', label: t('help.button'), keywords: 'hilfe einführung erklärung tipps', icon: <CircleHelp className="size-4" />, run: () => setHelpOpen(true) },
    { id: 'people', label: t('project.people'), keywords: 'mitglieder team', icon: <Users className="size-4" />, run: () => setPeople(true) },
    { id: 'report', label: t('report.menu'), keywords: 'statusbericht bericht basisplan stand drucken', icon: <ClipboardList className="size-4" />, run: () => setReportOpen(true) },
    { id: 'activity', label: t('activity.title'), keywords: 'chronik historie', icon: <History className="size-4" />, run: () => setActivity(true) },
    { id: 'labels', label: t('labels.title'), keywords: 'schlagwörter tags farben', icon: <Tag className="size-4" />, run: () => setLabelsOpen(true) },
    {
      id: 'add-section',
      label: t('section.add'),
      keywords: 'abschnitt gruppe überschrift',
      icon: <Plus className="size-4" />,
      run: () => {
        if (view !== 'liste') setView('liste');
        const first = snap.data?.lists[0];
        if (first) setSectionFor(first.id);
      },
    },
  ]);

  if (snap.error instanceof ApiError && snap.error.status === 404) {
    return (
      <Shell>
        <Notice kind="error">{t('project.gone')}</Notice>
      </Shell>
    );
  }
  if (open.isError && !open.data) {
    return (
      <Shell>
        <Notice kind="error">{t('error.generic')}</Notice>
      </Shell>
    );
  }
  // Show only with loaded list: otherwise open changes would be there for a short while and the list jumped.
  // 0.157 (ADR 0163): until then, the frame with the loading structure of the target is in place – other tools do not wait for the tasks
  if (!snap.data || (tool === 'tasks' && !open.data)) {
    const card = cachedProjectCard(projectId);
    return (
      <Shell island={{ name: snap.data?.project.name ?? card?.name ?? '', color: snap.data?.project.color ?? card?.color, id: projectId, workspaceId:snap.data?.project.workspaceId??card?.workspaceId, pending: !snap.data && !card }}>
        <ProjectSkeleton tool={tool} view={view} />
      </Shell>
    );
  }
  const { project, members, labels } = snap.data;
  const canManageTools = !project.archived && (project.role === 'lead' || (project.role === 'member' &&
    members.some(m => m.userId === me.data?.user.id && m.manageTools && !m.profile)));
  const statuses = applyStatusOverlays(snap.data.statuses, pending);
  // Counter (progress) separate from structure: new counters re-create only the list headers, not all rows
  const allLists = stableLists.current.update(applyListOverlays(snap.data.lists, pending));
  // Areas (P14): selected area filters lists (including sub-areas); without areas everything as before
  const hasAreas = areas.length > 0;
  const matchArea = areaMatcher(areas, areaFilter);
  const areaVisibleLists = hasAreas ? allLists.filter((l) => matchArea(l.areaId)) : allLists;
  const activeList = areaVisibleLists.find(l => l.id === chosenList);
  const lists = areaLists.current.update(activeList ? [activeList] : areaVisibleLists);
  const counts = new Map(snap.data.lists.map((l) => [l.id, l]));
  const sortedSource = serverPaged ? orderedOpen.data?.pages.flatMap(p => p.items) ?? [] : flatten(open.data);
  const sortedDoneSource = serverPaged ? orderedDone.data?.pages.flatMap(p => p.items) ?? [] : flatten(done.data);
  const mergedTasks = withPending(sortedSource, sortedDoneSource, pending, serverPaged ? [...flatten(open.data), ...flatten(done.data)] : undefined, personActive && includeSubtasks);
  const matchingPerson = (task: TaskDto) => !personActive || (personFilter === 'none' ? task.assigneeIds.length === 0 : task.assigneeIds.includes(personFilter === 'me' ? me.data?.user.id ?? '' : personFilter));
  const filteredTasks = personActive ? {openTasks:mergedTasks.openTasks.filter(matchingPerson),doneTasks:mergedTasks.doneTasks.filter(matchingPerson)} : mergedTasks;
  const pendingTasks = sorted ? { openTasks: orderListTasks(filteredTasks.openTasks, ordering, statuses), doneTasks: orderListTasks(filteredTasks.doneTasks, ordering, statuses) } : filteredTasks;
  const filteredOpenCounts = new Map(orderedOpen.data?.pages[0]?.listCounts?.map(c=>[c.listId,c.total]));
  const filteredDoneCounts = new Map(orderedDone.data?.pages[0]?.listCounts?.map(c=>[c.listId,c.total]));
  const inView = activeList || hasAreas && areaFilter !== 'alle' ? new Set(lists.map((l) => l.id)) : null;
  const openTasks = inView ? pendingTasks.openTasks.filter((x) => inView.has(x.listId)) : pendingTasks.openTasks;
  const doneTasks = inView ? pendingTasks.doneTasks.filter((x) => inView.has(x.listId)) : pendingTasks.doneTasks;
  const byList = groups.current.update(pendingTasks.openTasks);
  // Selectable: in the list the open cards, on the board also the completed cards
  const selectable = view === 'board' ? [...openTasks, ...doneTasks] : openTasks;
  const visible = full ? byList : firstRows(byList, lists, firstRowCount());
  // Completed matches appear together below the open lists.
  const renderedLists = personActive
    ? lists.filter(list => visible.get(list.id)?.length)
    : full ? lists : lists.filter((list, i) => i === 0 || visible.get(list.id)?.length);
  exportList.current = async () => {
    const m = await import('../export/taskExport.js');
    const scope = [m.areaScopeText(areas, areaFilter), personActive ? t('taskPerson.export',{person:personFilter==='me'?t('taskPerson.me'):personFilter==='none'?t('taskPerson.noAssignee'):members.find(m=>m.userId===personFilter)?.name ?? t('taskPerson.unknown')}) : null, t('export.scopeView', { name: t(view === 'board' ? 'view.board' : 'view.list') }), activeList ? t('export.scopeList', { name: m.listLabel(activeList) }) : null, view === 'liste' && showDone && doneTasks.length ? t('export.scopeDone') : null].filter((x): x is string => !!x);
    return m.listExport({ view: view === 'board' ? 'board' : 'liste', ctx: { projectKey: project.key, statuses, members, labels, lists: allLists, sections: snap.data!.sections, fields: snap.data!.fields, formerName: (id) => snap.data!.formerMembers.find((f) => f.userId === id)?.name, ...(await m.fieldNames(projectId, snap.data!.fields)) }, lists, open: openTasks, done: doneTasks, showDone, scope });
  };

  const rights = rightsOf(project);
  if (revokedProject === projectId) return null;
  return (
    <StatusContext.Provider value={statuses}><RightsProvider project={project}><AreaOriginContext.Provider value={areaOrigin}><CardFieldsContext.Provider value={cardFields}>
    <TaskAreaDropProvider enabled={hasAreas && ['tasks', 'docs', 'files', 'events', 'people', 'intake', 'talk', 'journal'].includes(tool) && rights.edit && !rights.guest}><Shell
      island={{ name: project.name, color: project.color, id: project.id,workspaceId:project.workspaceId }}
      wide
      actions={
        <>
          <PresenceAvatars projectId={projectId} />
          {/* W09: clear entry “Share project” in the head (on the mobile phone via the project menu) */}
          {project.role !== 'guest' && !project.preview && (
            <button type="button" onClick={() => setSharingOpen(true)} aria-label={t('share.project')} title={t('share.project')} data-share-project="" className="hidden min-h-9 items-center gap-2 rounded-lg px-3 text-sm text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 sm:inline-flex dark:text-zinc-300 dark:hover:bg-zinc-800">
              <Share2 className="size-4" aria-hidden /> {t('share.projectShort')}
            </button>
          )}
          <HelpButton view={helpView} onOpen={() => setHelpOpen(true)} />
          {/* Project actions remain in the same place, regardless of tool and task view. */}

          {/* Project menu: calm head, also on mobile phone (island principle) */}
          <Menu label={t('project.menu')} trigger={<MoreHorizontal className="size-5" aria-hidden />}>
            {() => (
              <Suspense fallback={<p className="px-3 py-2 text-sm text-zinc-500">{t('common.loading')}</p>}>
                <ProjectMenuItems
                  canManageTools={canManageTools}
                  project={project}
                  members={members.length}
                  hasAreas={hasAreas}
                  hasPrivate={areas.some((a) => a.visibility === 'private' && a.ownerId === me.data?.user.id)}
                  edit={rights.edit && !rights.guest}
                  onAi={ai.data?.enabled ? () => setAiOpen(true) : undefined}
                  open={{ agents:()=>setAgentsOpen(true), mine: () => void import('../areas/areaCommands.js').then((m) => setAreaFilter(projectId, m.createPrivateArea(projectId, areas, me.data?.user.id ?? ''))), settings: () => setSettingsOpen(true), people: () => setPeople(true), sharing: () => setSharingOpen(true), external: () => void navigate({ to: '/externe-zugriffe', search: { projekt: projectId } }), tools: () => setToolsOpen(true), area: () => setCreatingArea(true), plan: () => setPlanOpen(true), auto: () => setAutoOpen(true), hooks: () => setHooksOpen(true), dup: () => setDupOpen(true), report: () => setReportOpen(true), activity: () => setActivity(true), help: () => setHelpOpen(true), archive: () => setArchiveOpen(true), unarchive: () => setArchived(project, false), trash: () => setTrashOpen(true), workspace: () => setWorkspaceMoveOpen(true) }}
                />
              </Suspense>
            )}
          </Menu>
        </>
      }
    >
      {/* ADR 0062: quiet reference to the first meaningful step of a template – click away, no tutorial */}
      {/* ADR 0121: Line gets the setup as targeted steps (done = checked off), others the quiet hint */}
      {project.firstStep && project.role === 'lead' && (
        <Suspense fallback={null}>
          <SetupCard projectId={projectId} text={project.firstStep} onPlan={() => setPlanOpen(true)} onRules={() => setAutoOpen(true)} />
        </Suspense>
      )}
      {project.firstStep && project.role !== 'guest' && project.role !== 'lead' && <FirstStepHint projectId={projectId} text={project.firstStep} />}
      {/* ADR 0122: Archived = Read only – visible to all, restored by line */}
      {project.archived && (
        <div role="note" data-archived-banner="" className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-zinc-300 bg-zinc-100 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900">
          <Archive className="size-4 text-zinc-500" aria-hidden />
          <span className="min-w-0 flex-1">{t('archive.banner')}</span>
          {project.role === 'lead' && (
            <Button onClick={() => setArchived(snap.data.project, false)} data-restore="">
              {t('archive.restore')}
            </Button>
          )}
        </div>
      )}
      {tool === 'tasks' && project.role === 'lead' && !project.archived && dismissedStart !== startKey && storage.get<boolean>(startKey) &&
        <aside data-project-start="" className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl bg-zinc-100 p-3 text-sm dark:bg-zinc-800">
          <span>✓ {t('start.created')}</span>
          {members.length > 1 ? <span>✓ {t('start.invite')}</span> :
            <button type="button" className="py-1 underline" onClick={() => openPeople({ projectId, focus: 'members' })}>{t('start.invite')}</button>}
          <span>{[...mergedTasks.openTasks, ...mergedTasks.doneTasks].some(task => task.assigneeIds.length) ? '✓ ' : '○ '}{t('start.assign')}</span>
          <button type="button" className="ml-auto py-1 underline" onClick={() => { storage.remove(startKey); setDismissedStart(startKey); }}>{t('start.hide')}</button>
        </aside>}
      {/* W13 (Basic): Guests see purpose, rights, duration and their next steps */}
      {snap.data.project.guest && (
        // F05: Hold the separately loaded guest entry space – the list below does not jump
        <Suspense fallback={<Loading className="mb-4"><SkeletonBar className="h-28 w-full rounded-2xl" /></Loading>}>
          <GuestStart project={snap.data.project} members={snap.data.members} onOpenTask={openTask} />
        </Suspense>
      )}
      {/* ADR 0345: fixed label (e.g. “No patient data here”) */}
      {snap.data.project.dataNotice && (
        <div role="note" data-data-notice="" className="mb-3 flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-200">
          <ShieldCheck className="size-4 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">{snap.data.project.dataNotice}</span>
        </div>
      )}
      {/* W10: Lock visible to the team – with way to administration (project management) */}
      {snap.data.project.externalLock && (
        <div role="status" data-external-locked="" className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200">
          <ShieldCheck className="size-4 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">{t('ext.lockedBanner')}</span>
          {project.role === 'lead' && (
            <Button variant="ghost" onClick={() => void navigate({ to: '/externe-zugriffe', search: { projekt: projectId } })}>
              {t('ext.menu')}
            </Button>
          )}
        </div>
      )}
      <ReturnChip projectId={projectId} />
      <PrivateCrossingHost /><ContentAreaMoveHost projectId={projectId} />
      <TaskAreaMoveHost projectId={projectId} />
      <ToolNav snapshot={snap.data} current={tool} onManage={canManageTools ? () => setToolsOpen(true) : undefined} />
      <div className={hasAreas ? `lg:grid lg:gap-6 ${areaBarCollapsed ? 'lg:grid-cols-[3.5rem_minmax(0,1fr)]' : 'lg:grid-cols-[13rem_minmax(0,1fr)]'}` : ''}>
      {hasAreas && (
        <Suspense fallback={<AreaBarSkeleton />}>
          <AreaBar snapshot={snap.data} areas={areas} filter={areaSelected} meId={me.data?.user.id ?? ''} canEdit={rights.edit && !rights.guest} />
        </Suspense>
      )}
      {workflowOpen && (activeList ?? lists[0]) && <Suspense fallback={null}><ListWorkflowSheet list={(activeList ?? lists[0])!} snapshot={snap.data} onClose={() => setWorkflowOpen(false)} onFields={() => { setWorkflowOpen(false); setFieldsOpen(true); }} onAutomations={() => { setWorkflowOpen(false); setAutoOpen(true); }} /></Suspense>}
      {nextStep && (
        <Suspense fallback={null}>
          <NextStepDialog request={nextStep} members={snap.data.members} />
        </Suspense>
      )}
      {/* All tools share the same outer edges, and reading widths are regulated by the content. */}
      {/* 0.160 (ADR 0166): Tool change – the frame remains, the target fades in briefly (only opacity, without delay) */}
      <div key={tool} className={`project-workspace tool-in ${tool === 'overview' ? '' : 'work-surface'}`} data-project-tool={tool} data-task-view={tool === 'tasks' ? view : undefined}>
      {tool === 'tasks' && <div className="mb-4 flex min-w-0 flex-wrap items-center justify-between gap-1 sm:gap-3" data-task-toolbar="">
      {allLists.length > 0 && <div className="flex min-w-40 max-w-full flex-1 items-center gap-1 sm:min-w-0 sm:flex-none sm:flex-wrap sm:gap-2" data-list-navigation="">
        <Select className="min-w-0 max-w-full flex-1 sm:max-w-64 sm:flex-none" aria-label={t('listWorkflow.list')} value={activeList?.id ?? ''} onChange={e => { const id = e.target.value; setChosenList(id); storage.set(`werft.list.${projectId}`, id); const saved = storage.get<View>(viewKey(id ? `${projectId}:${id}` : projectId)); void navigate({ to: '/p/$projectId', params: { projectId }, search: search({ ansicht: saved && VIEWS.includes(saved) ? saved : 'liste' }), replace: true }); }}>
          <option value="">{t('listWorkflow.all')}</option>
          {areaVisibleLists.map(l => <option key={l.id} value={l.id}>{l.name ?? t('list.default')}</option>)}
        </Select>
        {rights.manage && <Button variant="ghost" className="max-sm:size-11 max-sm:shrink-0 max-sm:p-0" aria-label={t('listWorkflow.configure')} title={t('listWorkflow.configure')} disabled={!activeList && lists.length !== 1} onClick={() => setWorkflowOpen(true)}><Settings2 className="size-4" aria-hidden /><span className="hidden sm:inline">{t('listWorkflow.configure')}</span></Button>}
      </div>}
        <div className="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1 sm:gap-2" data-task-controls="">{/* Task control in the white content header, to the right of list selection and list settings. */}<div className="flex items-center gap-0.5 rounded-lg bg-zinc-100 px-0.5 max-sm:order-last dark:bg-zinc-800/70" role="group" aria-label={t('tasks.viewTools')} data-task-view-tools="">{(view === 'liste' || view === 'board') && openTasks.length > 0 && !rights.guest && <SelectModeButton on={selectionMode} />}{(view === 'liste' || view === 'board') && (openTasks.length > 0 || doneTasks.length > 0) && <DisplayButton project={snap.data.project} list={activeList} view={view === 'board' ? 'board' : 'list'} />}{/* 0.150 (ADR 0152): Tasks tool menu – structure, labels, fields, import, select; no longer in the project menu */}{/* Start small (P5): in the empty project it remains with input field and “Add list” – inserting several lines imported directly there */}{(openTasks.length > 0 || doneTasks.length > 0 || allLists.length > 1) && <TasksToolMenu canManage={rights.manage} canEdit={rights.manage || rights.edit} onExport={() => openViewExport()} canSelect={openTasks.length > 0 && !rights.guest} singleList={lists.length === 1} onStructure={() => setStructureOpen(true)} onSection={() => (view !== 'liste' && setView('liste'), setTimeout(() => setSectionFor(lists[0]!.id), 0))} onLabels={() => setLabelsOpen(true)} onFields={() => setFieldsOpen(true)} onImport={() => openTaskImport({ projectId, areaFilter, listId: activeList?.id ?? lists[0]?.id })} onSelect={() => (view !== 'liste' && view !== 'board' && setView('liste'), selection.enter())} />}</div>{(view === 'liste' || view === 'board') && <TaskFilters includeSubtasks={includeSubtasks} onSubtasks={changeSubtasks} person={personFilter} onPerson={changePerson} members={members} order={ordering} onOrder={changeOrder} canSort={view === 'liste' && (openTasks.length > 0 || doneTasks.length > 0 || sorted)} />}<TaskViewSwitch projectId={projectId} view={view} onChange={setView} tableFiltered={tableFiltered} /></div>
      </div>}
      {/* ADR 0248: tool heading with icon tile (lively style); tasks have their own toolbar, overview/journal their own head */}
      {tool !== 'tasks' && tool !== 'overview' && tool !== 'journal' && <ToolBanner tool={tool} />}
      {/* Reserve the insight strip before its query settles; task rows must not shift under the pointer. */}
      {tool === 'tasks' && !personActive && (view === 'liste' || view === 'board' || view === 'tabelle') && (openTasks.length > 0 || doneTasks.length > 0) && (
        <TaskInsights projectId={projectId} area={areaFilter} onFilter={(f) => (requestView(projectId, BUILTIN.all, f), setView('tabelle'))} />
      )}
      {personActive && <div className="space-y-1 text-xs text-zinc-500" data-person-results=""><p role="status">{orderedOpen.isPending || orderedDone.isPending?t('common.loading'):t('taskPerson.count',{open:orderedOpen.data?.pages[0]?.total ?? 0,done:orderedDone.data?.pages[0]?.total ?? 0})}</p><p>{t('taskPerson.reorder')}</p>{(orderedOpen.isError || orderedDone.isError) && <Notice kind="error">{t('error.generic')}</Notice>}</div>}
      <Suspense fallback={<ViewSkeleton kind={skeletonKind(tool, view)} />}>
      {tool === 'time' ? (
        <TimeView snapshot={snap.data} section={timeSection} />
      ) : tool === 'goals' ? (
        <GoalsView snapshot={snap.data} areas={areas} areaFilter={areaFilter} goalId={goals?.goalId} riskId={goals?.riskId} onOpenTask={openTask} />
      ) : tool === 'polls' ? (
        <PollsView snapshot={snap.data} areas={areas} areaFilter={areaFilter} pollId={polls?.pollId} />
      ) : tool === 'plans' ? (
        <PlansView snapshot={snap.data} areas={areas} areaFilter={areaFilter} planId={plans?.planId} />
      ) : tool === 'resources' ? (
        <ResourcesView snapshot={snap.data} areas={areas} areaFilter={areaFilter} shiftId={shifts?.shiftId} day={shifts?.day} materialId={shifts?.materialId} onOpenTask={openTask} />
      ) : tool === 'budget' ? (
        <BudgetView snapshot={snap.data} areas={areas} areaFilter={areaFilter} lineId={budget?.lineId} onOpenTask={openTask} />
      ) : tool === 'people' ? (
        <PeopleView snapshot={snap.data} areas={areas} areaFilter={areaFilter} contactId={persons?.contactId} create={persons?.create} onOpenTask={openTask} />
      ) : tool === 'events' ? (
        <EventsView snapshot={snap.data} areas={areas} areaFilter={areaFilter} eventId={events?.eventId} runSheetId={events?.runSheetId} onOpenTask={openTask} />
      ) : tool === 'approvals' ? (
        <RegisterView snapshot={snap.data} filter={register?.filter} decisionId={register?.decisionId} create={register?.create} topicId={register?.topicId} areas={areas} areaFilter={areaFilter} onOpenTask={openTask} />
      ) : tool === 'intake' && intake ? (
        <IntakeView snapshot={snap.data} areas={areas} areaFilter={areaFilter} itemId={intake.itemId} state={intake.state} forms={intake.forms} onOpenTask={openTask} taskOpen={!!taskId} />
      ) : tool === 'journal' ? (
        <Suspense fallback={<ViewSkeleton kind="split" />}><JournalView snapshot={snap.data} areas={areas} areaFilter={areaFilter} meId={me.data?.user.id ?? ''} {...journal} /></Suspense>
      ) : tool === 'talk' && talk ? (
        <Suspense fallback={<ViewSkeleton kind="split" />}>
          <TalkView snapshot={snap.data} areas={areas} areaFilter={areaFilter} meId={me.data?.user.id ?? ''} mode={talk.mode} topicId={talk.topicId} messageId={talk.messageId} startNew={talk.newTopic} onOpenTask={openTask} />
        </Suspense>
      ) : tool === 'docs' ? (
        <Suspense fallback={<ViewSkeleton kind="split" />}>
          <DocsView snapshot={snap.data} areas={areas} areaFilter={areaFilter} pageId={pageId} side={noteSide} onOpenTask={openTask} createNew={newPage} meId={me.data?.user.id ?? ''} meName={me.data?.user.name ?? ''} />
        </Suspense>
      ) : tool === 'files' && files ? (
        <FilesView key={me.data?.user.id ?? ''} meId={me.data?.user.id ?? ''} snapshot={snap.data} areas={areas} areaFilter={areaFilter} folderId={files.folderId} mode={files.mode} fileId={files.fileId} onOpenTask={openTask} />
      ) : tool === 'overview' ? (
        <OverviewView snapshot={snap.data} meId={me.data?.user.id ?? ''} onOpenTask={openTask} onShowActivity={() => setActivity(true)} areas={areas} areaFilter={areaFilter} />
      ) : hasAreas && !lists.length ? (
        // Audit F04: empty area – in each view directly to the first task
        <div className="space-y-4">
          <FirstTask projectId={projectId} areaId={newAreaId(areaFilter)} areas={areas} allLists={allLists} canCreate={rights.manage} />
          {rights.manage && <AddList projectId={projectId} lists={allLists} areaId={newAreaId(areaFilter)} />}
        </div>
      ) : view === 'tabelle' ? (
        <TableView
          key={`${projectId}:${activeList?.id ?? "all"}`}
          preferenceKey={activeList ? `${projectId}:${activeList.id}` : projectId}
          full={full}
          projectId={projectId}
          lists={lists}
          allLists={allLists}
          statuses={statuses}
          members={members}
          labels={labels}
          fields={snap.data.fields.filter(f => !activeList || !f.listIds || f.listIds.includes(activeList.id))}
          listFilter={inView ? [...inView] : null}
          onOpen={openTask}
          meId={me.data?.user.id ?? ''}
          projectKey={snap.data.project.key}
        />
      ) : view === 'abhaengigkeiten' ? (
        <DependencyGraphView projectId={projectId} projectKey={project.key} lists={lists} members={members} focusId={graphFocus} onOpen={openTask} />
      ) : view === 'zeitachse' ? (
        <GanttView projectId={projectId} lists={lists} listFilter={inView ? [...inView] : null} onOpen={openTask} projectKey={snap.data.project.key} />
      ) : view === 'kalender' ? (
        <CalendarView projectId={projectId} lists={lists} listFilter={inView ? [...inView] : null} onOpen={openTask} showEvents={snap.data.project.tools.includes('events')} />
      ) : view === 'board' ? (
        <DisplayScope project={displayForList(snap.data.project, activeList)} view="board">
        <TaskFileDrop projectId={projectId} lists={lists} sections={snap.data.sections} statuses={statuses} members={members} onOpen={openTask}>
        <Board
          project={snap.data.project}
          key={projectId}
          projectId={projectId}
          statuses={statuses}
          lists={lists}
          openTasks={openTasks}
          doneTasks={doneTasks}
          members={members}
          labels={labels}
          filtered={personActive} hasMoreOpen={!!(serverPaged ? orderedOpen : open).hasNextPage} hasMoreDone={!!(serverPaged ? orderedDone : done).hasNextPage}
          onMoreDone={() => void (serverPaged ? orderedDone : done).fetchNextPage()}
          onOpen={openTask}
        />
        </TaskFileDrop>
        {(serverPaged ? orderedOpen : open).hasNextPage && <Button variant="ghost" onClick={()=>void (serverPaged ? orderedOpen : open).fetchNextPage()} busy={(serverPaged ? orderedOpen : open).isFetchingNextPage}>{t('task.more')}</Button>}
        </DisplayScope>
      ) : (
        <DisplayScope project={displayForList(snap.data.project, activeList)} view="list">
        <TaskFileDrop projectId={projectId} lists={lists} sections={snap.data.sections} members={members} onOpen={openTask}>
        <div className="space-y-6">
          {serverPaged && <><p className="text-xs text-zinc-500">{sorted ? t('listSort.hint') : ''}</p>{orderedOpen.isPending && <p role="status">{t('common.loading')}</p>}{orderedOpen.isError && <Notice kind="error">{t('error.generic')}</Notice>}</>}
          <DndContext sensors={sensors} collisionDetection={listAreaCollision} onDragEnd={(e) => { if (!dropTaskInArea(e, openTasks) && !serverOrdered) handleListDragEnd(e, openTasks, snap.data.sections); }}>
            <TaskAreaDropTargets tasks={openTasks} lists={allLists} preview />
            {/* Stage D: first stage only lists with visible lines – 20 list headers including input field cost noticeable on mobile phone */}
            {renderedLists.map((list) => (
              <DisplayScope key={list.id} project={displayForList(snap.data.project, list)} view="list"><ListSection
                projectId={projectId}
                list={list}
                lists={allLists}
                doneCount={personActive ? filteredDoneCounts.get(list.id) ?? 0 : counts.get(list.id)?.doneCount ?? 0}
                totalCount={personActive ? (filteredDoneCounts.get(list.id) ?? 0) + (filteredOpenCounts.get(list.id) ?? 0) : (counts.get(list.id)?.doneCount ?? 0) + (counts.get(list.id)?.openCount ?? 0)}
                sections={sectionsByList.get(list.id) ?? NO_SECTIONS}
                labels={labels}
                showHeading={lists.length > 1 || hasAreas}
                hasAreas={hasAreas}
                tasks={visible.get(list.id) ?? NO_TASKS}
                staged={!full}
                fixedOrder={serverOrdered}
                members={members}
                autoFocus={lists.length === 1 && openTasks.length === 0}
                addingSection={sectionFor === list.id}
                onSectionAddDone={clearSectionFor}
                onOpen={openTask}
              /></DisplayScope>
            ))}
          </DndContext>
          {(serverPaged ? orderedOpen : open).hasNextPage && (
            <Button variant="ghost" onClick={() => void (serverPaged ? orderedOpen : open).fetchNextPage()} busy={(serverPaged ? orderedOpen : open).isFetchingNextPage}>
              {t('task.more')}
            </Button>
          )}
          {rights.manage && <AddList projectId={projectId} lists={allLists} areaId={newAreaId(areaFilter)} onGuide={() => setStructureOpen(true)} />}
          <KeysHint />
          {doneTasks.length > 0 && (
            <div>
              <Button variant="ghost" onClick={() => setShowDone((v) => !v)} aria-expanded={showDone}>
                {showDone ? t('task.hideDone') : t('task.showDone', { n: (serverPaged ? orderedDone : done).hasNextPage ? `${doneTasks.length}+` : doneTasks.length })}
              </Button>
              {showDone && (
                <DndContext sensors={sensors} collisionDetection={listAreaCollision} onDragEnd={event => { dropTaskInArea(event, doneTasks); }}>
                  <TaskAreaDropTargets tasks={doneTasks} lists={allLists} preview />
                  <SortableContext items={doneTasks.map((x) => x.id)}>
                    <DoneRows tasks={doneTasks} members={members} labels={labels} list={lists[0]!} onOpen={openTask} />
                  </SortableContext>
                </DndContext>
              )}
              {showDone && (serverPaged ? orderedDone : done).hasNextPage && (
                <Button variant="ghost" onClick={() => void (serverPaged ? orderedDone : done).fetchNextPage()} busy={(serverPaged ? orderedDone : done).isFetchingNextPage}>
                  {t('task.more')}
                </Button>
              )}
            </div>
          )}
        </div>
        </TaskFileDrop>
        </DisplayScope>
      )}
      </Suspense>
      </div>
      </div>
      {hasAreas && (
        <Suspense fallback={null}>
          <AreaPickerSheet areas={areas} />
        </Suspense>
      )}
      {creatingArea && (
        <Suspense fallback={null}>
          <CreateArea snapshot={snap.data} areas={areas} meId={me.data?.user.id ?? ''} parentId={null} onClose={() => setCreatingArea(false)} />
        </Suspense>
      )}
      {fieldsOpen && (
        <Suspense fallback={null}>
          <FieldsDialog open onClose={() => setFieldsOpen(false)} snapshot={snap.data} listId={activeList?.id} />
        </Suspense>
      )}
      {importTarget?.projectId === projectId && (
        <Suspense fallback={null}>
          <TaskImportDialog target={importTarget} snapshot={snap.data} guest={rights.guest} />
        </Suspense>
      )}
      {workspaceMoveOpen && <Suspense fallback={null}><MoveProjectSheet projectId={projectId} sourceId={snap.data.project.workspaceId} onClose={() => setWorkspaceMoveOpen(false)} /></Suspense>}
      {trashOpen && (
        <Suspense fallback={null}>
          <TrashDialog project={snap.data.project} onClose={() => setTrashOpen(false)} />
        </Suspense>
      )}
      {archiveOpen && (
        <Suspense fallback={null}>
          <ArchiveDialog project={snap.data.project} onClose={() => setArchiveOpen(false)} />
        </Suspense>
      )}
      {autoOpen && (
        <Suspense fallback={null}>
          <AutomationsSheet snapshot={snap.data} initialListId={activeList?.id ?? (lists.length === 1 ? lists[0]?.id : undefined)} onClose={() => setAutoOpen(false)} />
        </Suspense>
      )}
      {agentsOpen && <Suspense fallback={null}><ProjectAgents key={projectId} projectId={projectId} onClose={()=>setAgentsOpen(false)} openTask={id=>{setAgentsOpen(false);openTask(id,'details')}}/></Suspense>}
      {aiOpen && ai.data?.enabled && (
        <Suspense fallback={null}>
          <AiSheet projectId={projectId} status={ai.data} canCreate={rights.edit && !rights.guest} project={snap.data?.project ?? null} onClose={() => setAiOpen(false)} />
        </Suspense>
      )}
      {hooksOpen && (
        <Suspense fallback={null}>
          <WebhooksSheet projectId={projectId} onClose={() => setHooksOpen(false)} members={snap.data?.members ?? []} />
        </Suspense>
      )}
      {reportOpen && (
        <Suspense fallback={null}>
          <ReportSheet projectId={projectId} onClose={() => setReportOpen(false)} ai={!!ai.data?.enabled} project={snap.data?.project ?? null} />
        </Suspense>
      )}
      {planOpen && (
        <Suspense fallback={null}>
          <PlanDialog projectId={projectId} workspaceId={snap.data.project.workspaceId} members={snap.data.members} onClose={() => setPlanOpen(false)} />
        </Suspense>
      )}
      {dupOpen && (
        <Suspense fallback={null}>
          <DuplicateDialog open onClose={() => setDupOpen(false)} projectId={projectId} workspaceId={project.workspaceId} name={project.name} />
        </Suspense>
      )}
      {helpOpen && (
        <Suspense fallback={null}>
          <HelpSheet
            view={helpView}
            onClose={() => {
              setHelpOpen(false);
              void setHintState(`intro:${helpView}`, 'done').catch(() => {});
            }}
          />
        </Suspense>
      )}
      {structureOpen && (
        <Suspense fallback={null}>
          <StructureGuide
            open
            onClose={() => setStructureOpen(false)}
            snapshot={snap.data}
            lists={allLists}
            onSection={() => {
              if (view !== 'liste') setView('liste');
              const first = lists[0] ?? allLists[0];
              if (first) setTimeout(() => setSectionFor(first.id), 50);
            }}
            onList={() => {
              if (view !== 'liste') setView('liste');
              setTimeout(() => document.querySelector<HTMLButtonElement>('main button[data-add-list]')?.click(), 80);
            }}
            onArea={project.role === 'lead' ? () => setCreatingArea(true) : null}
          />
        </Suspense>
      )}
      {(taskId || pageId || files?.fileId || files?.folderId || talk?.topicId || journal?.entryId || events?.eventId || persons?.contactId || intake?.itemId || register?.decisionId || goals?.goalId || goals?.riskId || budget?.lineId || shifts?.shiftId) && <Suspense fallback={null}><ContentLocation projectId={projectId} tool={tool} ids={{task:taskId,page:pageId,file:files?.fileId,folder:files?.folderId ?? undefined,topic:talk?.topicId,journal:journal?.entryId,event:events?.eventId,contact:persons?.contactId,intake:intake?.itemId,decision:register?.decisionId,goal:goals?.goalId,risk:goals?.riskId,budget:budget?.lineId,shift:shifts?.shiftId}} onLocate={hit=>{if(!matchArea(hit.areaId))setAreaFilter(projectId,hit.areaId ?? 'allgemein');if(tool==='tasks' && hit.kind==='task' && hit.containerId && chosenList && chosenList!==hit.containerId){setChosenList(hit.containerId);storage.set(`werft.list.${projectId}`,hit.containerId);}}}/></Suspense>}
      {(toolsOpen || settingsOpen) && (
        <Suspense fallback={null}>
          <ToolsDialog open={toolsOpen && canManageTools} onClose={() => setToolsOpen(false)} snapshot={snap.data} />
          <ProjectSettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} snapshot={snap.data} />
        </Suspense>
      )}
      {tool === 'tasks' && (view === 'liste' || view === 'board') && !rights.guest && (selectionSize > 0 || selectionMode) && (
        <Suspense fallback={null}>
          <SelectionBar tasks={selectable} members={members} labels={labels} lists={lists} />
        </Suspense>
      )}
      <RetainSelection tasks={selectable} />
      {/*
       * R4 verification: Incorporate details only from the first open task (otherwise the chunk loads at start);
       * after that they remain integrated so that the closing is animated
       */}
      {detailUsed && (
        <Suspense fallback={null}>
          <TaskDetail tab={taskTab} onTabChange={setTaskTab} projectId={projectId} taskId={taskId} snapshot={{ ...snap.data, lists: allLists }} onClose={closeTask} onOpenTask={openTask} />
        </Suspense>
      )}
      {journalCapture?.projectId === projectId && <Suspense fallback={null}><JournalForm key={`${journalCapture.kind}:${journalCapture.id}:${journalCapture.draftId ?? ""}`} p={{ snapshot: snap.data, areas, areaFilter, meId: me.data?.user.id ?? '', source: `${journalCapture.kind}:${journalCapture.id}` }} sourceContext={journalCapture} onClose={() => captureJournal(null)} onSaved={() => { captureJournal(null); toast(t('journal.saved')); }} /></Suspense>}
      {labelsOpen && (
        <Suspense fallback={null}>
          <LabelsDialog open onClose={() => setLabelsOpen(false)} projectId={projectId} labels={labels} />
        </Suspense>
      )}
      <Sheet open={activity} onClose={() => setActivity(false)} title={t('activity.title')}>
        {activity && (
          <Suspense fallback={null}>
          <ActivityList
            projectId={projectId}
            members={members}
            onOpenTask={(id) => {
              setActivity(false);
              openTask(id);
            }}
          />
          </Suspense>
        )}
      </Sheet>
      {people && (
        <Suspense fallback={null}>
          <MembersDialog open onClose={() => setPeople(false)} snapshot={snap.data} request={typeof people === 'object' ? people : undefined} />
        </Suspense>
      )}
      {sharingOpen && (
        <Suspense fallback={null}>
          <ShareStart
            project={snap.data.project}
            onClose={() => setSharingOpen(false)}
            onPeople={(focus) => {
              setSharingOpen(false);
              setPeople({ projectId, focus });
            }}
          />
        </Suspense>
      )}
      {exportOpen && <Suspense fallback={null}><ExportSheet project={project.name} onClose={() => openViewExport(false)} /></Suspense>}
    </Shell></TaskAreaDropProvider>
    </CardFieldsContext.Provider></AreaOriginContext.Provider></RightsProvider></StatusContext.Provider>
  );
}

/** Switch List/Board – both show the same tasks; the URL ()`?ansicht=board`is divisible */
/** W03/W04: effective presentation (project specification, personal, preview) for list or board */
function DisplayScope({ project, view, children }: { project: ProjectDto; view: 'list' | 'board'; children: ReactNode }) {
  const d = useDisplay(project, view as 'list');
  const shown = useMemo(() => (view === 'board' ? shownOfBoard(d.value as unknown as BoardDisplay) : shownOfList(d.value)), [d.value, view]);
  return <DisplayContext.Provider value={shown}>{children}</DisplayContext.Provider>;
}

/**
 * 0.150 (ADR 0152): Tasks tool menu – same group ordering as everywhere: working (select, import), setting up
 * (links, sections, labels, fields).
 */
function TasksToolMenu(p: TasksToolProps) {
  return (
    <Menu label={t('tasks.toolMenu')} trigger={<Wrench className="size-4" aria-hidden />}>
      {() => (
        <Suspense fallback={<p className="px-3 py-2 text-sm text-zinc-500">{t('common.loading')}</p>}>
          <TasksToolItems {...p} />
        </Suspense>
      )}
    </Menu>
  );
}

/** “Representation” – marked when personalized; the control panel loads only when opened */
/** U02: explicit entry “Select tasks” – even without list header (a list) and on mobile */
function SelectModeButton({ on }: { on: boolean }) {
  return (
    <button
      type="button"
      onClick={() => (on ? selection.clear() : selection.enter())}
      aria-pressed={on}
      aria-label={t('select.enter')}
      title={t('select.enter')}
      data-select-mode=""
      className={`grid size-11 shrink-0 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800 ${on ? 'bg-[var(--color-accent)]/10 text-[var(--color-accent-text)]' : 'text-zinc-600 dark:text-zinc-400'}`}
    >
      <ListChecks className="size-4" aria-hidden />
    </button>
  );
}

function DisplayButton({ project, list, view }: { project: ProjectDto; list?: TaskListDto; view: 'list' | 'board' }) {
  const [open, setOpen] = useState(false);
  const d = useDisplay(displayForList(project, list), view as 'list');
  const label = d.personal ? t('display.buttonPersonal') : t('display.button');
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      label={t('display.button')}
      anchor={
        <button type="button" onClick={() => setOpen(true)} aria-label={label} title={label} data-display-button="" className="relative grid size-11 shrink-0 place-items-center rounded-lg text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800">
          <SlidersHorizontal className="size-4" aria-hidden />
          {d.personal && <span aria-hidden className="absolute top-2 right-2 size-1.5 rounded-full bg-[var(--color-accent)]" />}
        </button>
      }
    >
      {open && (
        <Suspense fallback={<p className="p-1 text-zinc-500">{t('common.loading')}</p>}>
          <DisplayPanel project={project} list={list} view={view} onDone={() => setOpen(false)} />
        </Suspense>
      )}
    </Popover>
  );
}

/** ADR 0132: Task views about the common change of view – real addresses ()`?ansicht=`, hence links */
function TaskViewSwitch({ projectId, view, onChange, tableFiltered }: { projectId: string; view: View; onChange: (v: View) => void; tableFiltered?: boolean }) {
  const href = (v: View) => `/p/${projectId}${v === 'liste' ? '' : `?ansicht=${v}`}`;
  return (
    <SharedViewSwitch
      mobileIcons
      semantics="nav"
      label={t('view.label')}
      value={view}
      onChange={onChange}
      data-task-views=""
      items={[
        { id: 'liste' as View, label: t('view.list'), icon: <List className="size-4" aria-hidden />, href: href('liste') },
        { id: 'board' as View, label: t('view.board'), icon: <Columns3 className="size-4" aria-hidden />, href: href('board') },
        // Audit F16: the table has its own filters – visible even if you are somewhere else
        { id: 'tabelle' as View, label: t('view.table'), icon: <Rows3 className="size-4" aria-hidden />, href: href('tabelle'), marker: tableFiltered ? t('view.filterActive') : undefined },
        { id: 'kalender' as View, label: t('view.calendar'), icon: <CalendarDays className="size-4" aria-hidden />, href: href('kalender') },
        { id: 'zeitachse' as View, label: t('view.timeline'), icon: <GanttChart className="size-4" aria-hidden />, href: href('zeitachse') },
        { id: 'abhaengigkeiten' as View, label: t('view.dependencies'), icon: <Workflow className="size-4" aria-hidden />, href: href('abhaengigkeiten') },
      ]}
    />
  );
}

const HELP_OF_TOOL: Record<Exclude<Tool, 'tasks'>, HelpView> = { journal: 'journal', overview: 'uebersicht', docs: 'notizen', files: 'dateien', talk: 'gespraeche', intake: 'eingang', approvals: 'freigaben', events: 'termine', people: 'personen', budget: 'budget', resources: 'einsaetze', goals: 'ziele', time: 'zeit', polls: 'abstimmungen', plans: 'plaene' };

/**
 * AF10: “What can I do here?” – a quiet button in the project header (on the phone only in the project menu).
 * when you visit a view for the first time, it carries a small dot (once per person and view until the help has
 * been opened); it does not open anything by itself.
 */
function HelpButton({ view, onOpen }: { view: HelpView; onOpen: () => void }) {
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    let live = true;
    setFresh(false);
    void hintStates().then((s) => live && setFresh(s.tips && !s.states[`intro:${view}`]));
    return () => {
      live = false;
    };
  }, [view]);
  return (
    <button
      type="button"
      onClick={() => {
        setFresh(false);
        onOpen();
      }}
      aria-label={fresh ? `${t('help.button')} – ${t('help.new')}` : t('help.button')}
      title={fresh ? t('help.new') : t('help.button')}
      data-help-new={fresh || undefined}
      className="relative hidden size-9 items-center justify-center rounded-lg text-zinc-500 sm:inline-flex hover:bg-zinc-100 hover:text-zinc-800 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
    >
      <CircleHelp className="size-5" aria-hidden />
      {fresh && <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-[var(--color-accent)]" aria-hidden />}
    </button>
  );
}

/** “Add list” – inconspicuous under the lists (service contract “second list”) */
function AddList({ projectId, lists, areaId, onGuide }: { projectId: string; lists: ReturnType<typeof applyListOverlays>; areaId: string | null; onGuide?: () => void }) {
  const [adding, setAdding] = useState(false);
  if (adding) return <Suspense fallback={null}><AddListForm projectId={projectId} lists={lists} areaId={areaId} onGuide={onGuide} setAdding={setAdding}/></Suspense>;
  return (
    <Button variant="ghost" data-add-list="" onClick={() => setAdding(true)} className="text-zinc-500">
      <Plus className="size-4" aria-hidden /> {t('list.add')}
    </Button>
  );
}

/**
 * Display = server status + open changes from the outgoing basket (even after reloading). What is done or
 * reopened by an open change immediately changes the section.
 */
function withPending(open: TaskDto[], done: TaskDto[], pending: OutboxEntry[], confirmed?: TaskDto[], includeChildren = false) {
  if (!pending.length && !confirmed) return { openTasks: open, doneTasks: done };
  const doneIds = new Set(done.map((x) => x.id));
  // Only responsibility filters show matching children as individual rows.
  const openIds = new Set(open.map((o) => o.id));
  // Paged views refetch after a live event; confirmed replies must remain visible after their overlay disappears.
  const latest = new Map(confirmed?.map(x => [x.id, x]));
  const all = applyOverlays([...open, ...done.filter((x) => !openIds.has(x.id))].map(x => { const newer=latest.get(x.id); return newer && newer.version>x.version ? newer : x; }), pending).filter((x) => includeChildren || !x.parentId);
  const openTasks = all.filter((x) => !x.completedAt).sort(compareTasks);
  // Done: Order of the server; freshly done above
  const order = new Map(done.map((x, i) => [x.id, i]));
  const doneTasks = all
    .filter((x) => x.completedAt)
    .sort((a, b) => (doneIds.has(a.id) ? (order.get(a.id) ?? 0) : -1) - (doneIds.has(b.id) ? (order.get(b.id) ?? 0) : -1));
  return { openTasks, doneTasks };
}

/* ---------- 0.158 (ADR 0164): Scroll position per work location ---------- */
const scrollMemory = new Map<string, number>();
function useScrollMemory(key: string, ready: boolean) {
  const current = useRef(key);
  current.current = key;
  useEffect(() => {
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => scrollMemory.set(current.current, window.scrollY));
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => (window.removeEventListener('scroll', onScroll), cancelAnimationFrame(raf));
  }, []);
  useLayoutEffect(() => {
    if (!ready) return;
    const y = scrollMemory.get(key);
    if (y == null) return;
    // after resetting by the router (next frame) take the noted position again
    const raf = requestAnimationFrame(() => window.scrollTo({ top: y }));
    return () => cancelAnimationFrame(raf);
  }, [key, ready]);
}

/* ---------- 0.157 (ADR 0163): persistent frame on first call ---------- */

/** Project name from the project cards of the lobby (if already loaded) – the head is immediately */
function cachedProjectCard(projectId: string): { name: string; color: string | null; workspaceId?:string } | null {
  for (const [, data] of queryClient.getQueriesData<{ items: { id: string; name: string; color: string | null; workspaceId?:string }[] }>({ queryKey: ['ws'] })) {
    const hit = data?.items?.find?.((p) => p.id === projectId);
    if (hit) return hit;
  }
  return null;
}

export function skeletonKind(tool: Tool, view: View): SkeletonKind {
  if (tool === 'tasks') return view === 'board' ? 'board' : view === 'tabelle' ? 'table' : view === 'kalender' ? 'calendar' : 'list';
  if (tool === 'overview') return 'overview';
  if (tool === 'files') return 'list';
  if (tool === 'docs' || tool === 'talk' || tool === 'intake') return 'split';
  if (tool === 'budget' || tool === 'time') return 'table';
  return 'cards';
}

/** Tool strip and work surface in their dimensions, as long as project status or goal still load */
function ProjectSkeleton({ tool, view }: { tool: Tool; view: View }) {
  return (
    <>
      {/* The project strip only reserves the tool navigation; task control belongs in the content. */}
      <div aria-hidden className="project-tools mb-6 flex min-h-14 flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-zinc-200 bg-zinc-100/80 p-1 dark:border-zinc-700 dark:bg-zinc-900">
        {['w-24', 'w-20', 'w-16', 'w-20'].map((w, i) => (
          <SkeletonBar key={i} className={`h-8 ${w}`} />
        ))}
      </div>
      <div className={`project-workspace ${tool === 'overview' ? '' : 'work-surface'}`} data-project-tool={tool}>
        {tool === 'tasks' && <div className="mb-4 flex min-h-11 items-center justify-between gap-3" aria-hidden><SkeletonBar className="h-8 w-32" /><SkeletonBar className="h-8 w-48 max-w-[50%]" /></div>}
        <ViewSkeleton kind={skeletonKind(tool, view)} />
      </div>
    </>
  );
}

/** Area bar loads separately: mobile the height of the selection, on the computer reserve the column */
function AreaBarSkeleton() {
  return (
    <>
      <div aria-hidden className="mb-3 flex h-11 items-center gap-2 lg:hidden">
        <SkeletonBar className="size-4" />
        <SkeletonBar className="h-11 flex-1" />
      </div>
      <div aria-hidden className="hidden lg:block" />
    </>
  );
}

function flatten(d: InfiniteData<TaskPageDto, unknown> | undefined): TaskDto[] {
  return d ? d.pages.flatMap((p) => p.items) : [];
}

/** Done: fixed order (last done above), enter opens details; lines as in the list */
/** Selected ones that are no longer visible (done, deleted, moved) are excluded from the selection */
function RetainSelection({ tasks }: { tasks: TaskDto[] }) {
  useEffect(() => {
    if (selection.size) selection.retain(new Set(tasks.map((x) => x.id)));
  }, [tasks]);
  return null;
}



const NO_TASKS: TaskDto[] = [];
const NO_SECTIONS: SectionDto[] = [];

/**
 * Tasks per list of stable arrays: if the content of a list remains the same, the array remains the same – so
 * `memo` only redraws the list in which something has changed (P5 measurement).
 */
class StableGroups {
  private prev = new Map<string, TaskDto[]>();
  update(tasks: TaskDto[]): Map<string, TaskDto[]> {
    const next = new Map<string, TaskDto[]>();
    for (const x of tasks) (next.get(x.listId) ?? next.set(x.listId, []).get(x.listId)!).push(x);
    for (const [id, arr] of next) {
      const old = this.prev.get(id);
      if (old && old.length === arr.length && old.every((x, i) => x === arr[i])) next.set(id, old);
    }
    this.prev = next;
    return next;
  }
}

/** Lists without counters, same array as long as the structure (name, order, version) does not change */
class StableLists {
  private prev: TaskListDto[] = [];
  private key = '';
  update(lists: TaskListDto[]): TaskListDto[] {
    const key = lists.map((l) => `${l.id}|${l.name}|${l.position}|${l.version}|${l.areaId}|${l.ownWorkflow}|${l.color}|${l.icon}`).join('\n');
    if (key !== this.key) {
      this.key = key;
      this.prev = lists.map(({ openCount: _o, doneCount: _d, ...l }) => l);
    }
    return this.prev;
  }
}

/**
 * Stage D (performance on mobile phone): first only as many lines as fit in the screen (+ buffer), at most 40 –
 * the rest follows interruptible. On mobile phone (≈ 18 lines instead of 40), this halves the work to the first
 * visible line.
 */
const firstRowCount = () => Math.min(40, Math.ceil(viewportHeight() / 44) + 6);
const NO_AREAS: AreaDto[] = [];

/** The first n lines of all lists in their order */
function firstRows(byList: Map<string, TaskDto[]>, lists: TaskListDto[], n: number): Map<string, TaskDto[]> {
  const out = new Map<string, TaskDto[]>();
  let left = n;
  for (const l of lists) {
    const all = byList.get(l.id) ?? NO_TASKS;
    out.set(l.id, left >= all.length ? all : all.slice(0, Math.max(0, left)));
    left -= all.length;
  }
  return out;
}

/**
 * Audit 0.36 F05: Keyboard helper exactly once per view (not under each list) and folded. for screen readers,
 * the same text describes all lists ()`aria-describedby="task-keys"`Only invisible on the pure touch device.
 */
function KeysHint() {
  const [open, setOpen] = useState(false);
  if (touchOnly())
    return (
      <p id="task-keys" className="sr-only">
        {t('task.keys')}
      </p>
    );
  return (
    <div className="text-xs text-zinc-500">
      <button type="button" aria-expanded={open} aria-controls="task-keys" onClick={() => setOpen((v) => !v)} className="inline-flex min-h-11 items-center gap-2 rounded-lg px-2 hover:text-zinc-700 dark:hover:text-zinc-300">
        <Keyboard className="size-4" aria-hidden /> {t('keys.title')}
      </button>
      <p id="task-keys" className={open ? 'px-2 pb-2' : 'sr-only'}>
        {t('task.keys')}{' '}
        {open && (
          <button type="button" onClick={openShortcuts} className="underline underline-offset-2 hover:text-zinc-700 dark:hover:text-zinc-300">
            {t('keys.all')}
          </button>
        )}
      </p>
    </div>
  );
}

/** F01: visible way back after jumping into another tool (“Back to Note”) */
function ReturnChip({ projectId }: { projectId: string }) {
  const navigate = useNavigate();
  const href = useRouterState({ select: (s) => s.location.href });
  const back = useReturn(projectId, href);
  // Already arrived via browser back: Entry done
  useEffect(() => {
    dropArrived(projectId, href);
  }, [projectId, href]);
  if (!back) return null;
  return (
    <div className="mb-2" data-return="">
      <button
        type="button"
        onClick={() => {
          dropReturn(back.href);
          void navigate({ href: back.href });
        }}
        className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-sm font-medium text-[var(--color-accent-text)] hover:bg-zinc-100 dark:hover:bg-zinc-800"
      >
        <ArrowLeft className="size-4" aria-hidden /> {t(`back.${back.kind}`)}
      </button>
    </div>
  );
}
