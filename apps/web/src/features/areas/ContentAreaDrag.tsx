import { createContext, useContext, useId, type ReactNode } from 'react';
import { DndContext, DragOverlay, pointerWithin, useDraggable, useDndContext, type DragEndEvent } from '@dnd-kit/core';
import type { FileDto, FolderDto, PageDto, ProjectEventDto, ContactDto, IntakeItemDto, TopicDto, JournalEntryDto } from '@werft/contracts';
import { createPortal } from 'react-dom';
import { useDragSensors } from '../project/TaskList.js';
import { ContentAreaDropTargets, withAreaTargets, useTaskAreaDropEnabled } from './TaskAreaDrop.js';
import { openContentAreaMove } from './contentAreaMove.js';
export type MaterialContent = { projectId: string; kind: 'page'; item: PageDto } | { projectId: string; kind: 'folder'; item: FolderDto } | { projectId: string; kind: 'file'; item: FileDto; areaId: string | null };
export type BusinessContent = { projectId: string; kind: 'event'; item: ProjectEventDto } | { projectId: string; kind: 'contact'; item: ContactDto } | { projectId: string; kind: 'intake'; item: IntakeItemDto } | { projectId: string; kind: 'topic'; item: TopicDto } | { projectId: string; kind: 'journal'; item: JournalEntryDto };
export type AreaContent = MaterialContent | BusinessContent;
export const contentArea = (content: AreaContent) => content.kind === 'file' ? content.areaId : content.item.areaId;
export const contentName = (content: AreaContent) => content.kind === 'page' || content.kind === 'event' || content.kind === 'topic' || content.kind === 'journal' ? content.item.title : content.kind === 'intake' ? content.item.subject : content.item.name;
const LocalDrag = createContext(false);
export function useContentDrag(content: AreaContent, enabled = true) {
  const instance=useId();
  const areaAvailable = useTaskAreaDropEnabled();
  const available = useContext(LocalDrag) || areaAvailable;
  return useDraggable({ id: `${content.kind}:${content.item.id}:${instance}`, data: { areaContent: content }, disabled: !available || !enabled || content.item.version < 1 });
}
export function dropContentInArea(event: DragEndEvent) {
  const content = event.active.data.current?.areaContent as AreaContent | undefined;
  if (!content || !event.over?.data.current || !('taskArea' in event.over.data.current)) return false;
  const areaId = event.over.data.current.taskArea as string | null;
  if (areaId !== contentArea(content)) openContentAreaMove(content, areaId);
  return true;
}
const collision = withAreaTargets(pointerWithin);
export function ContentAreaDrag({ children, local = false, onLocalDrop }: { children: ReactNode; local?:boolean; onLocalDrop?:(event:DragEndEvent)=>void }) {
  const sensors = useDragSensors();
  return <DndContext sensors={sensors} collisionDetection={collision} onDragEnd={event=>{if(!dropContentInArea(event))onLocalDrop?.(event);}}><LocalDrag.Provider value={local}><ContentAreaTargets />{children}<ContentPreview /></LocalDrag.Provider></DndContext>;
}
export function ContentAreaTargets() {
  const { active } = useDndContext();
  const content = active?.data.current?.areaContent as AreaContent | undefined;
  return <ContentAreaDropTargets item={content ? { id: content.item.id, areaId: contentArea(content) } : null} />;
}
function ContentPreview() {
  const { active } = useDndContext();
  const content = active?.data.current?.areaContent as AreaContent | undefined;
  return createPortal(<DragOverlay dropAnimation={null} zIndex={60}>{content && <div className="max-w-72 truncate rounded-xl border border-[var(--color-accent)] bg-white p-3 text-sm shadow-xl dark:bg-zinc-900">{contentName(content)}</div>}</DragOverlay>, document.body);
}
export function ContentDragItem({ content, children, className, enabled = true }: { content: AreaContent; children: ReactNode; className?: string; enabled?: boolean }) {
  const drag = useContentDrag(content, enabled);
  return <li onDragStart={e => e.preventDefault()} ref={drag.setNodeRef} {...drag.listeners} className={className} style={{ opacity: drag.isDragging ? 0.4 : undefined }} data-content-drag={content.item.id}>{children}</li>;
}
