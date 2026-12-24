import '../../i18n/deLazy.js';
import { useState, type ReactNode } from 'react';
import type { AreaDto, ProjectDto } from '@werft/contracts';
import { DndContext, DragOverlay, closestCenter, type CollisionDetection } from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ArrowDown, ArrowUp, GripVertical } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button } from '../../ui/ui.js';
import { useDragSensors } from '../project/TaskList.js';
import { areaSiblings, type AreaEntry } from './areaOrder.js';
import { reorderArea } from './areaOrderActions.js';
import { updateProject } from '../project/projectActions.js';

const siblingsOnly: CollisionDetection = args => closestCenter({ ...args, droppableContainers: args.droppableContainers.filter(c => c.data.current?.parentId === args.active.data.current?.parentId) });
const label = (entry: AreaEntry) => entry.area?.name ?? t('areas.general');

export function AreaOrderSheet({ project, areas, onClose }: { project: ProjectDto; areas: AreaDto[]; onClose: () => void }) {
  const sensors = useDragSensors();
  const [active, setActive] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const move = (entry: AreaEntry, to: number) => {
    reorderArea(project, areas, entry.id, to);
    setMessage(t('areas.orderMoved', { name: label(entry) }));
  };
  const group = (parentId: string | null): ReactNode => {
    const entries = areaSiblings(areas, parentId, project.generalAreaPosition);
    if (!entries.length) return null;
    return <SortableContext items={entries.map(e => e.id)} strategy={verticalListSortingStrategy}>
      <ul className={parentId ? 'ml-6 mt-2 space-y-2 border-l border-zinc-200 pl-2 dark:border-zinc-700' : 'space-y-2'}>
        {entries.map((entry, i) => <OrderItem key={entry.id} entry={entry} parentId={parentId} index={i} count={entries.length} onMove={to => move(entry, to)}>{entry.area && group(entry.id)}</OrderItem>)}
      </ul>
    </SortableContext>;
  };
  return <Sheet open onClose={onClose} title={t('areas.sort')}>
    <div className="mb-4 rounded-xl border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-700 dark:bg-zinc-900">
      <label className="flex min-h-11 items-center gap-3 text-sm font-medium">
        <input type="checkbox" checked={!project.generalAreaHidden} onChange={e => updateProject(project, { generalAreaHidden: !e.target.checked }, { generalAreaHidden: !e.target.checked })} />
        {t('areas.showGeneral')}
      </label>
      <p className="text-sm text-zinc-500">{t('areas.generalHelp')}</p>
    </div>
    <p className="mb-4 text-sm text-zinc-500" id="area-order-help">{t('areas.orderHelp')}</p>
    <DndContext sensors={sensors} collisionDetection={siblingsOnly} onDragStart={e => setActive(String(e.active.id))} onDragCancel={() => setActive(null)} onDragEnd={e => {
      setActive(null);
      if (!e.over || e.active.id === e.over.id) return;
      const parentId = (e.active.data.current?.parentId as string | null) ?? null;
      const siblings = areaSiblings(areas, parentId, project.generalAreaPosition);
      const entry = siblings.find(a => a.id === e.active.id);
      const to = siblings.findIndex(a => a.id === e.over!.id);
      if (entry && to >= 0) move(entry, to);
    }}>
      {group(null)}
      <DragOverlay dropAnimation={null}>{active && <div className="rounded-xl border border-[var(--color-accent)] bg-white p-3 text-sm font-medium shadow-xl dark:bg-zinc-900">{areas.find(a => a.id === active)?.name ?? t('areas.general')}</div>}</DragOverlay>
    </DndContext>
    <p className="sr-only" role="status">{message}</p>
    <div className="mt-6 flex justify-end"><Button onClick={onClose}>{t('common.close')}</Button></div>
  </Sheet>;
}

function OrderItem({ entry, parentId, index, count, onMove, children }: { entry: AreaEntry; parentId: string | null; index: number; count: number; onMove: (to: number) => void; children: ReactNode }) {
  const disabled = entry.area?.version === 0;
  const sort = useSortable({ id: entry.id, data: { parentId }, disabled });
  const name = label(entry);
  const button = 'grid size-11 shrink-0 place-items-center rounded-lg text-zinc-500 hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-[var(--color-accent)] disabled:opacity-30 dark:hover:bg-zinc-800';
  return <li ref={sort.setNodeRef} style={{ transform: CSS.Translate.toString(sort.transform), transition: sort.transition, opacity: sort.isDragging ? 0.35 : undefined }} data-area-order-id={entry.id}>
    <div className="flex items-center gap-1 rounded-xl border border-zinc-200 bg-white p-1 dark:border-zinc-700 dark:bg-zinc-900">
      <button type="button" ref={sort.setActivatorNodeRef} {...sort.attributes} {...sort.listeners} aria-label={t('areas.orderDrag', { name })} aria-describedby="area-order-help" disabled={disabled} className={`${button} cursor-grab touch-manipulation active:cursor-grabbing`} onKeyDown={e => {
        if (!e.altKey || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
        e.preventDefault();
        const next = index + (e.key === 'ArrowUp' ? -1 : 1);
        if (next >= 0 && next < count) onMove(next);
      }}><GripVertical className="size-4" aria-hidden /></button>
      <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: entry.area?.color ?? '#a1a1aa' }} aria-hidden />
      <span className="min-w-0 flex-1 break-words px-1 text-sm font-medium">{name}</span>
      <button type="button" className={button} disabled={disabled || index === 0} aria-label={t('areas.orderUp', { name })} onClick={() => onMove(index - 1)}><ArrowUp className="size-4" aria-hidden /></button>
      <button type="button" className={button} disabled={disabled || index === count - 1} aria-label={t('areas.orderDown', { name })} onClick={() => onMove(index + 1)}><ArrowDown className="size-4" aria-hidden /></button>
    </div>
    {children}
  </li>;
}
