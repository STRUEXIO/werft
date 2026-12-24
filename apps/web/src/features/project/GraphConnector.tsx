import type { ReactNode } from 'react';
import { useDraggable, useDroppable } from '@dnd-kit/core';
import { ArrowRight } from 'lucide-react';
import { t } from '../../i18n/index.js';
import type { ConnectionIssue } from './dependencyGraph.js';

/** Both graph representations have distinct sensor IDs; touch and keyboard also use two-click linking. */
export function GraphConnector({ id, title, mode, editable, connecting, issue, onStart, onConnect, children }: {
  id: string; title: string; mode: 'desktop' | 'mobile'; editable: boolean; connecting: string;
  issue?: ConnectionIssue | null; onStart: () => void; onConnect: () => void; children: ReactNode;
}) {
  const drag = useDraggable({ id: `${mode}:source:${id}`, data: { taskId: id }, disabled: !editable });
  const drop = useDroppable({ id: `${mode}:target:${id}`, data: { taskId: id }, disabled: !editable });
  const available = !!connecting && connecting !== id;
  return <div ref={drop.setNodeRef} className={`relative size-full rounded-xl ${available && !issue ? 'ring-2 ring-green-600/50' : ''} ${drop.isOver && available ? issue ? 'outline-2 outline-red-600' : 'outline-2 outline-green-600' : ''}`} data-graph-task={id} data-graph-target={id} data-connectable={available && !issue ? 'true' : undefined}>
    {children}
    {editable && mode === 'desktop' && <>
      {available && <button type="button" data-graph-input={id} aria-label={t('graph.connectTarget', { title })} aria-disabled={!!issue} onClick={onConnect} className="absolute -left-5 top-1/2 z-10 grid size-11 -translate-y-1/2 place-items-center rounded-full border border-zinc-300 bg-white text-zinc-600 shadow-sm hover:bg-zinc-100 dark:border-zinc-600 dark:bg-zinc-900"><ArrowRight className="size-4" aria-hidden /></button>}
      <button ref={drag.setNodeRef} {...drag.attributes} {...drag.listeners} type="button" data-graph-output={id} aria-label={t('graph.connectFrom', { title })} aria-pressed={connecting === id} onClick={onStart} className="absolute -right-5 top-1/2 z-10 grid size-11 -translate-y-1/2 cursor-crosshair touch-none place-items-center rounded-full border border-zinc-300 bg-white text-zinc-600 shadow-sm hover:bg-zinc-100 aria-pressed:border-[var(--color-accent)] aria-pressed:text-[var(--color-accent-text)] dark:border-zinc-600 dark:bg-zinc-900"><ArrowRight className="size-4" aria-hidden /></button>
    </>}
  </div>;
}
