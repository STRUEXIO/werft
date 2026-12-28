import { moveStatus } from './boardActions.js';
import { TaskAreaDropTargets, withAreaTargets, dropTaskInArea, useTaskAreaDropEnabled } from '../areas/TaskAreaDrop.js';
import { openTaskAreaMove } from './taskAreaMove.js';
import { Bar } from '../../ui/charts.js';
import { useInsights } from '../../platform/display.js';
import '../../i18n/deLazy.js';
import { Fragment, lazy, memo, startTransition, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { viewportHeight } from '../../platform/pointer.js';
import { DndContext, DragOverlay, closestCenter, closestCorners, pointerWithin, type DragEndEvent, type DragOverEvent, type CollisionDetection } from '@dnd-kit/core';
import { createPortal } from 'react-dom';
import { SortableContext, useSortable, horizontalListSortingStrategy, type SortingStrategy } from '@dnd-kit/sortable';
import { CSS as DndCSS } from '@dnd-kit/utilities';
import { Check, CheckCircle2, GripVertical, MoreHorizontal, Plus } from 'lucide-react';
import { COLUMN_WIDTH, useBoardHeight, useColumnResize, useColumnWidth } from './boardLayout.js';
import './board.css';

// ADR 0126: “Edit Column” (name and meaning) load only when opened
const ColumnSheet = lazy(() => import('./ColumnSheet.js').then((m) => ({ default: m.ColumnSheet })));
const ColumnAppearance = lazy(() => import('./ColumnAppearance.js').then((m) => ({ default: m.ColumnAppearance })));
// W-R05: Remove with pre-requisites previewed – loading only when opened
const RemoveColumnDialog = lazy(() => import('./RemoveColumnDialog.js').then((m) => ({ default: m.RemoveColumnDialog })));
import { DEFAULT_DISPLAY } from '@werft/contracts';
import type { ProjectDto, DisplayProp, LabelDto, ProjectMemberDto, TaskDto, TaskListDto, TaskStatusDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { useRights } from '../../platform/rights.js';
import { Menu, MenuGroups, MenuItem, MenuSeparator } from '../../ui/Menu.js';
const TargetPicker = lazy(() => import('../../ui/TargetPicker.js').then((m) => ({ default: m.TargetPicker })));
import { openTaskImport } from '../import/store.js';
import { Button } from '../../ui/ui.js';
import { TaskMeta, type DetailOpen, type PickerKind } from './Pickers.js';
import { overviewEnabled, setTaskPinned } from './projectActions.js';
import { selection, useSelected, useSelectionMode } from './selection.js';
import { createStatus, listName, renameStatus, setWipLimit } from './structureActions.js';
import { AreaOriginChip } from '../areas/areaOrigin.js';
import { CardFields } from './fieldView.js';
import { AddTaskInput, InlineName, useDragSensors } from './TaskList.js';
import { archiveTask, completionAfterStatus, setCompleted } from './taskActions.js';
import { DoneMark, toggleDone } from './DoneControl.js';
import { AccentBar, TaskCover } from './Cover.js';
import { StatusBadge } from './StatusBadge.js';
import { useShown, displayForList, displayStore, useDisplay, shownOfBoard, DisplayContext } from './display.js';
import { boardMoveUndoable, changeTask } from './taskUndo.js';
import { listStatuses } from './listWorkflow.js';
import { boardCompare, dropIndex } from './boardOrder.js';
import { openNextStep } from './nextStep.js';

/**
 * Board as a second view of the same tasks (package P4), ADR 0006: Columns = Status. No copy of data - list and
 * board read the same tasks, a change here is immediately visible in the list and vice versa. ADR 0172: Order
 * in a column = own board position per status ()`boardCompare`, also "Done" regardless of the order of the list
 * one Procedure from ()`boardMove`; the location comes from the geometry under the pointer (`dropAt`) – Line =
 * saved location. Without dragging: menu and alt + arrow keys.
 */
const PAGE = 50;

// First, the target under the pointer. Without hit (gap/outside), no strange target can be guessed.
const boardCollision: CollisionDetection = (args) => {
  if (String(args.active.id).startsWith('col:')) {
    return closestCenter({ ...args, droppableContainers: args.droppableContainers.filter(c => String(c.id).startsWith('col:')) });
  }
  if (!args.pointerCoordinates) return closestCorners(args);
  const hits = pointerWithin(args);
  const cards = hits.filter((x) => !String(x.id).startsWith('col:'));
  return cards.length ? cards : hits;
};

/** During the drag, all cards remain – the insert line shows the spot, nothing jumps under the pointer */
const noShift: SortingStrategy = () => null;

/** Pointer height from the triggering event (mouse or touch) plus displacement */
function pointerY(e: DragOverEvent | DragEndEvent): number | null {
  const a = e.activatorEvent as (MouseEvent & TouchEvent) | null;
  const start = a && 'touches' in a && a.touches?.length ? a.touches[0]!.clientY : a && 'clientY' in a ? a.clientY : null;
  if (start != null) return start + e.delta.y;
  const r = e.active.rect.current.translated;
  return r ? r.top + r.height / 2 : null;
}

export interface BoardProps {
  filtered?: boolean;
  project?: ProjectDto;
  projectId: string;
  statuses: TaskStatusDto[];
  lists: TaskListDto[];
  openTasks: TaskDto[];
  doneTasks: TaskDto[];
  members: ProjectMemberDto[];
  labels: LabelDto[];
  hasMoreDone: boolean;
  hasMoreOpen?: boolean;
  onMoreDone: () => void;
  onOpen: DetailOpen;
}

/** Change status with immediately matching display */
export function changeStatus(task: TaskDto, status: TaskStatusDto) {
  if (task.statusId === status.id) return;
  const completedAt = completionAfterStatus(task, status);
  void changeTask(task, { statusId: status.id }, { statusId: status.id, completedAt }, status.name).catch(() => {});
}

/**
 * Scrolling along when pulling: narrow edge area and gentle acceleration – otherwise on the mobile phone after
 * half a moment already at the end of the board (return from iPhone, 13.12.).
 */
const BOARD_AUTO_SCROLL = { threshold: { x: 0.1, y: 0.12 }, acceleration: 3 } as const;

export function Board(props: BoardProps) {
  const root = useRef<HTMLDivElement>(null);
  useBoardHeight(root);
  // Personal presentation can also require a separate board group in "All Lists".
  useDisplay(props.project ?? { id: props.projectId, display: DEFAULT_DISPLAY }, 'board');
  const groups = new Map<string, TaskListDto[]>();
  for (const list of props.lists) {
    const key = list.ownWorkflow || list.display || displayStore.personal(`${props.projectId}:${list.id}`).board ? list.id : 'project';
    groups.set(key, [...(groups.get(key) ?? []), list]);
  }
  return <div ref={root} className="kanban-groups" data-multiple={groups.size > 1}>{[...groups].map(([key, lists]) => <ListBoard key={key} {...props} lists={lists} heading={groups.size > 1} />)}</div>;
}

function ListBoard(props: BoardProps & { heading: boolean }) {
  const list = props.lists.length === 1 ? props.lists[0] : undefined;
  const project = props.project ? displayForList(props.project, list) : { id: props.projectId, display: DEFAULT_DISPLAY };
  const display = useDisplay(project, 'board');
  const idsKey = props.lists.map(l => l.id).join(',');
  const ids = useMemo(() => new Set(idsKey.split(',')), [idsKey]);
  const openTasks = useMemo(() => props.openTasks.filter(t => ids.has(t.listId)), [props.openTasks, ids]);
  const doneTasks = useMemo(() => props.doneTasks.filter(t => ids.has(t.listId)), [props.doneTasks, ids]);
  const statuses = useMemo(() => listStatuses(props.statuses, list), [props.statuses, list?.id, list?.ownWorkflow]);
  return <section className="kanban-group" data-file-task-list={list?.id}>
    {props.heading && <h2 className="mb-3 font-semibold">{props.lists.map(listName).join(' · ')}</h2>}
    <DisplayContext.Provider value={shownOfBoard(display.value)}><SingleBoard {...props} statuses={statuses} openTasks={openTasks} doneTasks={doneTasks} /></DisplayContext.Provider>
  </section>;
}

function SingleBoard(props: BoardProps) {
  const { statuses, lists } = props;
  // Drag event deltas include scrolling. Hit testing needs the pointer in viewport coordinates instead.
  const pointer = useRef<number | null>(null);
  const collisionDetection = useCallback<CollisionDetection>(args => {
    pointer.current = args.pointerCoordinates?.y ?? null;
    return boardCollision(args);
  }, []);
  const rights = useRights();
  const sensors = useDragSensors();
  const areaCollisionDetection = useMemo(() => withAreaTargets(collisionDetection), [collisionDetection]);
  const [focus, setFocus] = useState<string | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [picker, setPicker] = useState<{ id: string; kind: PickerKind } | null>(null);
  const [addingColumn, setAddingColumn] = useState(false);
  const [dragging, setDragging] = useState<{ task: TaskDto; width: number; height: number } | null>(null);
  const [draggingColumn, setDraggingColumn] = useState<{ status: TaskStatusDto; width: number } | null>(null);
  // During pulling: no latching of the columns (would work against scrolling and flickering) and no
  // Header (otherwise moves everything under the finger) – feedback from iPhone, 13.12.
  const isDragging = !!dragging || !!draggingColumn;
  useEffect(() => {
    document.documentElement.toggleAttribute('data-dragging', isDragging);
    return () => document.documentElement.removeAttribute('data-dragging');
  }, [isDragging]);
  // AF17: Target during drag – column and exact insertions as it actually applies after being dropped
  const [hint, setHint] = useState<DropHint | null>(null);
  // AF17: short confirmation at the target
  const [flash, setFlash] = useState<string | null>(null);
  useEffect(() => {
    if (!flash) return;
    const id = setTimeout(() => setFlash(null), 1200);
    return () => clearTimeout(id);
  }, [flash]);
  const root = useRef<HTMLDivElement>(null);
  const columnIds = useMemo(() => statuses.map(s => `col:${s.id}`), [statuses]);
  const firstOpen = statuses.find((s) => s.category !== 'done') ?? statuses[0];
  const firstDone = statuses.find((s) => s.category === 'done');
  const defaultList = lists.find((l) => !l.id.startsWith('tmp-'));

  /** Columns with their tasks – provisional tasks without status end up in the first open or completed column */
  const columns = useMemo(() => {
    const listIndex = new Map(lists.map((l, i) => [l.id, i]));
    const known = new Set(statuses.map((s) => s.id));
    const columnOf = (x: TaskDto) => (known.has(x.statusId) ? x.statusId : x.completedAt ? firstDone?.id : firstOpen?.id);
    const sorted = [...props.openTasks, ...props.doneTasks].sort(boardCompare(listIndex));
    return statuses.map((s) => ({ status: s, tasks: sorted.filter((x) => columnOf(x) === s.id) }));
  }, [statuses, lists, props.openTasks, props.doneTasks, firstOpen, firstDone]);

  const all = columns.flatMap((c) => c.tasks);
  const tabbable = active && all.some((x) => x.id === active) ? active : all[0]?.id;
  const latest = useRef({ columns, onOpen: props.onOpen, filtered:props.filtered });
  latest.current = { columns, onOpen: props.onOpen, filtered:props.filtered };
  // Stable actions: cards are only redrawn via `memo` when their task changes (P5 measurement)
  const actions = useMemo<CardActions>(
    () => ({
      focus: (id) => setActive(id),
      open: (id, tab) => latest.current.onOpen(id, tab),
      picker: (id, kind) => {
        setPicker(kind ? { id, kind } : null);
        if (!kind) setFocus(id);
      },
      keyDown: (e, task) => {
        const cols = latest.current.columns;
        const col = cols.findIndex((c) => c.tasks.some((x) => x.id === task.id));
        if (col < 0) return;
        onCardKeyDown(e, task, col, cols[col]!.tasks.findIndex((x) => x.id === task.id));
      },
    }),
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );

  useEffect(() => {
    if (!focus) return;
    const el = root.current?.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(focus)}"]`);
    if (el) {
      el.focus();
      setFocus(null);
    }
  }, [focus, columns]);

  /** Drop with return: status + position between `above`/`below` as a process (pull and keyboard) */
  function place(task: TaskDto, target: (typeof columns)[number], above: TaskDto | null, below: TaskDto | null) {
    const cols = latest.current.columns;
    const source = cols.find((c) => c.tasks.some((x) => x.id === task.id));
    if (!source) return;
    if (latest.current.filtered) {
      if (source.status.id !== target.status.id) changeStatus(task,target.status);
      return;
    }
    const i = source.tasks.findIndex((x) => x.id === task.id);
    const was = { above: source.tasks[i - 1] ?? null, below: source.tasks[i + 1] ?? null };
    if (source.status.id === target.status.id && was.above?.id === above?.id && was.below?.id === below?.id) return;
    void boardMoveUndoable(task, target.status, above, below, { status: source.status, ...was }).catch(() => {});
    setFocus(task.id);
    setFlash(task.id);
  }

  /** Within a column around a place (Alt+↑/↓) */
  function reorder(task: TaskDto, column: TaskDto[], to: number) {
    if (latest.current.filtered) return;
    const from = column.indexOf(task);
    if (from < 0 || to < 0 || to >= column.length || from === to) return;
    const rest = column.filter((x) => x !== task);
    const target = latest.current.columns.find((c) => c.tasks.includes(task));
    if (target) place(task, target, rest[to - 1] ?? null, rest[to] ?? null);
  }

  /** The goal column and the location – from the hit (column) and the geometry of the cards in it (place) */
  function targetOf(e: DragOverEvent | DragEndEvent) {
    if (!e.over) return null;
    const task = all.find((x) => x.id === e.active.id);
    if (!task) return null;
    const overTask = all.find((x) => x.id === e.over!.id);
    const targetId = overTask ? columns.find((c) => c.tasks.includes(overTask))?.status.id : (e.over.data.current as { statusId?: string } | undefined)?.statusId;
    const target = columns.find((c) => c.status.id === targetId);
    if (!target) return null;
    const rest = target.tasks.filter((x) => x.id !== task.id);
    const y = pointer.current ?? pointerY(e);
    const els = [...(root.current?.querySelectorAll<HTMLElement>(`[data-status-id="${CSS.escape(target.status.id)}"] [data-task-id]`) ?? [])].filter((el) => el.dataset.taskId !== task.id);
    const centers = els.map((el) => {
      const r = el.getBoundingClientRect();
      return r.top + r.height / 2;
    });
    // Only shown cards have geometry; below the shown = behind the last shown
    const index = y == null ? rest.length : Math.min(rest.length, dropIndex(centers, y));
    const above = rest[index - 1] ?? null;
    const below = rest[index] ?? null;
    // Position in the column shown (with the drawn card) for the line
    const at = below ? target.tasks.indexOf(below) : above ? target.tasks.indexOf(above) + 1 : 0;
    return { task, target, above, below, at };
  }

  function onDragOver(e: DragOverEvent) {
    const x = targetOf(e);
    setHint(x ? { statusId: x.target.status.id, at: x.at, name: x.target.status.name } : null);
  }

  // Pointer moves within a card/gap without new hit: track line anyway
  function onDragMove(e: DragOverEvent) {
    const x = targetOf(e);
    if (!x) return;
    setHint((h) => (h && h.statusId === x.target.status.id && h.at === x.at ? h : { statusId: x.target.status.id, at: x.at, name: x.target.status.name }));
  }

  function onDragEnd(e: DragEndEvent) {
    setDragging(null);
    setDraggingColumn(null);
    setHint(null);
    if (dropTaskInArea(e, all)) return;
    if (String(e.active.id).startsWith('col:')) {
      const status = statuses.find(s => `col:${s.id}` === e.active.id);
      const to = statuses.findIndex(s => `col:${s.id}` === e.over?.id);
      if (rights.manage && status && to >= 0) moveStatus(props.projectId, status, statuses, to);
      return;
    }
    const x = targetOf(e);
    if (!x) return;
    place(x.task, x.target, x.above, x.below);
  }

  function onCardKeyDown(e: KeyboardEvent<HTMLLIElement>, task: TaskDto, col: number, idx: number) {
    if (e.target !== e.currentTarget) return;
    const columns = latest.current.columns;
    const go = (c: number, i: number) => {
      // Skip empty columns
      for (let step = 0; c >= 0 && c < columns.length && step < columns.length; step++) {
        const list = columns[c]!.tasks;
        if (list.length) {
          const target = list[Math.max(0, Math.min(list.length - 1, i))]!;
          setActive(target.id);
          setFocus(target.id);
          return;
        }
        c += c > col ? 1 : -1;
      }
    };
    const column = columns[col]!.tasks;
    const pending = task.id.startsWith('tmp-');
    // Guests (P15): view only without “editing”; never delete
    if (!rights.edit && (e.altKey || ![...['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'j', 'k', 'h', 'l', 'Enter'], ...(rights.execute ? [' ', 'x'] : [])].includes(e.key))) return;
    if (!rights.remove && (e.key === 'Delete' || e.key === 'Backspace')) return;
    let handled = true;
    if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      const target = columns[col + (e.key === 'ArrowLeft' ? -1 : 1)];
      // to the end of the neighboring column – the same process as pulling
      if (target && !pending) place(task, target, target.tasks.at(-1) ?? null, null);
    } else if (e.altKey && e.key === 'ArrowUp') reorder(task, column, idx - 1);
    else if (e.altKey && e.key === 'ArrowDown') reorder(task, column, idx + 1);
    else if (e.key === 'ArrowDown' || e.key === 'j') go(col, idx + 1);
    else if (e.key === 'ArrowUp' || e.key === 'k') go(col, idx - 1);
    else if (e.key === 'ArrowRight' || e.key === 'l') go(col + 1, idx);
    else if (e.key === 'ArrowLeft' || e.key === 'h') go(col - 1, idx);
    else if (pending) handled = false;
    else if (e.key === 'Enter') props.onOpen(task.id);
    else if (e.key === ' ' || e.key === 'x') void setCompleted(task, !task.completedAt).catch(() => {});
    else if (e.key === 'f') setPicker({ id: task.id, kind: 'due' });
    else if (e.key === 'z') setPicker({ id: task.id, kind: 'people' });
    else if (e.key === 'p') setPicker({ id: task.id, kind: 'priority' });
    // AF17: same small windows as in the list
    else if (e.key === 'u' && task.subtaskCount > 0) setPicker({ id: task.id, kind: 'subtasks' });
    else if (e.key === 'c' && task.checklistCount > 0) setPicker({ id: task.id, kind: 'checklist' });
    else if (e.key === 'Delete' || e.key === 'Backspace') {
      go(col, idx + 1 < column.length ? idx + 1 : idx - 1);
      archiveTask(task);
    } else handled = false;
    if (handled) e.preventDefault();
  }

  return (
    <div ref={root} className="kanban-board">
      <p id="board-keys" className="sr-only">
        {t('board.keys')}
      </p>
      <p id="board-column-keys" className="sr-only">{t('board.columnKeys')}</p>
      <DndContext sensors={sensors} collisionDetection={areaCollisionDetection} autoScroll={BOARD_AUTO_SCROLL} onDragStart={(e) => {
        const status = statuses.find(s => `col:${s.id}` === e.active.id);
        if (status) setDraggingColumn({ status, width: e.active.rect.current.initial?.width ?? COLUMN_WIDTH.default });
        const task = all.find((x) => x.id === e.active.id);
        if (task) setDragging({ task, width: e.active.rect.current.initial?.width ?? 272, height: e.active.rect.current.initial?.height ?? 60 });
      }} onDragOver={onDragOver} onDragMove={onDragMove} onDragCancel={() => (setDragging(null), setDraggingColumn(null), setHint(null))} onDragEnd={onDragEnd}>
        <TaskAreaDropTargets tasks={all} lists={props.lists} />
        <p className="sr-only" aria-live="polite">
          {hint ? t('board.dropInto', { name: hint.name }) : ''}
        </p>
        {/* relative: absolute positioned parts of the cards (e.g. sr-only) remain in the scroll area – otherwise they widen the page on the mobile phone */}
        <div className="kanban-scroller" data-board-scroll="" data-dragging={dragging || draggingColumn ? '' : undefined}>
          <SortableContext items={columnIds} strategy={horizontalListSortingStrategy}>
          {columns.map((c) => (
            <Column
              key={c.status.id}
              {...props}
              status={c.status}
              tasks={c.tasks}
              canRemove={statuses.length > 1}
              defaultList={defaultList}
              tabbable={tabbable}
              picker={picker}
              actions={actions}
              hint={hint?.statusId === c.status.id ? hint : null}
              flash={flash}
            />
          ))}
          </SortableContext>
          {rights.manage && <div className="w-56 shrink-0 snap-start pt-1">
            {addingColumn ? (
              <InlineName
                value=""
                label={t('board.columnName')}
                onDone={(name) => {
                  setAddingColumn(false);
                  if (name) createStatus(props.projectId, name, lists.length === 1 && lists[0]?.ownWorkflow ? lists[0].id : null);
                }}
              />
            ) : (
              <Button variant="ghost" onClick={() => setAddingColumn(true)}>
                <Plus className="size-4" aria-hidden /> {t('board.addColumn')}
              </Button>
            )}
          </div>}
        </div>
        {createPortal(<DragOverlay dropAnimation={null} zIndex={60}>
          {draggingColumn && <div aria-hidden inert style={{ width: draggingColumn.width, borderTopColor: draggingColumn.status.color ?? 'var(--color-accent)' }} className="rounded-2xl border border-t-4 border-zinc-200 bg-white p-4 text-sm font-semibold shadow-2xl dark:border-zinc-700 dark:bg-zinc-900">{draggingColumn.status.name}</div>}
          {dragging && <div data-drag-preview aria-hidden inert style={{ width: dragging.width, minHeight: dragging.height }} className="pointer-events-none rotate-2 rounded-xl border border-[var(--color-accent)] bg-white p-2 text-sm shadow-2xl ring-2 ring-[var(--color-accent)]/20 dark:bg-zinc-900">
            <p className="flex min-h-11 items-center leading-snug break-words">{dragging.task.title}</p>
            <TaskMeta task={dragging.task} members={props.members} labels={props.labels} picker={null} onPicker={() => {}} compact />
          </div>}
        </DragOverlay>, document.body)}
      </DndContext>
    </div>
  );
}

function Column(
  p: BoardProps & {
    status: TaskStatusDto;
    tasks: TaskDto[];
    canRemove: boolean;
    defaultList: TaskListDto | undefined;
    tabbable: string | undefined;
    picker: { id: string; kind: PickerKind } | null;
    actions: CardActions;
    hint: DropHint | null;
    flash: string | null;
  },
) {
  const rights = useRights();
  const { status, tasks } = p;
  const displayAppearance = useShown();
  const statusMode = displayAppearance.status ?? 'title';
  const columnColor = (displayAppearance.colorMode ?? 'column') === 'column' ? status.color : null;
  const [renaming, setRenaming] = useState(false);
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [appearance, setAppearance] = useState(false);
  const sizing = useColumnWidth(p.projectId, status.id);
  const resize = useColumnResize(sizing.width, sizing.preview, sizing.save);
  const drop = useSortable({ id: `col:${status.id}`, data: { statusId: status.id }, disabled: { draggable: !rights.manage, droppable: false } });
  const isDone = status.category === 'done';
  const [editingWip, setEditingWip] = useState(false);
  const index = p.statuses.findIndex((x) => x.id === status.id);
  // Completed cards can remain in each column and do not count towards ongoing work.
  const activeCount = tasks.filter(task => !task.completedAt).length;
  const over = !!status.wipLimit && !isDone && activeCount > status.wipLimit;
  const wipBar = useInsights('tasks');
  // Long columns show 50 cards first (P5 measurement: building hundreds of cards takes seconds on mobile)
  // Stage D: first only visible cards (screen height), the remaining ones of the first 50 interruptible thereafter
  const [limit, setLimit] = useState(() => Math.min(PAGE, Math.ceil(viewportHeight() / 72) + 2));
  useEffect(() => {
    const id = requestAnimationFrame(() => startTransition(() => setLimit((l) => Math.max(l, PAGE))));
    return () => cancelAnimationFrame(id);
  }, []);
  const splitCount = t('board.splitCount', {
    open: String(activeCount) + (p.hasMoreOpen ? '+' : ''),
    done: String(tasks.length - activeCount) + (p.hasMoreDone ? '+' : ''),
  });
  const shown = tasks.length > limit ? tasks.slice(0, limit) : tasks;
  const idKey = shown.map((x) => x.id).join(',');
  const itemIds = useMemo(() => (idKey ? idKey.split(',') : []), [idKey]);

  return (
    <section
      ref={drop.setNodeRef}
      data-status-id={status.id}
      aria-label={t('board.column', { name: status.name })}
      data-drop-target={p.hint ? '' : undefined}
      style={{ '--column-width': `${sizing.width}px`, '--column-color': columnColor ?? undefined, transform: DndCSS.Translate.toString(drop.transform), transition: drop.transition, opacity: drop.isDragging ? 0.35 : undefined } as CSSProperties}
      data-colored={columnColor ? '' : undefined}
      className={`kanban-column relative flex min-h-0 shrink-0 snap-start flex-col rounded-2xl border p-2 ${
        p.hint ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/10 ring-2 ring-[var(--color-accent)]/30' : 'border-zinc-200 bg-zinc-100/70 dark:border-zinc-700 dark:bg-zinc-900/60'
      }`}
    >
      <header className="mb-2 flex shrink-0 items-center gap-1 border-b border-zinc-200 pb-2 dark:border-zinc-700">
        {rights.manage && <button type="button" ref={drop.setActivatorNodeRef} {...drop.attributes} {...drop.listeners}
          aria-label={t('board.dragColumn', { name: status.name })} title={t('board.dragColumnHint')}
          aria-describedby="board-column-keys"
          onKeyDown={e => {
            if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
              e.preventDefault();
              moveStatus(p.projectId, status, p.statuses, index + (e.key === 'ArrowLeft' ? -1 : 1));
            }
          }}
          className="grid size-11 shrink-0 cursor-grab touch-manipulation place-items-center rounded-lg text-zinc-400 hover:bg-black/5 hover:text-zinc-700 focus-visible:outline-2 focus-visible:outline-[var(--color-accent)] active:cursor-grabbing dark:hover:text-zinc-200">
          <GripVertical className="size-4" aria-hidden />
        </button>}
        {renaming ? (
          <InlineName
            value={status.name}
            label={t('board.columnNameLabel', { name: status.name })}
            className="text-sm font-semibold"
            onDone={(name) => {
              setRenaming(false);
              if (name && name !== status.name) renameStatus(p.projectId, status, name);
            }}
          />
        ) : (
          <h2 className="min-w-0 flex-1">
            <button type="button" disabled={!rights.manage} onClick={() => setRenaming(true)} className="max-w-full truncate rounded-lg px-1 py-3 text-left text-sm font-semibold hover:bg-zinc-200 disabled:hover:bg-transparent dark:hover:bg-zinc-800">
              <StatusBadge status={status} mode={statusMode} header colorMode={displayAppearance.colorMode} />
            </button>
          </h2>
        )}
        {/* ADR 0126: Meaning visible – closed columns carry a sign, no matter what they are called */}
        {isDone && (
          <span title={t('column.isDone')} className="text-green-700 dark:text-green-400" data-column-meaning="done">
            <CheckCircle2 className="size-4" aria-hidden />
            <span className="sr-only">{t('column.isDone')}</span>
          </span>
        )}
        {editingWip ? (
          <input
            autoFocus
            type="number"
            min={1}
            max={999}
            defaultValue={status.wipLimit ?? ''}
            aria-label={t('board.wipLabel', { name: status.name })}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              if (e.key === 'Escape') setEditingWip(false);
            }}
            onPointerDown={(e) => e.stopPropagation()}
            onBlur={(e) => {
              setEditingWip(false);
              const n = Number(e.target.value);
              const next = e.target.value === '' || !n ? null : Math.max(1, Math.min(999, Math.round(n)));
              if (next !== status.wipLimit) setWipLimit(p.projectId, status, next);
            }}
            className="min-h-9 w-16 rounded-lg border border-zinc-300 bg-white px-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
          />
        ) : (
          <span
            className={`rounded-md px-1 text-xs ${over ? 'bg-red-100 font-semibold text-red-800 dark:bg-red-950 dark:text-red-300' : 'text-zinc-500'}`}
            aria-label={status.wipLimit && !isDone ? t(over ? 'board.wipOver' : 'board.wipCount', { n: activeCount, limit: status.wipLimit }) : splitCount}
          >
            {status.wipLimit && !isDone && <span className="block">{activeCount} / {status.wipLimit}</span>}
            {splitCount}
          </span>
        )}
        {/* ADR 0246: WIP fill – red beyond the limit */}
        {wipBar && !!status.wipLimit && !isDone && !editingWip && (
          <span className="block w-10 shrink-0" title={t(over ? 'board.wipOver' : 'board.wipCount', { n: activeCount, limit: status.wipLimit })} data-wip-bar={activeCount}>
            <Bar value={activeCount} max={status.wipLimit} over={over} height="h-1.5" />
          </span>
        )}
        <Menu label={t('board.columnMenu', { name: status.name })} trigger={<MoreHorizontal className="size-5" aria-hidden />}>
          <MenuItem onSelect={() => setTimeout(() => setAppearance(true), 0)}>{t('board.appearance')}</MenuItem>
          {rights.manage && <>
          <MenuSeparator />
          <MenuItem onSelect={() => setTimeout(() => setEditing(true), 0)}>{t('column.edit')}</MenuItem>
          <MenuItem onSelect={() => setRenaming(true)}>{t('board.renameColumn')}</MenuItem>
          <MenuItem disabled={index <= 0} onSelect={() => moveStatus(p.projectId, status, p.statuses, index - 1)}>
            {t('board.moveLeft')}
          </MenuItem>
          <MenuItem disabled={index >= p.statuses.length - 1} onSelect={() => moveStatus(p.projectId, status, p.statuses, index + 1)}>
            {t('board.moveRight')}
          </MenuItem>
          {!isDone && <MenuItem onSelect={() => setTimeout(() => setEditingWip(true), 0)}>{status.wipLimit ? t('board.wipChange') : t('board.wipSet')}</MenuItem>}
          <MenuItem onSelect={() => setTimeout(() => openTaskImport({ projectId: p.projectId, listId: p.defaultList?.id, statusId: status.id }), 0)}>{t('import.menu')}</MenuItem>
          <MenuItem
            danger
            disabled={!p.canRemove}
            onSelect={() => setTimeout(() => setRemoving(true), 0)}
          >
            {t('board.removeColumn')}
          </MenuItem>
          </>}
        </Menu>
      </header>
      {editing && (
        <Suspense fallback={null}>
          <ColumnSheet projectId={p.projectId} status={status} statuses={p.statuses} cards={tasks.length} onClose={() => setEditing(false)} />
        </Suspense>
      )}
      {/* AF17: named target – even without color recognizable */}
      {p.hint && <p className="mb-1 px-1 text-xs font-medium text-[var(--color-accent-text)]">{t('board.dropHere', { name: status.name })}</p>}
      <div className="kanban-cards">
      <SortableContext items={itemIds} strategy={noShift}>
        <ul aria-describedby="board-keys" className="mt-1 min-h-16 space-y-2 rounded-xl p-0.5">
          {shown.map((task, i) => (
            <Fragment key={task.id}>
            {p.hint?.at === i && <DropLine />}
            <Card
              task={task}
              lists={p.lists}
              statuses={p.statuses}
              members={p.members}
              labels={p.labels}
              tabbable={task.id === p.tabbable}
              picker={p.picker?.id === task.id ? p.picker.kind : null}
              actions={p.actions}
              flash={p.flash === task.id}
            />
            </Fragment>
          ))}
          {p.hint && p.hint.at !== null && p.hint.at >= shown.length && <DropLine />}
        </ul>
      </SortableContext>
      {tasks.length > shown.length && limit >= PAGE && (
        <Button variant="ghost" onClick={() => setLimit((l) => l + PAGE)}>
          {t('board.showMore', { n: tasks.length - shown.length })}
        </Button>
      )}
      {p.hasMoreDone && limit >= PAGE && tasks.length <= shown.length && (
        <Button variant="ghost" onClick={p.onMoreDone}>
          {t('task.more')}
        </Button>
      )}
      </div>
      {!isDone && p.defaultList && rights.edit && (
        <div className="shrink-0 border-t border-zinc-200/70 pt-1 dark:border-zinc-700/70">
        <AddTaskInput projectId={p.projectId} listId={p.defaultList.id} statusId={status.id} placeholder={t('board.addCard')} draftKey={`board.${status.id}`} />
        </div>
      )}
      <div {...resize} role="separator" tabIndex={0} aria-orientation="vertical" aria-label={t('board.resizeColumn', { name: status.name })}
        aria-valuemin={COLUMN_WIDTH.min} aria-valuemax={COLUMN_WIDTH.max} aria-valuenow={sizing.width} aria-valuetext={`${sizing.width} px`}
        title={t('board.resizeHint')} className="kanban-resize" data-column-resize="" />
      {appearance && <Suspense fallback={null}><ColumnAppearance projectId={p.projectId} status={status} width={sizing.width} canManage={rights.manage} onWidth={sizing.save} onClose={() => setAppearance(false)} /></Suspense>}
      {removing && (
        <Suspense fallback={null}>
          <RemoveColumnDialog projectId={p.projectId} status={status} statuses={p.statuses} cards={tasks.length} onClose={() => setRemoving(false)} />
        </Suspense>
      )}
    </section>
  );
}

/** Aim at drag: `at` = place in the column shown where the card stands after being placed */
interface DropHint {
  statusId: string;
  at: number | null;
  name: string;
}

/** Without own height: the line is in the gap, the cards remain standing (otherwise the target will move under the pointer) */
function DropLine() {
  return (
    <li aria-hidden data-drop-line="" className="relative !mt-0 !mb-0 h-0">
      <span className="absolute inset-x-0 -top-1 h-1 rounded-full bg-[var(--color-accent)]" />
    </li>
  );
}

interface CardActions {
  focus(id: string): void;
  open: DetailOpen;
  picker(id: string, kind: PickerKind | null): void;
  keyDown(e: KeyboardEvent<HTMLLIElement>, task: TaskDto): void;
}

/** Compact: title, conclusion and only warnings (overdue, today, waiting) – no further information */
const COMPACT_PROPS: ReadonlySet<DisplayProp> = new Set();

const Card = memo(function Card(p: {
  task: TaskDto;
  lists: TaskListDto[];
  statuses: TaskStatusDto[];
  members: ProjectMemberDto[];
  labels: LabelDto[];
  tabbable: boolean;
  picker: PickerKind | null;
  actions: CardActions;
  flash?: boolean;
}) {
  const { task, actions } = p;
  const rights = useRights();
  const shown = useShown();
  const pending = task.id.startsWith('tmp-');
  const done = !!task.completedAt;
  const sortable = useSortable({ id: task.id, disabled: pending || !rights.edit });
  const areasEnabled = useTaskAreaDropEnabled();
  const style = { transform: sortable.isDragging ? undefined : DndCSS.Transform.toString(sortable.transform), transition: sortable.transition, opacity: sortable.isDragging ? 0.22 : undefined };
  const list = p.lists.length > 1 ? p.lists.find((l) => l.id === task.listId) : undefined;
  const selected = useSelected(task.id);
  const [moving, setMoving] = useState(false);
  const selecting = useSelectionMode() && !pending && !rights.guest;
  return (
    <li
      ref={sortable.setNodeRef}
      style={style}
      {...sortable.listeners}
      data-task-id={task.id}
      tabIndex={p.tabbable ? 0 : -1}
      onFocus={(e) => e.target === e.currentTarget && actions.focus(task.id)}
      onKeyDown={(e) => actions.keyDown(e, task)}
      // Multiple selection also on board (P9): Ctrl/➳+Click, Switch+Click, Selection mode
      onClickCapture={(e) => {
        if (pending || !e.currentTarget.contains(e.target as Node) || (e.target as HTMLElement).closest('[data-done]')) return;
        if (!(e.ctrlKey || e.metaKey) && !e.shiftKey && !selection.mode) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey && selection.size) selection.range(task.id);
        else selection.toggle(task.id);
      }}
      aria-label={t('task.row', { title: task.title, state: done ? t('task.rowDone') : '' })}
      aria-selected={selected || undefined}
      data-card-mode={shown.mode}
      className={`group relative overflow-hidden rounded-xl border bg-white p-2 shadow-sm outline-none select-none [-webkit-touch-callout:none] focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] dark:bg-zinc-950 ${
        selected ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/5 ring-1 ring-[var(--color-accent)]' : 'border-zinc-200 dark:border-zinc-800'
      } ${pending ? 'opacity-60' : ''} ${p.flash ? 'card-flash' : ''}`}
    >
      {/* W03/W04: Accent as stripe (compact left, otherwise above), title picture only deliberately chosen and with fixed height */}
      <AccentBar accent={task.accent} className={shown.mode === 'compact' ? 'inset-y-0 left-0 w-1' : 'inset-x-0 top-0 h-1'} />
      {shown.mode !== 'compact' && shown.props.has('cover') && task.cover && (
        <TaskCover task={task} decorative={shown.mode !== 'visual'} className={`-mx-2 -mt-2 mb-2 w-[calc(100%+1rem)] max-w-none ${shown.mode === 'visual' ? 'aspect-video max-h-48' : 'h-20'}`} />
      )}
      <div className="flex items-start gap-1">
        {/* W02: Completed control at a fixed location on the left top – also visible outside a “Completed” column */}
        {rights.execute || pending ? (
          <label data-done="" className="-my-0.5 -ml-1 flex size-11 shrink-0 cursor-pointer items-center justify-center" onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
            <input
              type="checkbox"
              tabIndex={-1}
              checked={done}
              disabled={pending}
              onChange={() => toggleDone(task)}
              aria-label={t('task.toggle', { title: task.title })}
              className="size-[1.125rem] cursor-pointer accent-[var(--color-accent)]"
            />
          </label>
        ) : (
          <DoneMark task={task} className="-my-0.5 -ml-1 size-11" />
        )}
        {/* U02: Selection boxes in Selection mode – separate from the completed hook */}
        {selecting && (
          <button type="button" role="checkbox" aria-checked={selected} aria-label={t('select.row', { title: task.title })} data-select-box="" className="-my-0.5 grid size-11 shrink-0 place-items-center rounded-lg">
            <span className={`grid size-5 place-items-center rounded-full border-2 ${selected ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-white' : 'border-zinc-400 dark:border-zinc-500'}`}>
              {selected && <Check className="size-3.5" strokeWidth={3} aria-hidden />}
            </span>
          </button>
        )}
        <button
          type="button"
          tabIndex={-1}
          onClick={() => actions.open(task.id)}
          disabled={pending}
          className={`min-h-11 min-w-0 flex-1 text-left text-sm leading-snug break-words ${done ? 'text-zinc-500 line-through dark:text-zinc-400' : ''}`}
        >
          {task.parentTitle && <span data-parent-title="" className="block truncate text-xs font-normal text-zinc-500">{task.parentTitle}</span>}
          {task.title}
        </button>
        {!pending && (
          <>
          <Menu label={t('task.menu', { title: task.title })} trigger={<MoreHorizontal className="size-4" aria-hidden />}>
            {() => {
              const others = p.statuses.filter((s) => s.id !== task.statusId);
              // 0.150 (ADR 0152): same order as the list line; few columns directly, many via the target selector
              return (
                <MenuGroups
                  groups={[
                    {
                      key: 'open',
                      items: (
                        <>
                          <MenuItem onSelect={() => actions.open(task.id)}>{t('task.open')}</MenuItem>
                          {rights.edit && (
                            <>
                              <MenuItem onSelect={() => setTimeout(() => actions.picker(task.id, 'due'), 0)}>{t('due.set')}</MenuItem>
                              <MenuItem onSelect={() => setTimeout(() => actions.picker(task.id, 'people'), 0)}>{t('people.set')}</MenuItem>
                              <MenuItem onSelect={() => setTimeout(() => actions.picker(task.id, 'priority'), 0)}>{t('priority.set')}</MenuItem>
                              <MenuItem onSelect={() => setTimeout(() => actions.picker(task.id, 'labels'), 0)}>{t('labels.set')}</MenuItem>
                            </>
                          )}
                          {rights.edit && !task.completedAt && <MenuItem onSelect={() => setTimeout(() => openNextStep(task, (x) => actions.open(x.id)), 0)}>{t('task.completeFollowUp')}</MenuItem>}
                        </>
                      ),
                    },
                    {
                      key: 'organize',
                      items: (
                        <>
                          {areasEnabled && rights.edit && !rights.guest && !task.parentId && <MenuItem onSelect={() => setTimeout(() => openTaskAreaMove(task), 0)} data-menu-action="move-area">{t('taskArea.menu')}</MenuItem>}
                          {rights.edit &&
                            (others.length > 5 ? (
                              <MenuItem onSelect={() => setTimeout(() => setMoving(true), 0)} data-menu-action="move">
                                {t('board.moveToPick')}
                              </MenuItem>
                            ) : (
                              others.map((s) => (
                                <MenuItem key={s.id} onSelect={() => changeStatus(task, s)}>
                                  {t('board.moveTo', { name: s.name })}
                                </MenuItem>
                              ))
                            ))}
                          {!rights.guest && <MenuItem onSelect={() => selection.start(task.id)}>{t('select.start')}</MenuItem>}
                        </>
                      ),
                    },
                    {
                      key: 'collaborate',
                      items: overviewEnabled(task.projectId) && !rights.guest && <MenuItem onSelect={() => setTaskPinned(task, !task.onOverview)}>{task.onOverview ? t('pin.off') : t('pin.on')}</MenuItem>,
                    },
                    {
                      key: 'remove',
                      items: rights.remove && (
                        <MenuItem danger onSelect={() => archiveTask(task)}>
                          {t('task.delete')}
                        </MenuItem>
                      ),
                    },
                  ]}
                />
              );
            }}
          </Menu>
          {moving && (
            <Suspense fallback={null}>
              <TargetPicker
                title={t('task.moveTitle', { title: task.title })}
                options={p.statuses.map((s) => ({ id: s.id, label: s.name, current: s.id === task.statusId }))}
                onPick={(id) => {
                  const s = p.statuses.find((x) => x.id === id);
                  if (s) changeStatus(task, s);
                }}
                onClose={() => setMoving(false)}
              />
            </Suspense>
          )}
          </>
        )}
      </div>
      {/* Picture emphasises: Progress of subtasks/checklist as a calm bar */}
      {shown.mode === 'visual' && shown.props.has('progress') && task.subtaskCount + task.checklistCount > 0 && (
        <div className="mx-1 mt-1 h-1 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800" aria-hidden data-card-progress="">
          <div className="h-full bg-emerald-600" style={{ width: `${Math.round((100 * (task.subtaskDone + task.checklistDone)) / (task.subtaskCount + task.checklistCount))}%` }} />
        </div>
      )}
      {/* ADR 0239: custom fields with names (in the field “Show on cards”) */}
      {shown.mode !== 'compact' && (
        // flush under the title: placeholders in the width of hooks (and select boxes)
        <CardFields task={task} className="mt-1 mb-1 mr-1" lead={<span aria-hidden className={`shrink-0 ${selecting ? 'w-[5.5rem]' : 'w-10'}`} />} />
      )}
      {(list || task.dueDate || task.blockers > 0 || task.assigneeIds.length > 0 || task.commentCount > 0 || task.attachmentCount > 0 || task.labelIds.length > 0 || task.priority !== null || task.subtaskCount > 0 || task.checklistCount > 0 || p.picker) && (
        <div className={`flex items-center gap-1 ${shown.mode === 'compact' ? '-mt-1' : 'mt-1'}`}>
          {list && shown.mode !== 'compact' && (
            <span className="flex min-w-0 flex-1 items-center gap-1 px-1 text-xs text-zinc-500">
              {/* ADR 0232: Sub-area of the list as point, path in the tooltip (the card is there to drag) */}
              <AreaOriginChip areaId={list.areaId} dot />
              <span className="truncate">{listName(list)}</span>
            </span>
          )}
          <span className="flex-1" />
          {!pending && <TaskMeta task={task} members={p.members} labels={p.labels} picker={p.picker} onPicker={(k) => actions.picker(task.id, k)} onOpen={actions.open} compact show={shown.mode === 'compact' ? COMPACT_PROPS : shown.props} />}
        </div>
      )}
    </li>
  );
});
