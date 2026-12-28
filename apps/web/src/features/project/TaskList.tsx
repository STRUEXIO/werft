import { Sheet } from '../../ui/Sheet.js';
import { Ring } from '../../ui/chartBase.js';
import { useInsights, useLively } from '../../platform/display.js';
import { CardFields } from './fieldView.js';
import { openNextStep } from './nextStep.js';
import { lazy, memo, Suspense, useContext, useEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react';
import { MouseSensor, TouchSensor, useDroppable, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { useTaskAreaDropEnabled } from '../areas/TaskAreaDrop.js';
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS as DndCSS } from '@dnd-kit/utilities';
import { Check, ChevronRight, GripVertical, MoreHorizontal, Pencil } from 'lucide-react';
import { splitDueSuffix, TASK_TITLE_MAX } from '@werft/domain';
import type { LabelDto, ProjectMemberDto, SectionDto, TaskDto, TaskListDto } from '@werft/contracts';
import { formatDue, t } from '../../i18n/index.js';
import { useWorkCalendar } from './workCalendar.js';
import { useRights } from '../../platform/rights.js';
import { useDraftText } from '../../platform/drafts.js';
import { ConfirmDialog } from '../../ui/Dialog.js';
import { Menu, MenuGroups, MenuItem, MenuSeparator } from '../../ui/Menu.js';
// 0.150: Loading the target selector only when it is opened
const TargetPicker = lazy(() => import('../../ui/TargetPicker.js').then((m) => ({ default: m.TargetPicker })));
// 0.151: Contents of the line menus loaded separately (start packet F 13); precharged in idle
export const loadRowMenus = () => import('./RowMenus.js');
const TaskRowMenuItems = lazy(() => loadRowMenus().then((m) => ({ default: m.TaskRowMenuItems })));
import { isPreview, TaskMeta, type DetailOpen, type PickerKind } from './Pickers.js';
import { DoneMark } from './DoneControl.js';
import { AccentBar, TaskCover } from './Cover.js';
import { useShown } from './display.js';
import { latestDone, linger, release, trackDone, useLingering, withLingering } from './linger.js';
import { touchOnly } from '../../platform/pointer.js';
import { listName, mergeList, moveList, renameList } from './structureActions.js';
import { areaPicker } from '../areas/areaActions.js';
import { AreaOriginChip } from '../areas/areaOrigin.js';
import { archiveTask, createTask, createTasks, moveTask, rowKey, setCompleted, setPinned, updateTask } from './taskActions.js';
import { StatusContext, StatusBadge, TaskStatusBadge } from './StatusBadge.js';
import { toast } from '../../platform/toast.js';
import { maybeSeveral, openTaskImport } from '../import/store.js';

/** 0.63: Ask for the insertion of several tasks – reloaded, including readers */
const PastePrompt = lazy(() => import('../import/PastePrompt.js').then((m) => ({ default: m.PastePrompt })));
import { createSection, dissolveSection, moveSection, renameSection } from './detailActions.js';
import { selection, useSelected, useSelectionMode } from './selection.js';
import { overviewEnabled, setTaskPinned } from './projectActions.js';

/**
 * Task lists (packages P2/P4): enter and paste, tick off, edit titles directly, event and person responsible
 * directly on the line, order by drag (also between lists), by keyboard (Alt+arrow) and by menu – each drag
 * action has a path without drag.
 */

/** Mouse immediately (from 6 px), touch after long pressing – does not collide with scrolling */
export function useDragSensors() {
  return useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 6 } }), useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 6 } }));
}

/**
 * End of a drag in the list view: above a task → in its place (also in another list or another section), above
 * an (empty) list or a section → at the end `moveTask` from the neighbors.
 */
export function handleListDragEnd(e: DragEndEvent, tasks: TaskDto[], sections: SectionDto[] = []) {
  noteDragEnd();
  if (!e.over || e.active.id === e.over.id) return;
  const task = tasks.find((x) => x.id === e.active.id);
  if (!task) return;
  const overTask = tasks.find((x) => x.id === e.over!.id);
  const data = e.over.data.current as { listId?: string; sectionId?: string | null } | undefined;
  const targetListId = overTask?.listId ?? data?.listId;
  if (!targetListId) return;
  const known = new Set(sections.map((x) => x.id));
  const sectionOf = (x: TaskDto) => (x.sectionId && known.has(x.sectionId) ? x.sectionId : null);
  const targetSection = overTask ? sectionOf(overTask) : (data?.sectionId ?? null);
  const target = tasks.filter((x) => x.listId === targetListId && sectionOf(x) === targetSection);
  // AF12: remember previous neighbors – “undo” restores the old place as long as it still applies
  const before = neighbours(tasks.filter((x) => x.listId === task.listId && sectionOf(x) === sectionOf(task)), task);
  const move = (prev: TaskDto | null, next: TaskDto | null) => void loadUndo().then((m) => m.moveTaskUndoable(task, targetListId, prev, next, targetSection, before, t('feedback.reordered', { title: task.title })));
  if (targetListId === task.listId && sectionOf(task) === targetSection) {
    if (!overTask) return;
    const ordered = arrayMove(target, target.indexOf(task), target.indexOf(overTask));
    const i = ordered.indexOf(task);
    move(ordered[i - 1] ?? null, ordered[i + 1] ?? null);
    return;
  }
  const rest = target.filter((x) => x.id !== task.id);
  if (!overTask) return move(rest.at(-1) ?? null, null);
  const i = rest.indexOf(overTask);
  move(rest[i - 1] ?? null, overTask);
}

/** Feedback and undo (AF11/AF12) are recharged; ProjectPage charges them idle */
export const loadUndo = () => import('./taskUndo.js');

/** Neighbors of a task in their group (for the return journey when moving) */
function neighbours(group: TaskDto[], task: TaskDto) {
  const i = group.findIndex((x) => x.id === task.id);
  return { prevId: group[i - 1]?.id ?? null, nextId: group[i + 1]?.id ?? null };
}

export interface ListSectionProps {
  projectId: string;
  list: TaskListDto;
  lists: TaskListDto[];
  /** Sections of this list (package P8), by item */
  sections: SectionDto[];
  labels: LabelDto[];
  showHeading: boolean;
  /** Project has areas (P14): List can be assigned to an area */
  hasAreas?: boolean;
  tasks: TaskDto[];
  members: ProjectMemberDto[];
  autoFocus: boolean;
  /** Progress (package P8): done / total according to snapshot */
  doneCount?: number;
  totalCount?: number;
  /** “Add section” was selected outside the list (a single, invisible list) */
  addingSection?: boolean;
  onSectionAddDone?: () => void;
  onOpen: DetailOpen;
  /** Stage D (Performance): first stage – lines without drag registration, which comes in the next step */
  staged?: boolean;
  fixedOrder?: boolean;
}

/**
 * Actions of a line – ONE stable object per list, so that lines per `memo` Redraw only when their task changes
 * (P5 measurement: otherwise, every input redraws all lines).
 */
export interface RowActions {
  edit(id: string): void;
  editDone(id: string): void;
  focus(id: string): void;
  keyDown(e: KeyboardEvent<HTMLLIElement>, task: TaskDto): void;
  open: DetailOpen;
  move(task: TaskDto, to: number): void;
  moveToList(task: TaskDto, list: TaskListDto): void;
  picker(id: string, kind: PickerKind | null): void;
  position(task: TaskDto): { index: number; count: number };
  /** Sections of the list (for “Move to Section”) */
  sections(): SectionDto[];
  moveToSection(task: TaskDto, sectionId: string | null): void;
}

/** Tasks of a list by section: first without section, then by section in its order */
function groupBySection(tasks: TaskDto[], sections: SectionDto[]) {
  const known = new Set(sections.map((x) => x.id));
  const loose: TaskDto[] = [];
  const by = new Map<string, TaskDto[]>(sections.map((x) => [x.id, []]));
  for (const x of tasks) (x.sectionId && known.has(x.sectionId) ? by.get(x.sectionId)! : loose).push(x);
  return { loose, by };
}

export const ListSection = memo(function ListSection(props: ListSectionProps) {
  const rights = useRights();
  const rightsRef = useRef(rights);
  rightsRef.current = rights;
  const { projectId, list, sections } = props;
  // AF02: tasks just checked off stop until the pointer leaves the list
  const lingering = useLingering(list.id);
  const tasks = useMemo(() => withLingering(props.tasks, lingering), [props.tasks, lingering]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [picker, setPicker] = useState<{ id: string; kind: PickerKind } | null>(null);
  const [addingSection, setAddingSection] = useState(false);
  const root = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const pendingList = list.id.startsWith('tmp-');
  const { loose, by } = useMemo(() => groupBySection(tasks, sections), [tasks, sections]);
  // Display order (for keyboard and move): without section, then the sections
  const display = useMemo(() => (sections.length ? [...loose, ...sections.flatMap((x) => by.get(x.id) ?? [])] : tasks), [tasks, sections, loose, by]);
  const lastLooseId = loose.at(-1)?.id;
  // Empty lists are a storage target when dragging between lists
  const drop = useDroppable({ id: `list:${list.id}`, data: { listId: list.id, sectionId: null }, disabled: pendingList });
  const latest = useRef({ tasks: display, list, sections, onOpen: props.onOpen, fixedOrder: props.fixedOrder });
  latest.current = { tasks: display, list, sections, onOpen: props.onOpen, fixedOrder: props.fixedOrder };

  // Focus after moving/delete to the correct line
  useEffect(() => {
    if (!focusId) return;
    const el = root.current?.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(focusId)}"]`);
    if (el) {
      el.focus();
      setFocusId(null);
    }
  }, [focusId, tasks]);

  const tabbableId = activeId && tasks.some((x) => x.id === activeId) ? activeId : display[0]?.id;
  // Same IDs → Same array: otherwise, dnd-kit re-records all rows of the list every time it changes
  const idKey = display.map((x) => x.id).join(',');
  const itemIds = useMemo(() => (idKey ? idKey.split(',') : []), [idKey]);

  const actions = useMemo<RowActions>(() => {
    const known = () => new Set(latest.current.sections.map((x) => x.id));
    const sectionOf = (x: TaskDto | undefined) => (x?.sectionId && known().has(x.sectionId) ? x.sectionId : null);
    /**
     * Move to an index of the display (drawing, keyboard, menu share this path) and across a section boundary, the
     * task changes to the section of its new predecessor.
     */
    const moveToIndex = (task: TaskDto, to: number) => {
      if (latest.current.fixedOrder) return;
      const { tasks, list } = latest.current;
      const from = tasks.findIndex((x) => x.id === task.id);
      if (from < 0 || to < 0 || to >= tasks.length || from === to) return;
      const ordered = arrayMove(tasks, from, to);
      const prev = ordered[to - 1];
      const next = ordered[to + 1];
      // Down: section of the skipped predecessor; up: the skipped successor
      const section = to > from ? sectionOf(prev) : sectionOf(next);
      void moveTask(task, list.id, prev && sectionOf(prev) === section ? prev : null, next && sectionOf(next) === section ? next : null, section);
      setFocusId(task.id);
    };
    return {
      edit: (id) => setEditingId(id),
      editDone: (id) => {
        setEditingId(null);
        setFocusId(id);
      },
      focus: (id) => setActiveId(id),
      open: (id, tab) => {
        release([id]);
        latest.current.onOpen(id, tab);
      },
      move: moveToIndex,
      moveToList: (task, l) =>
        void loadUndo().then((m) => m.moveTaskUndoable(task, l.id, null, null, undefined, neighbours(latest.current.tasks.filter((x) => x.sectionId === task.sectionId), task), t('feedback.moved', { title: task.title, target: listName(l) }))),
      picker: (id, kind) => {
        setPicker(kind ? { id, kind } : null);
        if (!kind) setFocusId(id);
      },
      position: (task) => ({ index: latest.current.tasks.findIndex((x) => x.id === task.id), count: latest.current.tasks.length }),
      sections: () => latest.current.sections,
      moveToSection: (task, sectionId) => {
        const target = latest.current.tasks.filter((x) => x.id !== task.id && sectionOf(x) === sectionId);
        void moveTask(task, latest.current.list.id, target.at(-1) ?? null, null, sectionId);
      },
      keyDown: (e, task) => {
        if (e.target !== e.currentTarget) return;
        const { tasks } = latest.current;
        const index = tasks.findIndex((x) => x.id === task.id);
        const go = (i: number) => {
          const target = tasks[Math.max(0, Math.min(tasks.length - 1, i))];
          if (target) {
            setActiveId(target.id);
            setFocusId(target.id);
          }
          return target;
        };
        const key = e.key;
        const pending = task.id.startsWith('tmp-');
        // Guests (P15): without "editing" only view and note (with "do it"); never delete
        const r = rightsRef.current;
        if (!r.edit && (e.altKey || e.shiftKey || ![...['ArrowDown', 'ArrowUp', 'j', 'k', 'Home', 'End', 'Enter', 'h'], ...(r.execute ? [' ', 'x'] : [])].includes(key))) return;
        if (!r.remove && (key === 'Delete' || key === 'Backspace')) return;
        let handled = true;
        if (e.altKey && key === 'ArrowUp') moveToIndex(task, index - 1);
        else if (e.altKey && key === 'ArrowDown') moveToIndex(task, index + 1);
        else if (e.shiftKey && (key === 'ArrowDown' || key === 'ArrowUp')) {
          // Extend selection by keyboard (package P8)
          const target = go(index + (key === 'ArrowDown' ? 1 : -1));
          if (!pending) selection.add(task.id, ...(target && !target.id.startsWith('tmp-') ? [target.id] : []));
        } else if (key === 'ArrowDown' || key === 'j') go(index + 1);
        else if (key === 'ArrowUp' || key === 'k') go(index - 1);
        else if (key === 'Home') go(0);
        else if (key === 'End') go(tasks.length - 1);
        else if (pending) handled = false;
        else if (key === ' ' || key === 'x') {
          // Done disappears from the open list: focus on the neighbor line so that the keyboard continues to work
          if (!task.completedAt) go(index + 1 < tasks.length ? index + 1 : index - 1);
          void setCompleted(task, !task.completedAt).catch(() => {});
        } else if (key === 'Enter') latest.current.onOpen(task.id);
        else if (key === 'F2' || key === 'e') setEditingId(task.id);
        else if (key === 'f') setPicker({ id: task.id, kind: 'due' });
        else if (key === 'z') setPicker({ id: task.id, kind: 'people' });
        else if (key === 'p') setPicker({ id: task.id, kind: 'priority' });
        else if (key === 'l') setPicker({ id: task.id, kind: 'labels' });
        // AF04/AF05: small workspaces by keyboard
        // Approval 0.49 F04: even without existing entries – then opens the small window with an empty input field
        else if (key === 'u' && !task.parentId) setPicker({ id: task.id, kind: 'subtasks' });
        else if (key === 'c') setPicker({ id: task.id, kind: 'checklist' });
        else if (key === 'h') pinForToday(task);
        else if (key === 'Delete' || key === 'Backspace') {
          go(index + 1 < tasks.length ? index + 1 : index - 1);
          void archiveTask(task);
        } else if (key === 'n') input.current?.focus();
        else handled = false;
        if (handled) e.preventDefault();
      },
    };
  }, []);

  const rows = (items: TaskDto[]) =>
    items.map((task) => (
      <TaskRow
        key={rowKey(task.id)}
        task={task}
        members={props.members}
        labels={props.labels}
        lists={props.lists}
        currentList={list}
        tabbable={task.id === tabbableId}
        lingering={lingering.includes(task)}
        editing={editingId === task.id}
        picker={picker?.id === task.id ? picker.kind : null}
        actions={actions}
        staged={props.staged}
        fixedOrder={props.fixedOrder}
      />
    ));

  const listDisplay = useShown();
  const showAddSection = addingSection || !!props.addingSection;
  const endAddSection = () => {
    setAddingSection(false);
    props.onSectionAddDone?.();
  };
  // Total approval 0.58: who is not allowed to create, does not see an empty list (do not display empty structures)
  if (!rights.edit && props.showHeading && props.tasks.length === 0 && !(props.doneCount ?? 0) && !sections.length) return null;

  return (
    <section
      ref={root}
      data-file-task-list={list.id}
      className={listDisplay.tint && list.color ? 'rounded-xl p-3' : undefined}
      style={listDisplay.tint && list.color ? {backgroundColor:`color-mix(in srgb, ${list.color} 8%, transparent)`} : undefined}
      aria-label={props.showHeading ? listName(list) : t('list.default')}
      onPointerLeave={(e) => {
        if (e.pointerType === 'mouse' && lingering.length) release(lingering.map((x) => x.id));
      }}
    >
      {(props.showHeading || !!list.color || !!list.icon) && <ListHeading list={list} lists={props.lists} hasAreas={props.hasAreas} openCount={props.tasks.length} done={props.doneCount ?? 0} total={props.totalCount ?? 0} onAddSection={() => setAddingSection(true)} />}
      {props.tasks.length === 0 && !props.showHeading && !sections.length && <p className="mb-3 text-sm text-zinc-500">{t('task.empty')}</p>}
      <SortableContext items={itemIds} strategy={verticalListSortingStrategy}>
        <ul
          ref={drop.setNodeRef}
          className={`divide-y divide-zinc-100 rounded-lg dark:divide-zinc-800 ${loose.length === 0 && (props.showHeading || sections.length) ? 'min-h-6' : ''} ${drop.isOver ? 'bg-zinc-100 dark:bg-zinc-900' : ''}`}
          aria-describedby="task-keys"
        >
          {rows(loose)}
        </ul>
        {pendingList ? (
          <p className="px-3 py-2 text-sm text-zinc-500">{t('list.pending')}</p>
        ) : (
          rights.edit && <AddTaskInput projectId={projectId} listId={list.id} inputRef={input} autoFocus={props.autoFocus} onArrowUp={() => lastLooseId && setFocusId(lastLooseId)} />
        )}
        {sections.map((sec, i) => (
          <SectionBlock key={sec.id} projectId={projectId} list={list} section={sec} sections={sections} index={i} tasks={by.get(sec.id) ?? NO_TASKS} onFocusRow={setFocusId}>
            {rows(by.get(sec.id) ?? NO_TASKS)}
          </SectionBlock>
        ))}
      </SortableContext>
      {showAddSection && (
        <div className="mt-3 flex">
          <InlineName
            value=""
            label={t('section.namePlaceholder')}
            onDone={(name) => {
              endAddSection();
              if (name) void createSection(projectId, list.id, name).catch(() => {});
            }}
          />
        </div>
      )}
    </section>
  );
});

const NO_TASKS: TaskDto[] = [];

/**
 * Section in a list (package P8): heading (tap name renamed), menu (move, resolve), own input line. Empty
 * sections are the placement destination when dragged. Resolution is the way back: tasks remain.
 */
function SectionBlock(p: { projectId: string; list: TaskListDto; section: SectionDto; sections: SectionDto[]; index: number; tasks: TaskDto[]; onFocusRow: (id: string) => void; children: ReactNode }) {
  const rights = useRights();
  const { section, sections, index } = p;
  const [editing, setEditing] = useState(false);
  const drop = useDroppable({ id: `section:${section.id}`, data: { listId: p.list.id, sectionId: section.id } });
  const lastId = p.tasks.at(-1)?.id;
  return (
    <div role="group" aria-label={section.name} data-file-task-section={section.id} className="mt-4">
      <div className="flex items-center gap-1 border-b border-zinc-200 pb-0.5 dark:border-zinc-800">
        {editing ? (
          <InlineName
            value={section.name}
            label={t('section.nameLabel', { name: section.name })}
            className="text-sm font-semibold"
            onDone={(name) => {
              setEditing(false);
              if (name && name !== section.name) renameSection(p.projectId, section, name);
            }}
          />
        ) : (
          <h3 className="min-w-0 flex-1">
            <button type="button" disabled={!rights.manage} onClick={() => setEditing(true)} className="max-w-full truncate rounded-lg px-1 text-left text-sm font-semibold hover:bg-zinc-100 disabled:hover:bg-transparent dark:hover:bg-zinc-800">
              {section.name}
            </button>
            <span className="ml-1 text-xs text-zinc-500">{p.tasks.length || ''}</span>
          </h3>
        )}
        {rights.manage && <Menu small label={t('section.menu', { name: section.name })} trigger={<MoreHorizontal className="size-4" aria-hidden />}>
          <MenuItem onSelect={() => setEditing(true)}>{t('section.rename')}</MenuItem>
          <MenuItem disabled={index === 0} onSelect={() => moveSection(p.projectId, section, sections, index - 1)}>
            {t('section.up')}
          </MenuItem>
          <MenuItem disabled={index >= sections.length - 1} onSelect={() => moveSection(p.projectId, section, sections, index + 1)}>
            {t('section.down')}
          </MenuItem>
          <MenuSeparator />
          <MenuItem onSelect={() => dissolveSection(p.projectId, section)}>{t('section.dissolve')}</MenuItem>
        </Menu>}
      </div>
      <ul ref={drop.setNodeRef} className={`min-h-6 divide-y divide-zinc-100 rounded-lg dark:divide-zinc-800 ${drop.isOver ? 'bg-zinc-100 dark:bg-zinc-900' : ''}`}>
        {p.children}
      </ul>
      {rights.edit && <AddTaskInput
        projectId={p.projectId}
        listId={p.list.id}
        sectionId={section.id}
        draftKey={`add.${p.list.id}.${section.id}`}
        placeholder={t('section.addTask', { name: section.name })}
        onArrowUp={() => lastId && p.onFocusRow(lastId)}
      />}
    </div>
  );
}

/**
 * Heading of a list – only visible if there is more than one (Rule R6). Tap name renames; sorts and merges the
 * menu (return for “Add list” with query).
 */
const ListAppearance = lazy(() => import('./ListAppearance.js'));
function ListHeading(p: { list: TaskListDto; lists: TaskListDto[]; hasAreas?: boolean; openCount: number; done: number; total: number; onAddSection: () => void }) {
  const { list, lists, openCount, onAddSection } = p;
  const shown = useShown();
  const [appearance,setAppearance] = useState(false);
  const rights = useRights();
  const [editing, setEditing] = useState(false);
  const [mergeTarget, setMergeTarget] = useState<TaskListDto | null>(null);
  const [merging, setMerging] = useState(false);
  const index = lists.findIndex((l) => l.id === list.id);
  const pending = list.id.startsWith('tmp-');
  return (
    <div className="mb-1 flex items-center gap-1">
      {appearance && <Sheet open title={t('listAppearance.title')} onClose={()=>setAppearance(false)}><Suspense fallback={null}><ListAppearance list={list} onDone={()=>setAppearance(false)}/></Suspense></Sheet>}
      {editing ? (
        <InlineName
          value={listName(list)}
          label={t('list.nameLabel', { name: listName(list) })}
          className="text-lg font-semibold"
          onDone={(name) => {
            setEditing(false);
            if (name && name !== list.name) renameList(list, name);
          }}
        />
      ) : (
        <h2 className="flex min-w-0 flex-1 items-center gap-2">
          <button type="button" disabled={pending || !rights.manage} onClick={() => setEditing(true)} className="min-w-0 max-w-full truncate rounded-lg px-1 text-left text-lg font-semibold hover:bg-zinc-100 disabled:hover:bg-transparent dark:hover:bg-zinc-800">
            <StatusBadge status={{name:listName(list),color:list.color??null,icon:list.icon}} mode={shown.heading??'title'} header colorMode="both"/>
          </button>
          <AreaOriginChip areaId={list.areaId} />
        </h2>
      )}
      <ListProgress done={p.done} total={p.total} name={listName(list)} />
      {!pending && rights.manage && (
        <Menu label={t('list.menu', { name: listName(list) })} trigger={<MoreHorizontal className="size-5" aria-hidden />}>
          {/* 0.150 (ADR 0152): 1 Edit · 2 Organize · 5 Remove (Merge resolves the list) */}
          <MenuGroups
            groups={[
              {
                key: 'open',
                items: (
                  <>
                    <MenuItem onSelect={() => setEditing(true)}>{t('list.rename')}</MenuItem>
                    <MenuItem onSelect={() => setAppearance(true)}>{t('listAppearance.title')}</MenuItem>
                    <MenuItem onSelect={() => setTimeout(onAddSection, 0)}>{t('section.add')}</MenuItem>
                    <MenuItem onSelect={() => setTimeout(() => openTaskImport({ projectId: list.projectId, listId: list.id }), 0)}>{t('import.menu')}</MenuItem>
                  </>
                ),
              },
              {
                key: 'organize',
                items: (
                  <>
                    {openCount > 0 && <MenuItem onSelect={() => selection.enter()}>{t('select.enter')}</MenuItem>}
                    {p.hasAreas && (
                      <MenuItem onSelect={() => setTimeout(() => areaPicker.open({ kind: 'list', projectId: list.projectId, id: list.id, name: listName(list), areaId: list.areaId }), 0)}>{t('areas.assign')}</MenuItem>
                    )}
                    <MenuItem disabled={index <= 0} onSelect={() => moveList(list, lists, index - 1)}>
                      {t('list.up')}
                    </MenuItem>
                    <MenuItem disabled={index >= lists.length - 1} onSelect={() => moveList(list, lists, index + 1)}>
                      {t('list.down')}
                    </MenuItem>
                  </>
                ),
              },
              {
                key: 'remove',
                items: lists.some((l) => l.id !== list.id && !l.id.startsWith('tmp-')) && (
                  <MenuItem onSelect={() => setTimeout(() => setMerging(true), 0)} data-menu-action="merge">
                    {t('list.mergeMenu')}
                  </MenuItem>
                ),
              },
            ]}
          />
        </Menu>
      )}
      {merging && (
        <Suspense fallback={null}>
          <TargetPicker
            title={t('list.mergePick', { name: listName(list) })}
            options={lists.filter((l) => !l.id.startsWith('tmp-')).map((l) => ({ id: l.id, label: listName(l), current: l.id === list.id }))}
            onPick={(id) => setMergeTarget(lists.find((l) => l.id === id) ?? null)}
            onClose={() => setMerging(false)}
          />
        </Suspense>
      )}
      <ConfirmDialog
        open={!!mergeTarget}
        onClose={() => setMergeTarget(null)}
        title={t('list.mergeTitle')}
        confirm={t('list.mergeConfirm')}
        onConfirm={() => mergeTarget && mergeList(list, mergeTarget)}
      >
        <p>{mergeTarget && t('list.mergeText', { from: listName(list), to: listName(mergeTarget) })}</p>
        <p className="text-zinc-500">{t('board.cards', { n: openCount })}</p>
      </ConfirmDialog>
    </div>
  );
}

/** Progress of a list: done by total (counters come with the snapshot), only if there are tasks */
function ListProgress({ done, total, name }: { done: number; total: number; name: string }) {
  const rings = useInsights('tasks');
  const lively = useLively();
  // ADR 0248: a list is completely done – show calmly once (ring lights up short, note); only at the transition
  const prev = useRef({ done, total });
  const [cheer, setCheer] = useState(false);
  useEffect(() => {
    const was = prev.current;
    prev.current = { done, total };
    if (lively && total > 0 && done === total && was.total > 0 && was.done < was.total && total === was.total) {
      setCheer(true);
      toast(t('feedback.listDone', { name }), { kind: 'success', ms: 5000 });
      const id = setTimeout(() => setCheer(false), 1600);
      return () => clearTimeout(id);
    }
  }, [done, total, lively, name]);
  if (!total) return null;
  const pct = Math.round((done / total) * 100);
  return (
    <span className="flex shrink-0 items-center gap-2 px-1 text-xs text-zinc-500" aria-label={t('list.progress', { done, n: total })} title={t('list.progress', { done, n: total })} data-list-progress={pct}>
      {/* ADR 0246: with insights on a small ring, otherwise the quiet line */}
      {rings ? (
        <span className={cheer ? 'list-cheer inline-grid rounded-full' : 'inline-grid'}><Ring value={done} max={total} size={18} stroke={3} /></span>
      ) : (
        <span className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-zinc-200 sm:block dark:bg-zinc-800" aria-hidden>
          <span className="block h-full rounded-full bg-[var(--color-accent)]" style={{ width: `${pct}%` }} />
        </span>
      )}
      <span aria-hidden>
        {done}/{total}
      </span>
    </span>
  );
}

/** Marking out My Day from the Project (personally, invisible to others) */
function pinForToday(task: TaskDto) {
  setPinned(task, true);
  toast(t('myday.pinnedToast', { title: task.title }));
}

/** Edit name directly: Enter/Leave saves, Esc discards */
export function InlineName({ value, label, className, onDone }: { value: string; label: string; className?: string; onDone: (v: string | null) => void }) {
  const [v, setV] = useState(value);
  const finished = useRef(false);
  const finish = (result: string | null) => {
    if (finished.current) return;
    finished.current = true;
    onDone(result);
  };
  return (
    <input
      autoFocus
      value={v}
      aria-label={label}
      maxLength={120}
      onChange={(e) => setV(e.target.value)}
      onFocus={(e) => e.target.select()}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) finish(v.trim() || null);
        else if (e.key === 'Escape') finish(null);
      }}
      onBlur={() => finish(v.trim() || null)}
      className={`min-h-10 min-w-0 flex-1 rounded-lg border border-zinc-300 bg-white px-2 dark:border-zinc-700 dark:bg-zinc-900 ${className ?? ''}`}
    />
  );
}

/**
 * Enter field with its own state: Tap only redraws this field, not the entire list.
 */
export function AddTaskInput(props: {
  projectId: string;
  listId: string;
  statusId?: string;
  completed?: boolean;
  inputRef?: React.RefObject<HTMLInputElement | null>;
  autoFocus?: boolean;
  onArrowUp?: () => void;
  placeholder?: string;
  draftKey?: string;
  /** Section in the list (package P8) */
  sectionId?: string;
  /** Audit F04: Create the (still missing) list before the first creation – runs in the starting basket before */
  ensureList?: () => void;
}) {
  // Draft: Half Typed Survives Reload; Rejected Titles Come Back Here
  const [draft, setDraft] = useDraftText(props.draftKey ?? `add.${props.listId}`);

  function submit(titles: string[], dueDate?: string) {
    props.ensureList?.();
    // Error is reported by the starting basket itself and returns the text to the field
    if (titles.length === 1 || props.statusId) {
      for (const title of titles) void createTask(props.projectId, props.listId, title, { statusId: props.statusId, completed: props.completed, sectionId: props.sectionId, dueDate }).catch(() => {});
    } else void createTasks(props.projectId, props.listId, titles, props.sectionId).catch(() => {});
  }

  // 0.313: “... until Friday”, “... on 5.3.”, “... @ tomorrow” at the end of the title becomes due – always with visible preview;
  // “Leave as text” applies to this very text
  const calendar = useWorkCalendar(props.projectId);
  const [keepText, setKeepText] = useState<string | null>(null);
  const due = draft.trim() && keepText !== draft ? splitDueSuffix(draft, calendar.today, calendar.isHoliday) : null;

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowUp' && !draft && props.onArrowUp) {
      e.preventDefault();
      props.onArrowUp();
      return;
    }
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    e.preventDefault();
    const title = draft.trim();
    if (!title) return;
    setDraft(''); // Empty immediately: continue writing without waiting
    setKeepText(null);
    if (due) submit([due.title], due.dueDate);
    else submit([title]);
  }

  /**
   * 0.63 (ADR 0057): Several lines are inserted → ask first (“create tasks”, “check...”, “as a task”). Labels,
   * events and checklists in the text are recognized.
   */
  const [pasted, setPasted] = useState<string | null>(null);
  function onPaste(e: ClipboardEvent<HTMLInputElement>) {
    if (draft.trim()) return; // Insert normal in the started text
    const text = e.clipboardData.getData('text');
    if (!maybeSeveral(text)) return;
    e.preventDefault();
    setPasted(text);
  }

  const label = props.placeholder ?? t('task.add');
  const hintId = `hint-${props.listId}-${props.statusId ?? props.sectionId ?? 'l'}`;
  return (
    <>
      <input
        ref={props.inputRef}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        placeholder={label}
        aria-label={label}
        aria-describedby={hintId}
        autoFocus={props.autoFocus}
        maxLength={TASK_TITLE_MAX}
        className="mt-1 min-h-11 w-full rounded-lg border border-transparent bg-transparent px-3 text-sm placeholder:text-zinc-400 hover:border-zinc-200 focus:border-zinc-300 focus:bg-white dark:hover:border-zinc-800 dark:focus:border-zinc-700 dark:focus:bg-zinc-900"
      />
      <p id={hintId} className="sr-only">
        {t('task.addHint')}
      </p>
      {due && (
        <p className="flex flex-wrap items-center gap-x-2 px-3 pt-1 text-xs text-zinc-500" aria-live="polite" data-quick-due="">
          <span>{t('task.addDue', { day: formatDue(due.dueDate), phrase: due.phrase })}</span>
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => setKeepText(draft)} className="min-h-8 rounded-md px-1 font-medium text-[var(--color-accent-text)] hover:underline">
            {t('task.addDueKeep')}
          </button>
        </p>
      )}
      {pasted !== null && (
        <Suspense fallback={null}>
          <PastePrompt
            projectId={props.projectId}
            listId={props.listId}
            statusId={props.statusId}
            sectionId={props.sectionId}
            text={pasted}
            ensureList={props.ensureList}
            onDone={() => setPasted(null)}
            onSingle={(title) => {
              setPasted(null);
              submit([title.slice(0, TASK_TITLE_MAX)]);
            }}
            onCancel={() => {
              // Back to the field (an input field has no rows: rows become " · ")
              setDraft(pasted.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join(' · '));
              setPasted(null);
              props.inputRef?.current?.focus();
            }}
          />
        </Suspense>
      )}
    </>
  );
}

export interface RowProps {
  task: TaskDto;
  members: ProjectMemberDto[];
  labels?: LabelDto[];
  lists: TaskListDto[];
  currentList: TaskListDto;
  tabbable: boolean;
  editing: boolean;
  picker: PickerKind | null;
  actions: RowActions;
  /** Done: no order, no pulling */
  fixedOrder?: boolean;
  /** AF02: just done, stays short in his place */
  lingering?: boolean;
  /** Stage D: without `useSortable` (first stage of construction) */
  staged?: boolean;
}

type SortableBits = Pick<ReturnType<typeof useSortable>, 'setNodeRef' | 'listeners' | 'transform' | 'transition' | 'isDragging'>;
const NO_SORT: SortableBits = { setNodeRef: () => {}, listeners: undefined, transform: null, transition: undefined, isDragging: false };

/**
 * Stage D (performance on mobile phone): `useSortable` costs per line noticeable time (registration on
 * dnd-kit). The first visible level of a list builds lines without drag registration; in the next,
 * interruptible step, all lines are registered. Drag is only possible after the first image – a few
 * milliseconds later.
 */
export const TaskRow = memo(function TaskRow(p: RowProps) {
  return p.staged ? <RowShell p={p} sort={NO_SORT} draggable={false} /> : <SortableRow {...p} />;
});

function SortableRow(p: RowProps) {
  const rights = useRights();
  const areaDrop = useTaskAreaDropEnabled();
  const still = p.task.id.startsWith('tmp-') || p.editing || (p.fixedOrder && !areaDrop) || p.lingering || !rights.edit;
  const sort = useSortable({ id: p.task.id, data: { listId: p.task.listId }, disabled: still });
  return <RowShell p={p} sort={sort} draggable={!still} />;
}

/** Pure touch device? Determine once per session (not call `matchMedia` per line) */
let touchCache: boolean | null = null;
const isTouch = () => (touchCache ??= touchOnly());

/** After a drag, do not evaluate a click (AF02: “A drag does not open a detail window after letting go”) */
let draggedAt = 0;
export const noteDragEnd = () => {
  draggedAt = Date.now();
};
/** Click on a free area of the line (not on buttons, fields, links, menus) */
const isFreeArea = (target: EventTarget | null, row: HTMLElement) => {
  const el = target as HTMLElement | null;
  return !!el && row.contains(el) && !el.closest('button, a, input, textarea, select, label, [role="menu"], [role="menuitem"], [role="dialog"]');
};

function RowShell({ p, sort: sortable, draggable }: { p: RowProps; sort: SortableBits; draggable: boolean }) {
  const { task, actions } = p;
  const rights = useRights();
  const pending = task.id.startsWith('tmp-');
  const done = !!task.completedAt;
  const still = !draggable;
  const display = useShown();
  const statuses = useContext(StatusContext);
  const rowColor = display.rowColor === 'status' ? statuses.find(s=>s.id===task.statusId)?.color : display.rowColor === 'list' ? p.currentList.color : null;
  const style = { transform: DndCSS.Transform.toString(sortable.transform), transition: sortable.transition, backgroundColor: rowColor ? `color-mix(in srgb, ${rowColor} 10%, transparent)` : undefined };
  const selected = useSelected(task.id);
  // U02: in selection mode, each line has its own selection box (separate from the completed hook)
  const selecting = useSelectionMode() && !pending && (!p.fixedOrder || !done) && !rights.guest;
  // The line redraws with each list change (dnd-kit) – re-form caption only with a changed title
  const label = useMemo(() => t('task.row', { title: task.title, state: done ? t('task.rowDone') : '' }), [task.title, done]);
  // AF02: on the desktop only the handle pulls (open title and area, text can be marked); on the touch device the
  // whole line after long pressing – without Hover there would not be a grip
  const touch = isTouch();
  // Performance: showing the grip only when the line is “hot” (hover/focus) – not 200 buttons in stock
  const [hot, setHot] = useState(false);
  // Pointer above the line – by event instead of CSS-`hover`: Tailwind 4 switches `hover:` only at `(hover: hover)`,
  // Devices with touchscreen and mouse/pen often do not report this – the handle and pen remained invisible there.
  const [over, setOver] = useState(false);

  return (
    <li
      ref={sortable.setNodeRef}
      style={style}
      {...(touch ? sortable.listeners : {})}
      data-task-id={task.id}
      data-row-ready={p.staged ? undefined : ''}
      data-row-over={over || undefined}
      data-row-touch={touch || undefined}
      tabIndex={p.tabbable ? 0 : -1}
      onFocus={(e) => {
        if (!touch) setHot(true);
        if (e.target === e.currentTarget) actions.focus(task.id);
      }}
      onPointerEnter={touch ? undefined : (e) => {
        setHot(true);
        if (e.pointerType !== 'touch') setOver(true);
      }}
      onPointerLeave={touch ? undefined : () => setOver(false)}
      onKeyDown={(e) => actions.keyDown(e, task)}
      // Multiple selection (package P8): Ctrl/➳+Click, Switch+Click, in the selection mode of each tap – has priority over opening
      onClickCapture={(e) => {
        if (pending || p.fixedOrder || rights.guest || !e.currentTarget.contains(e.target as Node)) return;
        const mod = e.ctrlKey || e.metaKey;
        if (!mod && !e.shiftKey && !selection.mode) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey && selection.size) selection.range(task.id);
        else selection.toggle(task.id);
      }}
      // AF02: free line area opens like the title – no invisible area above other buttons
      onClick={(e) => {
        if (pending || p.editing || Date.now() - draggedAt < 400 || !isFreeArea(e.target, e.currentTarget)) return;
        if (window.getSelection()?.toString()) return; // Text marked: do not open
        actions.open(task.id);
      }}
      aria-label={label}
      aria-selected={selected || undefined}
      className={`group relative flex cursor-pointer items-center gap-1 rounded-lg py-0.5 outline-none max-sm:[&_[data-empty-meta]]:hidden transition-colors duration-[var(--motion-hover)] focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] motion-reduce:transition-none ${
        sortable.isDragging ? 'z-10 bg-white shadow-lg dark:bg-zinc-900' : selected ? 'bg-[var(--color-accent)]/10 shadow-[inset_3px_0_0_var(--color-accent)] dark:bg-[var(--color-accent)]/20' : 'hover:bg-zinc-50 focus-within:bg-zinc-50 focus-visible:bg-zinc-100 dark:hover:bg-zinc-900/60 dark:focus-within:bg-zinc-900/60 dark:focus-visible:bg-zinc-900'
      } ${p.lingering ? 'opacity-70' : ''} ${pending ? 'row-in' : ''}`}
    >
      {/* AF02: Handle to pull – appears on Hover/Focus left outside the line, does not postpone anything */}
      {!touch && !still && (hot || sortable.isDragging) && (
        <button
          type="button"
          tabIndex={-1}
          {...sortable.listeners}
          aria-label={t('task.dragHandle', { title: task.title })}
          title={t('task.dragHint')}
          className={`absolute top-1/2 -left-5 grid h-9 w-5 -translate-y-1/2 cursor-grab place-items-center rounded text-zinc-400 ${over || sortable.isDragging ? 'opacity-100' : 'opacity-0'} group-focus-within:opacity-100 hover:text-zinc-700 active:cursor-grabbing dark:hover:text-zinc-200`}
        >
          <GripVertical className="size-4" aria-hidden />
        </button>
      )}
      <AccentBar accent={task.accent} className="inset-y-1.5 left-0 w-[3px] rounded-full" />
      {selecting && (
        <button type="button" role="checkbox" aria-checked={selected} aria-label={t('select.row', { title: task.title })} data-select-box="" className="grid size-11 shrink-0 place-items-center rounded-lg">
          <span className={`grid size-5 place-items-center rounded-full border-2 ${selected ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-white' : 'border-zinc-400 dark:border-zinc-500'}`}>
            {selected && <Check className="size-3.5" strokeWidth={3} aria-hidden />}
          </span>
        </button>
      )}
      <RowBody task={task} actions={actions} members={p.members} labels={p.labels} lists={p.lists} currentList={p.currentList} editing={p.editing} picker={p.picker} fixedOrder={p.fixedOrder} touch={touch} hot={hot} over={over} />
    </li>
  );
}

/**
 * Contents of the line (performance, audit F13): `useSortable` re-creates all lines (context of dnd-kit) with
 * each change of the list. The content is dependent only on stable props and remains unaffected – only `<li>`
 * changes with shift.
 */
const RowBody = memo(function RowBody(p: Omit<RowProps, 'tabbable'> & { touch: boolean; hot: boolean; over: boolean }) {
  const { task, actions, touch, hot, over } = p;
  const rights = useRights();
  const pending = task.id.startsWith('tmp-');
  const done = !!task.completedAt;
  // W04: Density, title break and visible information of the selected presentation
  const shown = useShown();
  const compact = shown.density === 'compact';
  const [moving, setMoving] = useState(false);
  return (
    <>
      {/* W02: without processing right only display of the state, no locked checkbox */}
      {!rights.execute && !pending ? <DoneMark task={task} className={compact ? 'size-11 pointer-fine:size-9' : 'size-11'} /> : (
      <label className={`flex size-11 shrink-0 cursor-pointer items-center justify-center ${compact ? 'pointer-fine:size-9' : ''}`} onPointerDown={(e) => e.stopPropagation()}>
        <input
          type="checkbox"
          tabIndex={-1}
          checked={done}
          disabled={pending}
          onChange={(e) => {
            // AF13: Check marks briefly confirm (only on own use, not when displaying)
            e.currentTarget.dataset.pop = '';
            // AF02: just finished stops (the next checkbox does not slip under the pointer)
            if (!done) {
              if (!p.fixedOrder) linger(task);
              const r = setCompleted(task, true);
              trackDone(task.id, r);
              void r.catch(() => {});
            } else {
              release([task.id]);
              // Stage D: just take back the ticked off – against the confirmed status, not the snapshot of the line
              void latestDone(task).then((fresh) => setCompleted(fresh, false)).catch(() => {});
            }
          }}
          aria-label={t('task.toggle', { title: task.title })}
          className="size-5 cursor-pointer accent-[var(--color-accent)]"
        />
      </label>
      )}
      {shown.props.has('cover') && task.cover && <TaskCover task={task} decorative className="size-8 shrink-0 rounded" />}
      {/* Audit F03: on mobile phone title first (up to two lines), information below; from sm on a line */}
      {/* 0.338.0: compact on mobile – title above over full width, status, fields and data together in one line below */}
      <div className="flex min-w-0 flex-1 max-sm:flex-wrap max-sm:items-center max-sm:gap-x-2 max-sm:py-1 sm:flex-row sm:items-center">
        {shown.status && shown.status !== 'none' && <span className="mr-1 max-sm:order-1 sm:self-auto"><TaskStatusBadge id={task.statusId} mode={shown.status} /></span>}
        {p.editing ? (
          <TitleEditor task={task} onDone={() => actions.editDone(task.id)} />
        ) : (
          <button
            type="button"
            tabIndex={-1}
            // Audit 0.36 F06: Title opens; renaming via F2, alt-click, pen or menu
            onClick={(e) => (e.altKey && rights.edit ? actions.edit(task.id) : actions.open(task.id))}
            disabled={pending}
            data-task-title=""
            className={`min-h-11 min-w-0 text-left break-words ${compact ? 'pointer-fine:min-h-9' : ''} ${shown.wrap ? 'py-2 sm:py-2' : 'max-sm:line-clamp-2 max-sm:my-2 max-sm:min-h-0 sm:truncate'} max-sm:order-0 max-sm:basis-full ${done ? 'text-zinc-500 line-through dark:text-zinc-400' : ''} ${pending ? 'opacity-60' : ''}`}
          >
            {task.parentTitle && <span data-parent-title="" className="block truncate text-xs font-normal text-zinc-500">{task.parentTitle}</span>}
            {task.title}
          </button>
        )}
        {/* Quickly renam with mouse: pen right next to the title, only at hover/focus of the line */}
        {!touch && hot && !pending && !p.editing && rights.edit && (
          <button
            type="button"
            tabIndex={-1}
            onClick={() => actions.edit(task.id)}
            aria-label={t('task.renameQuick', { title: task.title })}
            title={t('task.renameHint')}
            data-task-rename=""
            className={`ml-1 hidden size-8 shrink-0 place-items-center rounded-md text-zinc-400 ${over ? 'opacity-100' : 'opacity-0'} group-focus-within:opacity-100 hover:bg-zinc-100 hover:text-zinc-700 sm:grid dark:hover:bg-zinc-800 dark:hover:text-zinc-200`}
          >
            <Pencil className="size-3.5" aria-hidden />
          </button>
        )}
        {/* free area (open over the line) */}
        <span className="hidden min-h-11 flex-1 sm:block" aria-hidden />
        {/* ADR 0239: custom fields with names (in the field “Show on cards”) */}
        <CardFields task={task} className="max-sm:order-2 max-sm:pb-1 sm:max-w-[45%] sm:flex-nowrap sm:overflow-hidden" />
        {!pending && (
          <TaskMeta
            task={task}
            members={p.members}
            labels={p.labels}
            picker={p.picker}
            onPicker={(k) => (rights.edit || isPreview(k)) && actions.picker(task.id, k)}
            onOpen={actions.open}
            show={shown.props}
            className="flex items-center empty:hidden max-sm:order-3 max-sm:flex-wrap sm:shrink-0"
          />
        )}
      </div>
      {touch && !pending && !p.editing && rights.edit && (
        // Quickly renam on the touch device: no hover – pen always there, next to the menu (44 px)
        <button
          type="button"
          tabIndex={-1}
          onClick={() => actions.edit(task.id)}
          aria-label={t('task.renameQuick', { title: task.title })}
          data-task-rename=""
          className="grid size-11 shrink-0 place-items-center rounded-lg text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
        >
          <Pencil className="size-4" aria-hidden />
        </button>
      )}
      {!pending && (
        <>
          {/* ADR 0248: in a lively style, menu and arrow appear on the desktop only when driving over/focusing (CSS) */}
          <span className="contents" data-row-tool="">
          <Menu label={t('task.menu', { title: task.title })} trigger={<MoreHorizontal className="size-5" aria-hidden />}>
            {() => (
              <Suspense fallback={<p className="px-3 py-2 text-sm text-zinc-500">{t('common.loading')}</p>}>
                <TaskRowMenuItems task={task} p={p} onMove={() => setTimeout(() => setMoving(true), 0)} onPin={() => pinForToday(task)} />
              </Suspense>
            )}
          </Menu>
          </span>
          {moving && (
            <Suspense fallback={null}>
            <TargetPicker
              title={t('task.moveTitle', { title: task.title })}
              options={p.lists
                .filter((l) => !l.id.startsWith('tmp-'))
                .flatMap((l) => {
                  const here = l.id === p.currentList.id;
                  const own = here ? actions.sections() : [];
                  return [
                    { id: `l:${l.id}`, label: listName(l), depth: 0, current: here },
                    ...(own.length
                      ? [
                          { id: 's:', label: t('task.noSection'), depth: 1, hint: listName(l), current: !task.sectionId },
                          ...own.map((x) => ({ id: `s:${x.id}`, label: x.name, depth: 1, hint: listName(l), current: x.id === task.sectionId })),
                        ]
                      : []),
                  ];
                })}
              onPick={(id) => {
                if (id.startsWith('s:')) actions.moveToSection(task, id.slice(2) || null);
                else {
                  const l = p.lists.find((x) => `l:${x.id}` === id);
                  if (l && l.id !== p.currentList.id) actions.moveToList(task, l);
                }
              }}
              onClose={() => setMoving(false)}
            />
            </Suspense>
          )}
          <button
            type="button"
            tabIndex={-1}
            onClick={() => actions.open(task.id)}
            onPointerDown={(e) => e.stopPropagation()}
            aria-label={t('task.open')}
            data-row-tool=""
            className="grid size-11 shrink-0 place-items-center rounded-lg text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800"
          >
            <ChevronRight className="size-5" aria-hidden />
          </button>
        </>
      )}
    </>
  );
});

/**
 * Title directly in the line: Enter saves, Esc discards. Saves from the starting basket - the line is
 * immediately free again. In case of a real conflict, the note "Take over my version" offers.
 */
function TitleEditor({ task, onDone }: { task: TaskDto; onDone: () => void }) {
  const [value, setValue] = useState(task.title);
  const finished = useRef(false);

  function save() {
    if (finished.current) return;
    finished.current = true;
    const title = value.trim();
    if (title && title !== task.title) void updateTask(task, { title }, { title }).catch(() => {});
    onDone();
  }

  return (
    <span className="min-w-0 flex-1">
      <input
        autoFocus
        value={value}
        maxLength={TASK_TITLE_MAX}
        aria-label={t('task.editLabel', { title: task.title })}
        onChange={(e) => setValue(e.target.value)}
        onPointerDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            save();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            finished.current = true;
            onDone();
          }
        }}
        onBlur={save}
        className="min-h-10 w-full rounded-lg border border-zinc-300 bg-white px-2 dark:border-zinc-700 dark:bg-zinc-900"
      />
    </span>
  );
}
