import { ScheduleImpacts, type SchedulePreview } from './ScheduleImpacts.js';
import { loadedPanels } from '../../platform/loadedPanels.js';
import { useBottomBar } from '../../platform/bottomBars.js';
import { TaskAgents } from './TaskAgents.js';
import { ContentGroup } from '../../ui/ContentGroup.js';
import { JournalCapture } from '../journal/JournalCapture.js';
import '../../i18n/deLazy.js';
import { usePeopleAllowed } from '../../platform/queries.js';
import { TaskRunButtons } from '../automations/RunButton.js';
import { touchRecent } from '../../platform/recent.js';
import { lazy, Suspense, useEffect, useLayoutEffect, useId, useRef, useState, type DragEvent, type ReactNode, type RefObject } from 'react';
import { TASK_DETAIL_TABS, type TaskDetailTab } from './detailTabs.js';
import { DockStepper } from './DockStepper.js';
import { DetailModeToggle, useDetailFull } from '../../ui/detailMode.js';
import { useMedia } from '../../ui/useMedia.js';
import { useQuery } from '@tanstack/react-query';
import { accentStyle } from '../../platform/branding.js';
import { AlertTriangle, BadgeCheck, CalendarDays, Clock, Diamond, FileText, History, Hourglass, ListChecks, MessageSquare, MoreHorizontal, Palette, Paperclip, SlidersHorizontal, Tag, Users } from 'lucide-react';
import { mayShare, ShareDialog } from '../share/ShareDialog.js';
import { ApprovalPanel } from '../approvals/ApprovalPanel.js';
import { upload, useUploads } from '../../platform/uploads.js';
import { ActivityList, Attachments, Comments } from './Collab.js';
import { setFollow } from './collabActions.js';
import { ReminderButton } from '../inbox/Reminder.js';
import { Dependencies } from './Dependencies.js';
import { BindingNote } from './BindingNote.js';
import { taskKey } from '../../platform/taskKeys.js';
import { nameOr } from '../../platform/names.js';
import { toast } from '../../platform/toast.js';
import type { BrandingDto, ProjectSnapshotDto, TaskDto } from '@werft/contracts';
import { TASK_TITLE_MAX } from '@werft/domain';
import { RepeatField } from './RepeatField.js';
import { openTaskAreaMove } from './taskAreaMove.js';
import { repeatText } from './repeat.js';
import { t } from '../../i18n/index.js';
import { useRights } from '../../platform/rights.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { drafts } from '../../platform/drafts.js';
import { overlayTask, useOutboxEntries } from '../../platform/outbox.js';
import { dismissOp, setOp } from '../../platform/saveStatus.js';
import { SaveStatus } from '../../ui/SaveStatus.js';
import { DetailSection, focusSection } from '../../ui/DetailSection.js';
import { Menu, MenuGroups, MenuItem } from '../../ui/Menu.js';
import { fieldLabel, useTransitions } from './transitions.js';
import { queryClient, useApprovals, useConfig, useFollow, useTask, useTaskFiles } from '../../platform/queries.js';
import { outbox } from '../../platform/sync.js';
import { upsertTask } from '../../platform/realtime.js';
import { classifyStatus, SerialSaver, type SerialState } from '../../platform/serialSave.js';
import { Sheet, useSheetDocked } from '../../ui/Sheet.js';
import { LoadError, ViewSkeleton } from '../../ui/Skeleton.js';
import { Button, Input, Notice, Select } from '../../ui/ui.js';
import { listName } from './structureActions.js';
import { AreaPath } from '../areas/areaOrigin.js';
import { archiveTask, moveTask, sendWithRetry, updateTask } from './taskActions.js';
import { crossingOk } from '../areas/privateCrossing.js';
import { openNextStep } from './nextStep.js';
import { PRIORITIES } from '@werft/domain';
import { Link2, ListPlus, Plus, Sparkles } from 'lucide-react';
import { ViewersNotice } from './Presence.js';
import { setTaskPinned } from './projectActions.js';
import { TaskFeedback, TaskFiles } from '../files/TaskFiles.js';
import { TaskTime } from '../time/TaskTime.js';
import { TaskEffort, useTaskEffort } from '../capacity/TaskEffort.js';
import { TaskJira, useTaskJira } from '../jira/TaskJira.js';
import { TaskAiSummary } from '../ai/TaskAiSummary.js';
import { useAiStatus } from '../ai/useAi.js';
// ADR 0116: Costs only for budget-eligible, separately loaded (budget part)
const DescriptionField = lazy(() => import('./DescriptionField.js'));
const TaskCosts = lazy(() => import('../budget/TaskCosts.js').then((m) => ({ default: m.TaskCosts })));
import { Popover } from '../../ui/Popover.js';
import { LabelChip, priorityName } from './Labels.js';
import { LabelPicker } from './PickerPanels.js';
import { TaskFields } from './Fields.js';
import { TaskGuests } from './Guests.js';
import { ChecklistSection, ParentLink, SubtaskSection } from './Subtasks.js';
import { TaskWorkState } from './TaskWorkState.js';
import { TaskDesign } from './TaskDesign.js';
import { Linked, useLinkedItems, isDependencyLink } from './Linked.js';
import { copyText } from '../../platform/clipboard.js';
const Participants = lazy(() => import('../people/Participants.js').then((m) => ({ default: m.Participants })));

/**
 * Task details (shared URL) `?aufgabe=<id>`Sidebars briefing ADR 0175: - fixed head: title, object-related
 * memory status, task menu, closing; among them the work status (completed, status, responsible, deadline) -
 * standing on the desktop, on the mobile phone it scrolls with (limited fixed height); - Overview: description
 * → subtasks / checklist → material and contexts → approval and next step; - Details: classification → planning
 * → dependencies → participants → effort and costs → Other properties; - Comments, history, last design (purely
 * visual, does not interrupt the technical details anymore)`DetailSection`; empty sections are not set up –
 * they come via “Add”; each item has exactly one processing location.
 */
export function TaskDetail({
  projectId,
  taskId,
  tab,
  onTabChange,
  snapshot,
  onClose,
  onOpenTask,
  headExtra,
}: {
  projectId: string;
  taskId: string | undefined;
  tab: TaskDetailTab;
  onTabChange: (tab: TaskDetailTab) => void;
  snapshot: ProjectSnapshotDto;
  onClose: () => void;
  onOpenTask: (id: string) => void;
  /** 0.204.0/0.205.0: outside the project (My day) – additional buttons in the head (scrolling, “Opening in the project”) */
  headExtra?: ReactNode;
}) {
  const q = useTask(projectId, taskId);
  const tabsId = useId();
  const full = useDetailFull('task');
  const config = useConfig();
  const appearance = useQuery({ queryKey: ['appearance', `/api/appearance/project/${projectId}`], queryFn: () => api.get<BrandingDto>(`/api/appearance/project/${projectId}`), enabled: !!taskId });
  const color = appearance.data?.effective.color ?? snapshot.project.color ?? config.data?.color;
  // Open changes from the starting basket also apply here (e.g. after reloading without connection)
  const task = overlayTask(q.data, useOutboxEntries(outbox, projectId));
  if (task) snapshot = { ...snapshot, statuses: snapshot.statuses.filter(s => (s.listId ?? null) === (snapshot.lists.find(l => l.id === task.listId)?.ownWorkflow ? task.listId : null)) };
  // AF14: expressly open – remember for “Continuing work” (with area, e.g. comments)
  const loaded = !!q.data;
  useEffect(() => {
    if (taskId && loaded) touchRecent('task', taskId, tab === 'uebersicht' ? null : tab);
  }, [taskId, loaded, tab]);
  /** Note → Section: Change tabs, then focus the section */
  const goTo = (target: TaskDetailTab, section?: string) => {
    onTabChange(target);
    if (section) focusSection(`${tabsId}-sec-${section}`);
  };
  return (
    <Sheet
      open={!!taskId}
      onClose={onClose}
      title={t('task.details')}
      wide
      tinted
      dock
      full={full}
      modeToggle={<DetailModeToggle kind="task" />}
      header={task ? <TaskHead key={task.id} task={task} snapshot={snapshot} onClose={onClose} onOpenTask={onOpenTask} goTo={goTo} extra={headExtra ?? <DockStepper taskId={taskId} onOpen={onOpenTask} force={full} />} /> : undefined}
      navigation={full ? undefined : <TaskNavigation tabsId={tabsId} tab={tab} onTabChange={onTabChange} color={color} commentCount={task?.commentCount ?? 0} />}
    >
      {q.error instanceof ApiError && q.error.status === 404 ? (
        <Notice kind="error">{t('task.notFound')}</Notice>
      ) : !task ? (
        <ViewSkeleton kind="list" />
      ) : (
        <DetailBody tabsId={tabsId} color={color} tab={tab} goTo={goTo} key={`${task.id}:${full ? 'full' : 'sheet'}`} task={task} snapshot={snapshot} onOpenTask={onOpenTask} full={full} onTabChange={onTabChange} />
      )}
    </Sheet>
  );
}

const TAB_ICONS = { uebersicht: FileText, details: SlidersHorizontal, kommentare: MessageSquare, verlauf: History, gestaltung: Palette };

/**
 * As with Kaba: small area bar next to the contents, on the mobile phone below. Five areas: on the mobile phone
 * icon with short lettering in a row (each ≥ 44 px wide, lettering shortened, full name as accessible
 * designation).
 */
function TaskNavigation({ tabsId, tab, onTabChange, color, commentCount }: { tabsId: string; tab: TaskDetailTab; onTabChange: (tab: TaskDetailTab) => void; color?: string | null; commentCount: number }) {
  const bar = useRef<HTMLDivElement>(null);
  const [vertical, setVertical] = useState(() => window.matchMedia('(min-width: 640px)').matches);
  useBottomBar(bar, !vertical);
  useEffect(() => {
    const media = window.matchMedia('(min-width: 640px)');
    const update = () => setVertical(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return (
    <div ref={bar} role="tablist" aria-label={t('detail.tabs')} aria-orientation={vertical ? 'vertical' : 'horizontal'} style={accentStyle(color)}
      className="grid grid-cols-[1fr_1fr_auto_1fr_1fr] gap-0.5 p-1 sm:flex sm:flex-col sm:gap-1"
      onKeyDown={(e) => {
        const index = TASK_DETAIL_TABS.indexOf(tab);
        const forward = vertical ? 'ArrowDown' : 'ArrowRight';
        const back = vertical ? 'ArrowUp' : 'ArrowLeft';
        const next = e.key === forward ? (index + 1) % TASK_DETAIL_TABS.length : e.key === back ? (index + TASK_DETAIL_TABS.length - 1) % TASK_DETAIL_TABS.length : e.key === 'Home' ? 0 : e.key === 'End' ? TASK_DETAIL_TABS.length - 1 : -1;
        if (next < 0) return;
        e.preventDefault();
        onTabChange(TASK_DETAIL_TABS[next]!);
        e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
      }}>
      {TASK_DETAIL_TABS.map((id) => {
        const Icon = TAB_ICONS[id];
        return (
          <button key={id} id={`${tabsId}-${id}`} type="button" role="tab" aria-selected={tab === id} aria-controls={`${tabsId}-${id}-panel`} tabIndex={tab === id ? 0 : -1}
            aria-label={id === 'kommentare' && commentCount > 0 ? `${t(`detail.tab.${id}`)} (${commentCount})` : t(`detail.tab.${id}`)}
            onClick={() => onTabChange(id)} className={`relative flex min-h-14 min-w-0 flex-col items-center justify-center gap-1 rounded-lg px-0.5 py-2 text-[11px] text-zinc-600 hover:bg-zinc-200/60 aria-selected:bg-[var(--color-accent)]/10 aria-selected:font-semibold aria-selected:text-[var(--color-accent-text)] dark:text-zinc-400 dark:hover:bg-zinc-800 ${id === 'gestaltung' ? 'sm:mt-auto' : ''}`}>
            <span className="relative"><Icon className="size-5" aria-hidden />
              {id === 'kommentare' && commentCount > 0 && <span aria-hidden className="absolute -top-2 -right-3 rounded-full bg-zinc-200 px-1 text-[10px] leading-4 dark:bg-zinc-700">{commentCount > 99 ? '99+' : commentCount}</span>}
            </span>
            <span aria-hidden className="max-w-full truncate">{t(`detail.tab.${id}`)}</span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * Fixed head: Title (an edit location), storage status of your own changes to this task, and the task menu
 * (Open · Organize · Collaborate · Remove; Delete Last and Separately).
 */
function TaskHead({ task, snapshot, onClose, onOpenTask, goTo, extra }: { task: TaskDto; snapshot: ProjectSnapshotDto; onClose: () => void; onOpenTask: (id: string) => void; goTo: (tab: TaskDetailTab, section?: string) => void; extra?: ReactNode }) {
  const rights = useRights();
  // ADR 0360: in the full screen, the title remains in legible width (does not exceed the characteristics)
  const sheetFull = useSheetDocked().full;
  const [sharing, setSharing] = useState(false);
  const follow = useFollow(task.projectId, task.id);
  const key = task.number ? taskKey(snapshot.project.key, task.number) : null;
  const copyLink = () => {
    if (!key) return;
    const url = `${location.origin}/a/${key}`;
    void copyText(url).then((ok) => toast(ok ? t('key.copied', { key }) : url));
  };
  return (
    // On phones the key, save state and menu share one row below the title.
    // On wider screens they stay next to the title when space allows.
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0 sm:py-1" data-task-head="">
      <fieldset disabled={!rights.edit} className={`min-w-0 grow basis-full sm:basis-48 ${sheetFull ? 'max-w-3xl' : ''}`}>
        <TitleField key={task.id} task={task} />
      </fieldset>
      {/* ADR 0232: full range path of the list – own line under title and menu */}
      <AreaPath areaId={snapshot.lists.find((l) => l.id === task.listId)?.areaId ?? null} className="order-last basis-full pb-1" />
      <div className="ms-auto flex min-w-0 items-center gap-1 sm:shrink-0 max-sm:w-full">
        <div className="flex min-w-0 items-center gap-x-2 leading-tight max-sm:me-auto sm:flex-col sm:items-start sm:justify-center">
          {key && <span className="shrink-0 font-mono text-xs text-zinc-500" data-task-key="">{key}</span>}
          <SaveStatus dense contentKey={`task:${task.id}`} onReview={() => goTo('details')} />
        </div>
        {extra}
        {!task.id.startsWith('tmp-') && (
          <Menu label={t('task.menu', { title: task.title })} trigger={<MoreHorizontal className="size-5" aria-hidden />}>
            {() => (
              <MenuGroups
                groups={[
                  {
                    key: 'open',
                    items: rights.edit && !task.completedAt && (
                      <MenuItem onSelect={() => setTimeout(() => openNextStep(task, (x) => onOpenTask(x.id)), 0)} data-next-step-open="">
                        {t('task.completeFollowUp')}
                      </MenuItem>
                    ),
                  },
                  {
                    key: 'organize',
                    items: (
                      <>
                        {rights.edit && snapshot.lists.length > 1 && !task.parentId && <MenuItem onSelect={() => goTo('details', 'einordnung')}>{t('detail.moveToList')}</MenuItem>}
                        {snapshot.areas.length > 0 && rights.edit && !rights.guest && !task.parentId && <MenuItem onSelect={() => setTimeout(() => openTaskAreaMove(task), 0)} data-menu-action="move-area">{t('taskArea.menu')}</MenuItem>}
                        {snapshot.project.tools.includes('overview') && !rights.guest && <MenuItem onSelect={() => setTaskPinned(task, !task.onOverview)}>{task.onOverview ? t('pin.off') : t('pin.on')}</MenuItem>}
                      </>
                    ),
                  },
                  {
                    key: 'collaborate',
                    items: (
                      <>
                        <JournalCapture menu source={{ projectId: task.projectId, kind: 'task', id: task.id, title: task.title, areaId: snapshot.lists.find(l => l.id === task.listId)?.areaId ?? null }} />
                        {mayShare(snapshot.project) && <MenuItem onSelect={() => setTimeout(() => setSharing(true), 0)}>{t('share.menu')}</MenuItem>}
                        {follow.data && (
                          <MenuItem onSelect={() => setFollow(task.projectId, task.id, !follow.data!.following)} data-follow-toggle="">
                            {follow.data.following ? t('follow.stop') : t('follow.on')}
                          </MenuItem>
                        )}
                        {key && <MenuItem onSelect={copyLink}>{t('key.copy', { key })}</MenuItem>}
                      </>
                    ),
                  },
                  {
                    key: 'remove',
                    items: rights.remove && (
                      <MenuItem
                        danger
                        onSelect={() => {
                          onClose();
                          void archiveTask(task);
                        }}
                      >
                        {t('task.delete')}
                      </MenuItem>
                    ),
                  },
                ]}
              />
            )}
          </Menu>
        )}
      </div>
      {sharing && <ShareDialog open onClose={() => setSharing(false)} project={snapshot.project} kind="task" targetId={task.id} title={task.title} />}
    </div>
  );
}

function DetailBody({ task, snapshot, onOpenTask, tab, goTo, color, tabsId, full = false, onTabChange }: { task: TaskDto; snapshot: ProjectSnapshotDto; onOpenTask: (id: string) => void; tab: TaskDetailTab; goTo: (tab: TaskDetailTab, section?: string) => void; color?: string | null; tabsId: string; full?: boolean; onTabChange?: (tab: TaskDetailTab) => void }) {
  const rights = useRights();
  const [dragging, setDragging] = useState(false);
  const detailRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = detailRef.current, work = root?.querySelector<HTMLElement>('[data-work-sticky]');
    if (!root || !work) return;
    const measure = () => root.style.setProperty('--task-work-height', `${work.getBoundingClientRect().height}px`);
    const observer = new ResizeObserver(measure); observer.observe(work); measure();
    return () => observer.disconnect();
    // ADR 0359: Full screen and sidebar each have their own workstation element – remeasure when switching
  }, [full]);
  // Each area starts at the top of its own sheet, even after a long comment run.
  useEffect(() => { detailRef.current?.closest('[data-sheet-scroll]')?.scrollTo({ top: 0 }); }, [tab]);
  const [visited, setVisited] = useState<Set<TaskDetailTab>>(() => new Set([tab]));
  useEffect(() => setVisited((old) => old.has(tab) ? old : new Set([...old, tab])), [tab]);
  // Only load on the first visit, then receive: designs and ongoing storage remain during the change.
  // ADR 0359: in the full screen there are no areas – all parts are in their own columns at the same time
  const parts: Partial<Record<TaskDetailTab | 'merkmale', ReactNode>> = {};
  /** Part that moves to the Properties Column in the full screen */
  const aside = (id: 'merkmale', node: ReactNode) => (full ? ((parts[id] = node), null) : node);
  const panel = (id: TaskDetailTab, children: ReactNode) =>
    full ? ((parts[id] = children), null) : (
      <div key={id} id={`${tabsId}-${id}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${id}`} hidden={id !== tab} inert={id !== tab} className="space-y-4">
        {(visited.has(id) || id === tab) && children}
      </div>
    );
  const sec = (key: string) => `${tabsId}-sec-${key}`;
  const [labelPicker, setLabelPicker] = useState(false);
  // Content grows as needed via “add”; without content, no empty section.
  const [open, setOpen] = useState({ subtasks: false, checklist: false, deps: false, links: false, person: false, material: false, approval: false });
  // ADR 0135: Participants (contact + role here + contribution) – only with the tool “Persons” and personal data rights
  const people = snapshot.project.tools.includes('people') && !rights.guest && !task.id.startsWith('tmp-');
  const peopleAccess = usePeopleAllowed(task.projectId, people);
  const linked = useLinkedItems(task.projectId, { kind: 'task', id: task.id }, snapshot.project.tools, ['file', 'budget']);
  const hasLinks = linked.items.some(x => !isDependencyLink(x)) || linked.mentions.length > 0;
  const canLink = rights.edit && !rights.guest;
  const files = useTaskFiles(task.projectId, task.id, snapshot.project.tools.includes('files') && !task.id.startsWith('tmp-'));
  const fileCount = files.data?.items.length ?? 0;
  const approvals = useApprovals(task.projectId, 'task', task.id, !task.parentId && !task.id.startsWith('tmp-'));
  const approvalItems = approvals.data?.items ?? [];
  const canAskApproval = rights.edit && !rights.guest && snapshot.members.length > 1;
  const sections = snapshot.sections.filter((x) => x.listId === task.listId);
  const byLabel = new Map(snapshot.labels.map((l) => [l.id, l]));
  const myLabels = task.labelIds.map((id) => byLabel.get(id)).filter((l) => !!l);
  const timeTool = snapshot.project.tools.includes('time') && !rights.guest && !task.id.startsWith('tmp-');
  const budgetTool = snapshot.project.tools.includes('budget') && rights.edit && !rights.guest && !task.id.startsWith('tmp-');
  // F11 (ADR 0289): planned effort when the workspace plans capacity
  const effortQ = useTaskEffort(task.id, !rights.guest && !task.id.startsWith('tmp-'));
  const effort = effortQ.data?.enabled ? effortQ.data : null;
  // F10 (ADR 0293): linked Jira issues when Jira is connected
  const jiraQ = useTaskJira(task.id, !rights.guest && !task.id.startsWith('tmp-'));
  const jira = jiraQ.data?.enabled ? jiraQ.data : null;
  // F15 (ADR 0296): AI summary of the task when the project offers the assistant
  const aiQ = useAiStatus(task.projectId, !rights.guest && !task.id.startsWith('tmp-'));
  const ai = aiQ.data?.enabled ? aiQ.data : null;
  const hasGuests = snapshot.project.role === 'lead' && snapshot.members.some((m) => m.role === 'guest');

  /** About the starting basket; status and errors are shown by the header (object-related memory status) */
  function save(patch: Parameters<typeof updateTask>[1], fields: Partial<TaskDto>) {
    void updateTask(task, patch, fields).catch(() => {});
  }

  const hasSteps = (!task.parentId && (task.subtaskCount > 0 || open.subtasks)) || task.checklistCount > 0 || open.checklist;
  const uploads = useUploads(task.id);
  const hasFiles = task.attachmentCount > 0 || uploads.length > 0 || fileCount > 0 || open.material;
  const hasMaterial = hasFiles || linked.items.length > 0 || linked.mentions.length > 0 || open.links;
  const hasApproval = !task.parentId && (approvalItems.length > 0 || !!approvals.data?.hasRun || open.approval);

  const head = (
    <>
      <ViewersNotice projectId={task.projectId} taskId={task.id} />
      <ParentLink task={task} onOpenTask={onOpenTask} />
    </>
  );
  const workInner = (
    <>
      <TaskWorkState task={task} snapshot={snapshot} onOpenTask={onOpenTask} onSave={save} />
      {task.binding && <BindingNote task={task} />}
    </>
  );
  const content = (
    <>
      {panel('uebersicht', <>
        <TaskAttention task={task} snapshot={snapshot} approvals={approvalItems} goTo={goTo} timeTool={timeTool} />
        {/* ADR 0359: in the full screen priority and labels in the properties */}
        {aside('merkmale', <>
        <DetailSection id={sec('merkmale')} title={t('detail.taskProperties')} icon={Tag} data-detail-section="merkmale">
          <fieldset disabled={!rights.edit} className="grid grid-cols-1 items-end gap-2 sm:grid-cols-[minmax(10rem,1fr)_2fr]">
              {/* Priority (package P8): “none” is the normal case */}
              <label className="block space-y-2">
                <span className="text-sm font-medium">{t('priority.title')}</span>
                <Select
                  className="w-full"
                  aria-label={t('priority.title')}
                  value={task.priority ?? ''}
                  onChange={(e) => {
                    const v = e.target.value ? Number(e.target.value) : null;
                    save({ priority: v }, { priority: v });
                  }}
                >
                  <option value="">{t('priority.none')}</option>
                  {PRIORITIES.map((p) => (
                    <option key={p} value={p}>
                      {priorityName(p)}
                    </option>
                  ))}
                </Select>
              </label>
            <div className="flex flex-wrap items-center gap-2" aria-label={t('labels.title')} role="group">
              {myLabels.map((l) => (
                <LabelChip key={l.id} label={l} onClick={() => setLabelPicker(true)} />
              ))}
              <Popover
                open={labelPicker}
                onOpenChange={setLabelPicker}
                label={t('picker.labels')}
                anchor={
                  <button type="button" onClick={() => setLabelPicker(true)} className="flex min-h-11 items-center gap-1 rounded-lg px-2 text-sm text-zinc-500 hover:bg-zinc-100 sm:min-h-9 dark:hover:bg-zinc-800">
                    <Plus className="size-4" aria-hidden /> {myLabels.length ? t('labels.edit') : t('labels.add')}
                  </button>
                }
              >
                {labelPicker && <LabelPicker task={task} labels={snapshot.labels} />}
              </Popover>
            </div>
          </fieldset>
          {(task.repeat || task.milestone) && <button type="button" onClick={() => goTo('details', 'planung')} className="flex min-h-11 items-center gap-2 text-sm">
            {task.repeat && <span>{repeatText(task.repeat)}</span>}
            {task.milestone && <span>{t('milestone.label')}</span>}
          </button>}
        </DetailSection>
        </>)}
        {rights.edit && !rights.guest && !task.id.startsWith('tmp-') && <TaskAgents key={task.id} task={task} />}
        {/* Description and expected result */}
        <DetailSection id={sec('beschreibung')} title={t('detail.sec.description')} icon={FileText} data-detail-section="beschreibung">
          <fieldset disabled={!rights.edit} className="min-w-0 space-y-3">
            <Suspense fallback={<p>{t('common.loading')}</p>}><DescriptionField task={task} members={snapshot.members} /></Suspense>
          </fieldset>
        </DetailSection>
        {/* Subtasks and checklist (ADR 0063: Doing/editing them themselves) */}
        {hasSteps && (
          <DetailSection id={sec('schritte')} title={t('detail.sec.steps')} icon={ListChecks} data-detail-section="schritte">
            {!task.parentId && (task.subtaskCount > 0 || open.subtasks) && <SubtaskSection task={task} onOpenTask={onOpenTask} />}
            {(task.checklistCount > 0 || open.checklist) && <ChecklistSection task={task} />}
            {rights.edit && (
              <div className="flex flex-wrap gap-1">
                {!task.parentId && task.subtaskCount === 0 && !open.subtasks && <AddChip label={t('detail.addSubtask')} onClick={() => setOpen((o) => ({ ...o, subtasks: true }))} />}
                {task.checklistCount === 0 && !open.checklist && <AddChip label={t('detail.addChecklist')} onClick={() => setOpen((o) => ({ ...o, checklist: true }))} />}
              </div>
            )}
          </DetailSection>
        )}
        {/* Material and technical connections: attachments, files from the storage (references to the original), links */}
        {hasMaterial && (
          <DetailSection id={sec('material')} title={t('detail.sec.material')} icon={Paperclip} data-detail-section="material">
            {hasFiles && <ContentGroup title={t('detail.material.files')} icon={Paperclip} data-material-files=""><div className="space-y-3 rounded-lg bg-white p-3 dark:bg-zinc-950">
            <Attachments projectId={task.projectId} taskId={task.id} members={snapshot.members} isLead={snapshot.project.role === 'lead'} />
            {snapshot.project.tools.includes('files') && <TaskFeedback task={task} />}
            {snapshot.project.tools.includes('files') && <TaskFiles task={task} />}
            </div></ContentGroup>}
            <Linked projectId={task.projectId} self={{ kind: 'task', id: task.id }} tools={snapshot.project.tools} projectKey={snapshot.project.key} onOpenTask={onOpenTask} hide={peopleAccess ? ['file', 'budget', 'contact'] : ['file', 'budget']} separateDependencies onDependencies={() => goTo('details', 'abhaengigkeiten')} emptyAction={false} pick={open.links} onPickClose={() => setOpen((o) => ({ ...o, links: false }))} />
          </DetailSection>
        )}
        {/* 4th approval and next step */}
        {hasApproval && (
          <AfterwardsSection id={sec('abnahme')} task={task} snapshot={snapshot} showApproval={hasApproval} startAsking={open.approval} onOpenTask={onOpenTask} />
        )}
        {/* Add: only what is missing – simple tasks remain short */}
        {rights.edit && (
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t('detail.add')} data-detail-add="">
            {!hasSteps && !task.parentId && <AddChip label={t('detail.addSubtask')} onClick={() => setOpen((o) => ({ ...o, subtasks: true }))} />}
            {!hasSteps && <AddChip label={t('detail.addChecklist')} onClick={() => setOpen((o) => ({ ...o, checklist: true }))} />}
            {!hasFiles && <AddChip label={t('detail.addMaterial')} onClick={() => (setOpen((o) => ({ ...o, material: true })), focusSection(sec('material')))} />}
            {canLink && !hasLinks && <AddChip label={t('link.add')} onClick={() => setOpen((o) => ({ ...o, links: true }))} />}
            {!hasApproval && !task.parentId && canAskApproval && <AddChip label={t('approval.ask')} onClick={() => setOpen((o) => ({ ...o, approval: true }))} />}
            {canLink && peopleAccess && <AddChip label={t('roles.addPerson')} onClick={() => (setOpen((o) => ({ ...o, person: true })), goTo('details', 'beteiligte'))} />}
            {task.dependsOn.length === 0 && <AddChip label={t('deps.add')} onClick={() => (setOpen((o) => ({ ...o, deps: true })), goTo('details', 'abhaengigkeiten'))} />}
            <AddChip label={t('detail.more')} onClick={() => goTo('details')} />
          </div>
        )}
      </>)}
      {panel('details', <>
        {/* Classification and priority */}
        <DetailSection id={sec('einordnung')} title={t('detail.groupPlace')} icon={Tag} data-detail-section="einordnung">
          <fieldset disabled={!rights.edit} className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {snapshot.lists.length > 1 && !task.parentId && (
                <label className="block space-y-2">
                  <span className="text-sm font-medium">{t('task.list')}</span>
                  <Select className="w-full" value={task.listId} onChange={(e) => { const to = e.target.value; void crossingOk(task.projectId, [task.listId], to).then((ok) => ok && moveTask(task, to, null, null)); }}>
                    {snapshot.lists
                      .filter((l) => !l.id.startsWith('tmp-'))
                      .map((l) => (
                        <option key={l.id} value={l.id}>
                          {listName(l)}
                        </option>
                      ))}
                  </Select>
                </label>
              )}
              {sections.length > 0 && !task.parentId && (
                <label className="block space-y-2">
                  <span className="text-sm font-medium">{t('section.label')}</span>
                  <Select className="w-full" value={task.sectionId ?? ''} onChange={(e) => void moveTask(task, task.listId, null, null, e.target.value || null)}>
                    <option value="">{t('section.none')}</option>
                    {sections.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </Select>
                </label>
              )}

            </div>

          </fieldset>
        </DetailSection>
        {/* Planning (dates also in the work status; memory is personal) */}
        <DetailSection id={sec('planung')} title={t('detail.groupPlan')} icon={CalendarDays} data-detail-section="planung" actions={<ReminderButton projectId={task.projectId} taskId={task.id} />}>
          <fieldset disabled={!rights.edit} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {/* Rule R4: Event without calendar tool; Audit F06: Starting as needed */}
            <DateFields task={task} onSave={save} />
            <RepeatField task={task} onSave={(repeat) => save({ repeat }, { repeat })} />
            <label className="flex min-h-11 items-center gap-3 self-end">
              <input type="checkbox" checked={task.milestone} onChange={(e) => save({ milestone: e.target.checked }, { milestone: e.target.checked })} className="size-5 accent-[var(--color-accent)]" />
              <Diamond className={`size-4 ${task.milestone ? 'fill-[var(--color-accent)] text-[var(--color-accent-text)]' : 'text-zinc-400'}`} aria-hidden />
              <span className="text-sm font-medium">{t('milestone.label')}</span>
            </label>
          </fieldset>
        </DetailSection>
        {/* Dependencies and blocking (P26) */}
        <DetailSection id={sec('abhaengigkeiten')} title={t('detail.sec.deps')} icon={Hourglass} tone={task.blockers > 0 && !task.completedAt ? 'attention' : undefined} data-detail-section="abhaengigkeiten">
          <Dependencies task={task} projectKey={snapshot.project.key} onOpenTask={onOpenTask} startAdding={open.deps} onCancel={() => setOpen((o) => ({ ...o, deps: false }))} />
        </DetailSection>
        {ai && (
          <DetailSection id={sec('ki')} title={t('aiTask.title')} icon={Sparkles} data-detail-section="ki">
            <TaskAiSummary taskId={task.id} status={ai} />
          </DetailSection>
        )}
        {jira && (
          <DetailSection id={sec('jira')} title={t('jira.title')} icon={Link2} data-detail-section="jira">
            <TaskJira taskId={task.id} data={jira} />
          </DetailSection>
        )}
        {/* Participants with roles/contribution; Guests of this task (direction) */}
        {(peopleAccess || hasGuests) && (
          <DetailSection
            id={sec('beteiligte')}
            title={t('detail.sec.people')}
            icon={Users}
            data-detail-section="beteiligte"
            actions={canLink && peopleAccess && !open.person && (
              <Button variant="ghost" onClick={() => setOpen((o) => ({ ...o, person: true }))}>
                <Plus className="size-4" aria-hidden /> {t('roles.addPerson')}
              </Button>
            )}
          >
            {peopleAccess && (
              <Suspense fallback={null}>
                <Participants projectId={task.projectId} target={{ kind: 'task', id: task.id }} canEdit={canLink} adding={open.person} onAddingDone={() => setOpen((o) => ({ ...o, person: false }))} />
              </Suspense>
            )}
            <TaskGuests task={task} snapshot={snapshot} />
          </DetailSection>
        )}
        {/* Effort and Cost: Time, Timer, Costs Together */}
        {(timeTool || budgetTool || effort) && (
          <DetailSection id={sec('aufwand')} title={t('detail.sec.effort')} icon={Clock} data-detail-section="aufwand">
            {effort && <TaskEffort taskId={task.id} data={effort} assignees={task.assigneeIds.length} />}
            {timeTool && <TaskTime task={task} />}
            {budgetTool && (
              <Suspense fallback={null}>
                <TaskCosts task={task} />
              </Suspense>
            )}
          </DetailSection>
        )}
        {/* Further Properties / Additional Fields */}
        {snapshot.fields.length > 0 && (
          <DetailSection id={sec('weitere')} title={t('detail.sec.more')} icon={SlidersHorizontal} data-detail-section="weitere">
            <fieldset disabled={!rights.edit} className="contents">
              <TaskFields task={task} snapshot={snapshot} />
            </fieldset>
          </DetailSection>
        )}
        {/* ADR 0066: Procedures at the task (buttons from rules) – not for guests */}
        {rights.edit && !rights.guest && !task.id.startsWith('tmp-') && <TaskRunButtons projectId={task.projectId} taskId={task.id} />}
      </>)}
      {panel('kommentare', <Comments completionVersion={task.completedAt ? null : task.version} taskTitle={task.title} projectId={task.projectId} taskId={task.id} members={snapshot.members} isLead={snapshot.project.role === 'lead'} isSubtask={!!task.parentId} />)}
      {panel('verlauf', <ActivityList projectId={task.projectId} taskId={task.id} members={snapshot.members} />)}
      {panel('gestaltung', (
        <DetailSection id={sec('gestaltung')} title={t('design.title')} icon={Palette} data-detail-section="gestaltung">
          <TaskDesign task={task} canEdit={rights.edit} bare />
        </DetailSection>
      ))}
    </>
  );
  const dragProps = {
    onDragOver: (e: DragEvent) => {
      if (e.dataTransfer.types.includes('Files')) {
        e.preventDefault();
        setDragging(true);
      }
    },
    onDragLeave: () => setDragging(false),
    onDrop: (e: DragEvent) => {
      if (!e.dataTransfer.files.length || !rights.edit) return;
      e.preventDefault();
      setDragging(false);
      setOpen((o) => ({ ...o, material: true }));
      upload(task.projectId, task.id, [...e.dataTransfer.files]);
    },
  };
  if (full)
    return (
      <TaskFull
        rootRef={detailRef}
        color={color}
        dragging={dragging}
        dragProps={dragProps}
        head={head}
        work={workInner}
        parts={parts}
        tab={tab}
        onTabChange={onTabChange ?? ((x) => goTo(x))}
        commentCount={task.commentCount}
        tabsId={tabsId}
      />
    );
  // no area content in the full screen – “content” fills `parts` only there
  void content;
  return (
    <div
      ref={detailRef}
      style={accentStyle(color)}
      className={`space-y-4 rounded-xl sm:[--editor-sticky-top:calc(var(--task-work-height,0px)-1rem)] ${dragging ? 'outline-2 outline-dashed outline-[var(--color-accent)]' : ''}`}
      // Drag files to the task attaches them (Rule R5: without additional tool)
      {...dragProps}
    >
      {head}
      {/* Work status in all areas the same; standing on the desktop under the head, scrolling on the mobile phone */}
      <div className="space-y-2 sm:sticky sm:-top-4 sm:z-20 sm:-mx-4 sm:bg-zinc-50 sm:px-4 sm:py-2 sm:dark:bg-zinc-900" data-work-sticky="">
        {workInner}
      </div>
      {content}
    </div>
  );
}

/**
 * ADR 0359: Task in the full screen - no more areas, everything at the same time: - Center (wide, legibly
 * limited): Work status (stands while scrolling), hints, features, description, steps, material, approval -
 * what you are working on; - to the right of the picture the properties (ordering, planning, dependencies,
 * participants, effort, fields, design); - to the far right the conversation: comments or progression, with own
 * scrolling. Under 1800 px, properties and conversation share a column with a switch. Each column scrolls for
 * itself.
 */
type FullPane = 'details' | 'kommentare' | 'verlauf';
function TaskFull({ rootRef, color, dragging, dragProps, head, work, parts, tab, onTabChange, commentCount, tabsId }: { rootRef: RefObject<HTMLDivElement | null>; color?: string | null; dragging: boolean; dragProps: { onDragOver: (e: DragEvent) => void; onDragLeave: () => void; onDrop: (e: DragEvent) => void }; head: ReactNode; work: ReactNode; parts: Partial<Record<TaskDetailTab | 'merkmale', ReactNode>>; tab: TaskDetailTab; onTabChange: (tab: TaskDetailTab) => void; commentCount: number; tabsId: string }) {
  // three columns only if the middle remains a good 60rem wide afterwards
  const three = useMedia('(min-width: 1800px)');
  const talk: FullPane = tab === 'verlauf' ? 'verlauf' : 'kommentare';
  const pane: FullPane = tab === 'details' || tab === 'gestaltung' || tab === 'uebersicht' ? 'details' : talk;
  const props = (
    <div className="space-y-4" data-task-full-props="">
      {parts.merkmale}
      {parts.details}
      {parts.gestaltung}
    </div>
  );
  const talkBody = (which: FullPane) => (
    <>
      <div hidden={which !== 'kommentare'} className="space-y-4" data-task-full-comments="">
        {parts.kommentare}
      </div>
      <div hidden={which !== 'verlauf'} className="space-y-4" data-task-full-history="">
        {parts.verlauf}
      </div>
    </>
  );
  const switcher = (items: FullPane[], current: FullPane) => (
    <div role="tablist" aria-label={t('detail.tabs')} className="flex shrink-0 gap-1 border-b border-zinc-200 px-3 py-2 dark:border-zinc-800" data-task-full-switch="">
      {items.map((id) => (
        <button key={id} type="button" role="tab" aria-selected={current === id} onClick={() => onTabChange(id)} className="min-h-10 rounded-lg px-3 text-sm aria-selected:bg-zinc-900 aria-selected:font-medium aria-selected:text-white hover:bg-zinc-100 aria-selected:hover:bg-zinc-900 dark:aria-selected:bg-zinc-100 dark:aria-selected:text-zinc-900 dark:hover:bg-zinc-800" data-task-full-tab={id}>
          {id === 'kommentare' ? (commentCount ? t('detail.fullComments', { n: commentCount }) : t('detail.tab.kommentare')) : t(id === 'details' ? 'detail.fullProps' : 'detail.tab.verlauf')}
        </button>
      ))}
    </div>
  );
  return (
    <div
      ref={rootRef}
      style={accentStyle(color)}
      id={`${tabsId}-full`}
      className={`grid h-full min-h-0 ${three ? 'grid-cols-[minmax(0,1fr)_22rem_28rem]' : 'grid-cols-[minmax(0,1fr)_28rem]'} [--editor-sticky-top:calc(var(--task-work-height,0px))] ${dragging ? 'outline-2 -outline-offset-4 outline-dashed outline-[var(--color-accent)]' : ''}`}
      data-task-full=""
      {...dragProps}
    >
      <section className="min-h-0 overflow-y-auto" aria-label={t('detail.fullWork')} data-task-full-main="">
        <div className="task-full-main mx-auto max-w-6xl space-y-6 px-6 pb-8 lg:px-8">
          <div className="pt-4 empty:hidden">{head}</div>
          <div className="sticky top-0 z-20 -mx-6 space-y-2 border-b border-zinc-200/70 bg-zinc-100/95 px-6 py-3 backdrop-blur lg:-mx-8 lg:px-8 dark:border-zinc-800 dark:bg-zinc-900/95" data-work-sticky="">
            {work}
          </div>
          <div className="task-full-overview space-y-6">{parts.uebersicht}</div>
        </div>
      </section>
      {three ? (
        <>
          <aside className="min-h-0 overflow-y-auto border-l border-zinc-200 bg-zinc-50 p-4 dark:border-zinc-800 dark:bg-zinc-950/40" aria-label={t('detail.fullProps')}>
            {props}
          </aside>
          <aside className="flex min-h-0 flex-col border-l border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950" aria-label={t('detail.fullTalk')} data-task-full-talk="">
            {switcher(['kommentare', 'verlauf'], talk)}
            <div className="min-h-0 flex-1 overflow-y-auto p-4">{talkBody(talk)}</div>
          </aside>
        </>
      ) : (
        <aside className="flex min-h-0 flex-col border-l border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950" aria-label={t('detail.fullProps')} data-task-full-side="">
          {switcher(['details', 'kommentare', 'verlauf'], pane)}
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            <div hidden={pane !== 'details'}>{props}</div>
            {talkBody(pane === 'details' ? ('none' as FullPane) : pane)}
          </div>
        </aside>
      )}
    </div>
  );
}

/**
 * Overview shows the key points in a compact way: blockage, urgent priority, missing mandatory information,
 * waiting approval, running timer. A click leads with focus to the section where it is maintained (the same
 * data).
 */
function TaskAttention({ task, snapshot, approvals, goTo, timeTool }: { task: TaskDto; snapshot: ProjectSnapshotDto; approvals: { state: string }[]; goTo: (tab: TaskDetailTab, section?: string) => void; timeTool: boolean }) {
  const rights = useRights();
  const trans = useTransitions(task.projectId, task.id, rights.execute && !task.id.startsWith('tmp-') && !task.completedAt);
  const timer = useQuery({ queryKey: ['p', task.projectId, 'time', 'task', task.id], queryFn: () => api.get<{ timer: { taskId: string | null } | null }>(`/api/projects/${task.projectId}/time?from=2000-01-01&to=2100-01-01&task=${task.id}`), enabled: timeTool }).data?.timer;
  if (task.completedAt) return null;
  // Mandatory information from status rules (locks) that are missing for a next status – custom fields and event
  const missing = new Map<string, string>();
  for (const s of trans.data?.statuses ?? []) {
    if (s.statusId === task.statusId) continue;
    for (const p of s.problems) if (p.kind === 'field' && p.mode === 'block' && p.ref) missing.set(p.ref, fieldLabel(p.ref, snapshot.fields));
  }
  const items: { key: string; text: string; tab: TaskDetailTab; section: string }[] = [];
  // Blockade and open conditions for completion already mentions the work status; priority the classification line
  for (const [ref, name] of missing) items.push({ key: `field:${ref}`, text: t('taskAttention.missing', { name }), tab: ref === 'priority' || ref === 'description' ? 'uebersicht' : 'details', section: ref === 'dueDate' ? 'planung' : ref === 'priority' ? 'merkmale' : ref === 'description' ? 'beschreibung' : 'weitere' });
  const pending = approvals.filter((a) => a.state === 'pending').length;
  if (pending) items.push({ key: 'approval', text: t('taskAttention.approval', { n: pending }), tab: 'uebersicht', section: 'abnahme' });
  if (timer?.taskId === task.id) items.push({ key: 'timer', text: t('taskAttention.timer'), tab: 'details', section: 'aufwand' });
  if (!items.length) return null;
  return (
    <ul className="flex flex-wrap gap-2" aria-label={t('taskAttention.title')} data-task-attention="">
      {items.map((x) => (
        <li key={x.key}>
          <button type="button" onClick={() => goTo(x.tab, x.section === 'beschreibung' ? undefined : x.section)} data-attention={x.key}
            className={`inline-flex min-h-11 items-center gap-1 rounded-lg border px-3 text-sm sm:min-h-9 ${x.key === 'timer' ? 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200' : 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200'}`}>
            {x.key === 'timer' ? <Clock className="size-4" aria-hidden /> : <AlertTriangle className="size-4" aria-hidden />}
            {x.text}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** 4.Approval and next step – “Complete and next step” is at the conclusion, completion remains above */
function AfterwardsSection({ id, task, snapshot, showApproval, startAsking, onOpenTask }: { id: string; task: TaskDto; snapshot: ProjectSnapshotDto; showApproval: boolean; startAsking: boolean; onOpenTask: (id: string) => void }) {
  const rights = useRights();
  const next = rights.edit && !task.completedAt;
  if (!showApproval && !next) return null;
  return (
    <DetailSection
      id={id}
      title={t(showApproval ? 'detail.sec.approvalNext' : 'detail.sec.next')}
      icon={BadgeCheck}
      data-detail-section="abnahme"
      actions={next && (
        <Button variant="ghost" onClick={() => openNextStep(task, (x) => onOpenTask(x.id))} data-next-step-section="">
          <ListPlus className="size-4" aria-hidden /> {t('task.completeFollowUp')}
        </Button>
      )}
    >
      {showApproval ? <ApprovalPanel projectId={task.projectId} kind="task" targetId={task.id} title={task.title} startAsking={startAsking} bare /> : <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('detail.nextHint')}</p>}
      {snapshot.project.tools.length === 0 && null}
    </DetailSection>
  );
}

function TitleField({ task }: { task: TaskDto }) {
  const [value, setValue] = useState(task.title);
  const [focused, setFocused] = useState(false);
  const editing = useRef(task);
  const latest = useRef({ value, task });
  latest.current = { value, task: focused ? editing.current : task };
  const statusKey = `task:${task.id}`;
  const draftKey = `title.${task.id}`;
  // Live changes take over as long as you do not type here
  useEffect(() => {
    if (!focused) setValue(task.title);
  }, [task.title, focused]);
  /**
   * Check 0.167.1 R01: from the first effective change, the title “Change open” – never “Saved” for a status that
   * has not yet been sent. Back to the confirmed value resolves the draft.
   */
  const mark = (v: string, base: TaskDto) => {
    const next = v.trim();
    if (!next || next === base.title) {
      drafts.clear(draftKey);
      dismissOp(statusKey, 'title.draft');
      return;
    }
    const durable = drafts.set(draftKey, { value: next, base: base.title });
    setOp(statusKey, { id: 'title.draft', label: t('task.title'), state: 'dirty', ...(durable ? {} : { durable: false, copy: () => latest.current.value }) }, base.projectId);
  };
  // Transfer to the starting basket (permanent, with confirmation per process) – first then ends the open draft
  const send = (v: string, base: TaskDto) => {
    const next = v.trim();
    if (next && next !== base.title) void updateTask(base, { title: next }, { title: next }).catch(() => {});
    drafts.clear(draftKey);
    dismissOp(statusKey, 'title.draft');
    return next;
  };
  const commit = (v = value, base = editing.current) => {
    const next = v.trim();
    if (!next && v !== base.title) toast(t('save.titleEmpty'));
    if (next && next !== base.title) send(v, base);
    else {
      setValue(base.title);
      mark(base.title, base);
    }
  };
  // Draft from a previous session (reload before Enter/Blur): resave unchanged
  useEffect(() => {
    const d = drafts.get<{ value: string; base: string }>(draftKey);
    if (!d) return;
    if (d.base === task.title && d.value !== task.title) {
      setValue(d.value);
      send(d.value, task);
    } else drafts.clear(draftKey);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Briefing S3/A09: Close (esc, click next to it, next task) and reload do not lose a typed title –
  // the starting basket secures it permanently and transmits in the background
  useEffect(() => {
    const flush = () => {
      const { value: v, task: base } = latest.current;
      if (v.trim() && v.trim() !== base.title) send(v, base);
    };
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
      dismissOp(statusKey, 'title.draft');
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // ADR 0224: Fixed space for two lines – the contents of the bar do not jump depending on the title length.
  // cut (... at the end, full title as a tooltip); when editing, the field folds over the content.
  const field = useRef<HTMLTextAreaElement>(null);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    // Browsers without `field-sizing` (Firefox, older Safari) keep two lines, so the height is set explicitly
    el.style.height = '';
    if (focused) el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
    const check = () => setClipped(!focused && el.scrollHeight > el.clientHeight + 1);
    check();
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(check) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [value, focused]);
  return (
    <label className="relative block h-11 sm:h-[3.375rem]" title={clipped ? value : undefined} data-task-title-box="">
      <span className="sr-only">{t('task.title')}</span>
      <textarea
        ref={field}
        value={value}
        rows={2}
        maxLength={TASK_TITLE_MAX}
        onFocus={() => { editing.current = task; setFocused(true); }}
        onBlur={() => {
          setFocused(false);
          commit();
          // After editing, return to the beginning (two lines visible)
          if (field.current) field.current.scrollTop = 0;
        }}
        onChange={(e) => {
          const v = e.target.value.replace(/\n/g, ' ');
          setValue(v);
          mark(v, editing.current);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            (e.target as HTMLTextAreaElement).blur();
          }
        }}
        data-task-title-input=""
        data-expanded={focused ? '' : undefined}
        className={`absolute inset-x-0 top-0 w-full resize-none rounded-sm border-0 px-2 py-1 text-base leading-[18px] sm:leading-snug font-semibold break-words outline-none focus:outline-none focus-visible:outline-none ${focused ? 'field-sizing-content z-30 min-h-full max-h-60 overflow-y-auto bg-zinc-50 shadow-[0_1px_0_var(--color-zinc-300)] dark:bg-zinc-900 dark:shadow-[0_1px_0_var(--color-zinc-700)]' : 'field-sizing-fixed h-full overflow-hidden bg-transparent hover:bg-zinc-50 dark:hover:bg-zinc-900'} ${task.completedAt ? 'text-zinc-400 line-through' : ''}`}
      />
      {clipped && <span aria-hidden className="pointer-events-none absolute right-1 bottom-1 bg-gradient-to-r from-transparent via-white to-white pl-6 pr-1 text-base leading-snug font-semibold text-zinc-500 dark:via-zinc-950 dark:to-zinc-950" data-title-more="">…</span>}
    </label>
  );
}

const PLAUSIBLE_DAY = /^(19|2\d)\d{2}-\d{2}-\d{2}$/;

/**
 * Date and – if necessary – start (Audit F06). Without beginning, it remains a simple due date; “Add start”
 * makes it a time period for the timeline. A start after the event is not saved, but explained. Moving
 * deliberately does not automatically follow dependencies.
 */
function DateFields({ task, onSave }: { task: TaskDto; onSave: (patch: Parameters<typeof updateTask>[1], fields: Partial<TaskDto>) => void }) {
  const rights = useRights();
  const [withStart, setWithStart] = useState(!!task.startDate);
  const [error, setError] = useState<string | null>(null);
  const [draftDueDate, setDraftDueDate] = useState<string | null>(null);
  const [preview, setPreview] = useState<(SchedulePreview & { dueDate: string; workdays?: boolean }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [lastOperation, setLastOperation] = useState<string | null>(null);
  const previewRequest = useRef(0);
  const showStart = withStart || !!task.startDate;
  // Safari's native date control can exceed its grid cell unless its appearance and minimum width are reset.
  const input = 'task-date-input block box-border min-h-11 w-full min-w-0 max-w-full appearance-none rounded-lg border border-zinc-300 bg-white px-3 py-3 text-sm leading-normal dark:border-zinc-700 dark:bg-zinc-900';
  const changeSpacing = async (workdays: boolean, refreshed = false) => {
    if (!preview || busy) return;
    const request = ++previewRequest.current;
    setBusy(true);
    setError(null);
    try {
      const result = await api.post<SchedulePreview>(`/api/projects/${task.projectId}/schedule/preview`, {
        taskId: task.id, dueDate: preview.dueDate, workdays,
      });
      if (request === previewRequest.current) {
        setPreview({ ...result, dueDate: preview.dueDate, workdays });
        if (refreshed) setError(t('schedule.recalculated'));
      }
    } catch (reason) {
      if (request === previewRequest.current) setError(reason instanceof Error ? reason.message : t('error.generic'));
    } finally { if (request === previewRequest.current) setBusy(false); }
  };
  const change = (key: 'startDate' | 'dueDate', raw: string) => {
    const v = raw || null;
    // No intermediate values are stored when typing (KaBa rule: only plausible data)
    if (v && !PLAUSIBLE_DAY.test(v)) return;
    const start = key === 'startDate' ? v : task.startDate;
    const due = key === 'dueDate' ? v : task.dueDate;
    if (start && due && start > due) return setError(t('task.startAfterDue'));
    setError(null);
    if (key === 'dueDate' && v && v !== task.dueDate && !task.id.startsWith('tmp-')) {
      const request = ++previewRequest.current;
      setDraftDueDate(v);
      setPreview(null);
      setBusy(true);
      void api.post<typeof preview>(`/api/projects/${task.projectId}/schedule/preview`, { taskId: task.id, dueDate: v }).then(result => {
        if (request !== previewRequest.current || !result) return;
        if (result.impacts.length === 1 && result.conflicts.length === 0 && result.unresolved.length === 0) {
          onSave({ dueDate: v }, { dueDate: v });
          setDraftDueDate(null);
        } else setPreview(result);
      }).catch(e => {
        if (request !== previewRequest.current) return;
        if (e instanceof ApiError && e.status === 403) onSave({ dueDate: v }, { dueDate: v });
        else setError(e instanceof Error ? e.message : t('error.generic'));
        setDraftDueDate(null);
      }).finally(() => { if (request === previewRequest.current) setBusy(false); });
      return;
    }
    setPreview(null);
    setDraftDueDate(null);
    // ADR 0370: Delete due date also deletes the time
    onSave({ [key]: v }, key === 'dueDate' && !v ? { dueDate: null, dueTime: null } : { [key]: v });
  };
  const apply = async () => {
    if (!preview) return;
    const opId = newOpId();
    setBusy(true);
    try {
      const result = await api.post<{ changes: unknown[] }>(`/api/projects/${task.projectId}/schedule/apply`, { taskId: task.id, dueDate: preview.dueDate, workdays: preview.workdays, signature: preview.signature, opId });
      setLastOperation(result.changes.length ? opId : null);
      setPreview(null);
      setDraftDueDate(null);
      await queryClient.invalidateQueries({ queryKey: ['p', task.projectId] });
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 409) await changeSpacing(!!preview.workdays, true);
      else setError(reason instanceof Error ? reason.message : t('error.generic'));
    }
    finally { setBusy(false); }
  };
  const undoing = useRef(false);
  const undo = async () => {
    if (!lastOperation || busy || undoing.current) return;
    undoing.current = true;
    setError(null);
    setBusy(true);
    try {
      await api.post(`/api/projects/${task.projectId}/schedule/undo`, { operationId: lastOperation, opId: newOpId() });
      setLastOperation(null);
      await queryClient.invalidateQueries({ queryKey: ['p', task.projectId] });
    } catch (e) { setError(e instanceof Error ? e.message : t('error.generic')); }
    finally { undoing.current = false; setBusy(false); }
  };
  const changeTime = (raw: string) => {
    const v = raw === '' ? null : /^\d{2}:\d{2}$/.test(raw) ? raw : undefined;
    if (v === undefined || v === task.dueTime) return;
    onSave({ dueTime: v }, { dueTime: v });
  };
  return (
    <div className={`min-w-0 space-y-2 ${showStart ? 'sm:col-span-2' : ''}`}>
      <div className={showStart ? 'grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2' : ''}>
        {showStart && (
          <label className="block min-w-0 space-y-2">
            <span className="text-sm font-medium">{t('task.startDate')}</span>
            <input type="date" min="1900-01-01" max="2999-12-31" value={task.startDate ?? ''} onChange={(e) => change('startDate', e.target.value)} disabled={!rights.edit || !!draftDueDate} className={input} />
          </label>
        )}
        <label className="block min-w-0 space-y-2">
          <span className="text-sm font-medium">{t('task.dueDate')}</span>
          <span className="flex min-w-0 gap-2">
            <input type="date" min="1900-01-01" max="2999-12-31" value={draftDueDate ?? task.dueDate ?? ''} onChange={(e) => change('dueDate', e.target.value)} disabled={!rights.edit} className={input} />
            {task.dueDate && <input type="time" value={task.dueTime ?? ''} onChange={(e) => changeTime(e.target.value)} disabled={!rights.edit} aria-label={t('due.time')} className={`${input} max-w-32`} />}
          </span>
        </label>
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400">
          {error}
        </p>
      )}
      {busy && <p role="status" className="text-sm text-zinc-500">{t(undoing.current ? 'schedule.restoring' : 'schedule.checking')}</p>}
      {preview && <Notice>
        <ScheduleImpacts key={preview.signature} data={preview} busy={busy} workdays={preview.workdays} changeSpacing={changeSpacing} />
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" disabled={busy} onClick={() => { onSave({ dueDate: preview.dueDate }, { dueDate: preview.dueDate }); setPreview(null); setDraftDueDate(null); }}>{t('schedule.onlyTask')}</Button>
          {preview.moves.length > 0 && preview.conflicts.length === 0 && preview.unresolved.length === 0 && <Button onClick={() => void apply()} disabled={busy}>{t('schedule.apply')}</Button>}
          <Button variant="ghost" disabled={busy} onClick={() => { setPreview(null); setDraftDueDate(null); }}>{t('common.cancel')}</Button>
        </div>
      </Notice>}
      {lastOperation && <Button variant="ghost" onClick={() => void undo()} disabled={busy}>{t('schedule.undo')}</Button>}
      {!showStart && rights.edit && (
        <button type="button" onClick={() => setWithStart(true)} className="flex min-h-9 items-center gap-1 rounded-lg px-1 text-sm text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200">
          <Plus className="size-4" aria-hidden /> {t('task.addStart')}
        </button>
      )}
      {showStart && rights.edit && (
        <button
          type="button"
          onClick={() => {
            setWithStart(false);
            setError(null);
            if (task.startDate) onSave({ startDate: null }, { startDate: null });
          }}
          className="min-h-9 rounded-lg px-1 text-sm text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
        >
          {t('task.removeStart')}
        </button>
      )}
    </div>
  );
}

/** Compact plus action in the details (Audit F08) */
function AddChip({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex min-h-11 items-center gap-1 rounded-lg border border-dashed border-zinc-300 bg-white px-3 text-sm text-zinc-600 hover:border-zinc-400 hover:text-zinc-900 sm:min-h-9 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100">
      <Plus className="size-4" aria-hidden /> {label}
    </button>
  );
}

loadedPanels.add('TaskDetail');
