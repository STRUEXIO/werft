import { createContext, useCallback, useContext, useEffect, useMemo, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import { DragOverlay, pointerWithin, useDndContext, useDroppable, type CollisionDetection, type DragEndEvent } from '@dnd-kit/core';
import { createPortal } from 'react-dom';
import type { TaskDto, TaskListDto } from '@werft/contracts';
import { openTaskAreaMove } from '../project/taskAreaMove.js';
import { t } from '../../i18n/index.js';

type Target = { id: string; areaId: string | null; node: HTMLDivElement };
type Drag = { source: string | null; over?: string } | null;
function makeStore() {
  let targets: Target[] = [], drag: Drag = null;
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach(fn => fn());
  return {
    subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    targets: () => targets, drag: () => drag,
    register(id: string, areaId: string | null, node: HTMLDivElement | null) {
      targets = targets.filter(target => target.id !== id);
      if (node) targets = [...targets, { id, areaId, node }];
      emit();
    },
    start(source: string | null) { drag = { source }; emit(); },
    stop() { if (drag) { drag = null; emit(); } },
    hover(id: string, over: boolean) {
      if (!drag || (over ? drag.over === id : drag.over !== id)) return;
      drag = { ...drag, over: over ? id : undefined }; emit();
    },
  };
}
const Context = createContext<ReturnType<typeof makeStore> | null>(null);
export function TaskAreaDropProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const store = useMemo(makeStore, []);
  return <Context.Provider value={enabled ? store : null}>{children}</Context.Provider>;
}
export const useTaskAreaDropEnabled = () => !!useContext(Context);

/** Sidebar nodes belong visually to the sidebar, but register in the active list/board DndContext. */
export function AreaDropFrame({ areaId, children, className, style }: { areaId?: string | null; children: ReactNode; className: string; style: CSSProperties }) {
  const store = useContext(Context);
  const id = `area:${areaId ?? 'general'}`;
  const register = useCallback((node: HTMLDivElement | null) => { if (areaId !== undefined) store?.register(id, areaId, node); }, [store, id, areaId]);
  const drag = useSyncExternalStore(store?.subscribe ?? noSubscribe, store?.drag ?? noDrag);
  const active = areaId !== undefined && drag?.over === id && drag.source !== areaId;
  return <div ref={register} className={`${className} ${active ? 'ring-2 ring-[var(--color-accent)] bg-[var(--color-accent)]/10' : ''}`} style={style} data-area-task-target={areaId === undefined ? undefined : areaId ?? 'general'} data-area-task-over={active ? '' : undefined}>
    {children}
  </div>;
}
const noSubscribe = () => () => {};
const noDrag = () => null;

export function TaskAreaDropTargets({ tasks, lists, preview = false }: { tasks: TaskDto[]; lists: TaskListDto[]; preview?: boolean }) {
  const store = useContext(Context);
  return store ? <RegisteredTargets store={store} tasks={tasks} lists={lists} preview={preview} /> : null;
}
function RegisteredTargets({ store, tasks, lists, preview }: { store: ReturnType<typeof makeStore>; tasks: TaskDto[]; lists: TaskListDto[]; preview: boolean }) {
  const { active, over } = useDndContext();
  const task = active ? tasks.find(task => task.id === active.id) : undefined;
  const source = task ? lists.find(list => list.id === task.listId)?.areaId ?? null : null;
  useEffect(() => { if (task) store.start(source); else store.stop(); return () => store.stop(); }, [store, task?.id, source]);
  const targets = useSyncExternalStore(store.subscribe, store.targets);
  return <>{targets.map(target => <RegisteredTarget key={target.id} target={target} store={store} disabled={!task} />)}<span className="sr-only" role="status">{task ? t('taskArea.dragHint') : ''}</span>{preview && createPortal(<DragOverlay dropAnimation={null} zIndex={60}>{task && over?.data.current && 'taskArea' in over.data.current ? <div className="max-w-72 rounded-xl border border-[var(--color-accent)] bg-white p-3 text-sm shadow-xl dark:bg-zinc-900">{task.title}</div> : null}</DragOverlay>, document.body)}</>;
}
function RegisteredTarget({ target, store, disabled }: { target: Target; store: ReturnType<typeof makeStore>; disabled: boolean }) {
  const { setNodeRef, isOver } = useDroppable({ id: target.id, data: { taskArea: target.areaId }, disabled });
  useEffect(() => { setNodeRef(target.node); return () => setNodeRef(null); }, [setNodeRef, target.node]);
  useEffect(() => { store.hover(target.id, isOver); return () => store.hover(target.id, false); }, [store, target.id, isOver]);
  return null;
}

export function ContentAreaDropTargets({ item }: { item: { id: string; areaId: string | null } | null }) {
  const store = useContext(Context);
  return store ? <ContentTargets store={store} item={item} /> : null;
}
function ContentTargets({ store, item }: { store: ReturnType<typeof makeStore>; item: { id: string; areaId: string | null } | null }) {
  useEffect(() => { if (item) store.start(item.areaId); else store.stop(); return () => store.stop(); }, [store, item?.id, item?.areaId]);
  const targets = useSyncExternalStore(store.subscribe, store.targets);
  return <>{targets.map(target => <RegisteredTarget key={target.id} target={target} store={store} disabled={!item || item.areaId === target.areaId} />)}</>;
}

export function withAreaTargets(fallback: CollisionDetection): CollisionDetection {
  return args => {
    const areas = args.droppableContainers.filter(item => 'taskArea' in (item.data.current ?? {}));
    if (!String(args.active.id).startsWith('col:')) {
      const hits = pointerWithin({ ...args, droppableContainers: areas });
      if (hits.length) return hits;
    }
    // Whitespace in the sidebar is never a request to reorder a task in the workspace.
    const point = args.pointerCoordinates;
    if (point && document.elementFromPoint(point.x, point.y)?.closest('.area-sidebar')) return [];
    return fallback({ ...args, droppableContainers: args.droppableContainers.filter(item => !areas.includes(item)) });
  };
}
export function dropTaskInArea(event: DragEndEvent, tasks: TaskDto[]): boolean {
  const data = event.over?.data.current;
  if (!data || !('taskArea' in data)) return false;
  const task = tasks.find(task => task.id === event.active.id);
  if (task) openTaskAreaMove(task, data.taskArea as string | null);
  return true;
}
