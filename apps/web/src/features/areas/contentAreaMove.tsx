import { lazy, Suspense, useSyncExternalStore } from 'react';
import type { AreaContent, MaterialContent, BusinessContent } from './ContentAreaDrag.js';
export type ContentAreaRequest<T extends AreaContent = AreaContent> = { content: T; areaId?: string | null };
let current: ContentAreaRequest | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(fn => fn());
export function openContentAreaMove(content: AreaContent, areaId?: string | null) { current = { content, areaId }; emit(); }
export function closeContentAreaMove() { current = null; emit(); }
const Dialog = lazy(() => import('./ContentAreaMoveDialog.js').then(m => ({ default: m.ContentAreaMoveDialog })));
const BusinessDialog = lazy(() => import('./BusinessAreaMoveDialog.js').then(m => ({ default: m.BusinessAreaMoveDialog })));
export function ContentAreaMoveHost({ projectId }: { projectId: string }) {
  const request = useSyncExternalStore(fn => { listeners.add(fn); return () => { listeners.delete(fn); }; }, () => current);
  if (!request || request.content.projectId !== projectId) return null;
  const key = `${request.content.kind}:${request.content.item.id}:${request.areaId}`;
  return <Suspense fallback={null}>{['event', 'contact', 'intake', 'topic', 'journal'].includes(request.content.kind) ? <BusinessDialog key={key} request={request as ContentAreaRequest<BusinessContent>} /> : <Dialog key={key} request={request as ContentAreaRequest<MaterialContent>} />}</Suspense>;
}
