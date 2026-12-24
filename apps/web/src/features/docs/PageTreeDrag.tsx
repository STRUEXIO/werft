import '../../i18n/deLazy.js';
import { ContentAreaTargets, dropContentInArea } from '../areas/ContentAreaDrag.js';
import { withAreaTargets } from '../areas/TaskAreaDrop.js';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode, type HTMLAttributes } from 'react';
import { DndContext, DragOverlay, pointerWithin, useDraggable, useDroppable } from '@dnd-kit/core';
import type { PageDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { useDragSensors } from '../project/TaskList.js';
import { pageDrop, type PageDrop, type PageMove } from './pageDrop.js';

const DragState = createContext<{ pages: PageDto[]; active: string | null; enabled: boolean }>({ pages: [], active: null, enabled: false });
const dropId = (drop: PageDrop) => `${drop.place}:${drop.targetId ?? 'root'}`;
const label = (drop: PageDrop, pages: PageDto[]) => drop.targetId ? t(`docs.drag.${drop.place}`, { title: pages.find(p => p.id === drop.targetId)?.title ?? '' }) : t('docs.moveTop');

export function PageTreeDrag({ pages, enabled, onMove, onExpand, children }: {
  pages: PageDto[]; enabled: boolean; onMove: (page: PageDto, move: PageMove) => void; onExpand: (id: string) => void; children: ReactNode;
}) {
  const sensors = useDragSensors();
  const [active, setActive] = useState<string | null>(null);
  const [over, setOver] = useState<PageDrop | null>(null);
  const state = useMemo(() => ({ pages, active, enabled }), [pages, active, enabled]);
  const valid = active && over && pageDrop(pages, active, over);
  useEffect(() => {
    if (!valid || over?.place !== 'inside' || !over.targetId) return;
    const timer = setTimeout(() => onExpand(over.targetId!), 650);
    return () => clearTimeout(timer);
  }, [over?.targetId, over?.place, !!valid, onExpand]);
  const reset = () => { setActive(null); setOver(null); };
  return <DndContext sensors={sensors} collisionDetection={areaCollision}
    accessibility={{ screenReaderInstructions: { draggable: t('docs.drag.instructions') }, announcements: {
      onDragStart: ({ active }) => t('docs.drag.started', { title: pages.find(p => p.id === active.id)?.title ?? '' }),
      onDragOver: ({ over }) => over?.data.current?.drop ? label(over.data.current.drop as PageDrop, pages) : t('docs.drag.invalid'),
      onDragEnd: () => t('docs.drag.ended'), onDragCancel: () => t('docs.drag.cancelled'),
    } }}
    onDragStart={e => { setActive(String(e.active.id)); setOver(null); }}
    onDragOver={e => setOver((e.over?.data.current?.drop as PageDrop | undefined) ?? null)}
    onDragCancel={reset}
    onDragEnd={e => {
      if (dropContentInArea(e)) { reset(); return; }
      const drop = e.over?.data.current?.drop as PageDrop | undefined;
      const source = pages.find(p => p.id === e.active.id);
      const move = source && drop && enabled ? pageDrop(pages, source.id, drop) : null;
      reset();
      if (source && move) { onMove(source, move); if (move.parentId) onExpand(move.parentId); }
    }}>
    <ContentAreaTargets /><DragState.Provider value={state}>
      {children}
      {active && <><RootDrop /><p className="mt-2 text-xs text-zinc-500" aria-live="polite">{valid && over ? label(over, pages) : t('docs.drag.hint')}</p></>}
    </DragState.Provider>
    <DragOverlay dropAnimation={null}>{active && <div data-page-drag-preview="" className="max-w-64 truncate rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm shadow-lg dark:border-zinc-700 dark:bg-zinc-900">{pages.find(p => p.id === active)?.title}</div>}</DragOverlay>
  </DndContext>;
}

/** Nur der Titel aktiviert das Ziehen; Aufklappen und Menü bleiben normale Schaltflächen. */
export function PageDragRow({ page, className, depth, children }: {
  page: PageDto; className: string; depth: number; children: (handle: HTMLAttributes<HTMLElement>) => ReactNode;
}) {
  const { active, enabled } = useContext(DragState);
  const canDrag = enabled && page.version > 0;
  const drag = useDraggable({ id: page.id, data: { areaContent: { kind: 'page', projectId: page.projectId, item: page } }, disabled: !canDrag });
  return <div ref={drag.setNodeRef} data-page-row={page.id} className={`relative ${className} ${drag.isDragging ? 'opacity-40' : ''}`} style={{ paddingLeft: depth * 12 }}>
    {children(canDrag ? { ...drag.listeners, 'aria-describedby': drag.attributes['aria-describedby'], style: { cursor: 'grab' } } : {})}
    {active && (['before', 'inside', 'after'] as const).map(place => <RowDrop key={place} drop={{ targetId: page.id, place }} />)}
  </div>;
}

function RowDrop({ drop }: { drop: PageDrop }) {
  const { active, pages, enabled } = useContext(DragState);
  const valid = useMemo(() => !!(enabled && active && pageDrop(pages, active, drop)), [enabled, active, pages, drop.targetId, drop.place]);
  const { setNodeRef, isOver } = useDroppable({ id: dropId(drop), disabled: !valid, data: { drop } });
  const position = drop.place === 'before' ? 'top-0 h-1/4' : drop.place === 'after' ? 'bottom-0 h-1/4' : 'top-1/4 h-1/2';
  return <div ref={setNodeRef} data-page-drop={dropId(drop)} className={`pointer-events-none absolute inset-x-0 z-10 ${position}`}>
    {isOver && valid && <div className={drop.place === 'inside' ? 'absolute -inset-y-2 inset-x-0 rounded-lg border-2 border-[var(--color-accent)] bg-[var(--color-accent)]/10' : `absolute inset-x-0 border-t-2 border-[var(--color-accent)] ${drop.place === 'before' ? 'top-0' : 'bottom-0'}`} />}
  </div>;
}

function RootDrop() {
  const { active, pages, enabled } = useContext(DragState);
  const drop: PageDrop = { targetId: null, place: 'inside' };
  const valid = useMemo(() => !!(enabled && active && pageDrop(pages, active, { targetId: null, place: 'inside' })), [enabled, active, pages]);
  const { setNodeRef, isOver } = useDroppable({ id: dropId(drop), disabled: !valid, data: { drop } });
  return <div ref={setNodeRef} data-page-drop="inside:root" className={`mt-2 flex min-h-11 items-center rounded-lg border border-dashed px-2 text-xs ${isOver && valid ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/10' : 'border-zinc-300 text-zinc-500 dark:border-zinc-700'}`}>{t('docs.moveTop')}</div>;
}

const areaCollision = withAreaTargets(pointerWithin);
