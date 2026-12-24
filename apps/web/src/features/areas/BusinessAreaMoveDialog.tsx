import '../../i18n/deLazy.js';
import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ProjectEventDto } from '@werft/contracts';
import { api } from '../../platform/api.js';
import { useProjectSnapshot } from '../../platform/queries.js';
import { useRights } from '../../platform/rights.js';
import { t } from '../../i18n/index.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Field, Select } from '../../ui/ui.js';
import { TargetPicker } from '../../ui/TargetPicker.js';
import { LoadError, ViewSkeleton } from '../../ui/Skeleton.js';
import { areaTree } from './AreaBar.js';
import { contentName, type BusinessContent } from './ContentAreaDrag.js';
import { closeContentAreaMove, type ContentAreaRequest } from './contentAreaMove.js';
import { moveBusinessArea } from './businessAreaActions.js';
export function BusinessAreaMoveDialog({ request }: { request: ContentAreaRequest<BusinessContent> }) {
  const { content } = request, pid = content.projectId, source = content.item.areaId;
  const snap = useProjectSnapshot(pid);
  const rights = useRights();
  const series = content.kind === 'event' ? content.item.series : null;
  const events = useQuery({ queryKey: ['p', pid, 'events', 'list'], queryFn: () => api.get<{ items: ProjectEventDto[] }>(`/api/projects/${pid}/events`), enabled: !!series });
  const initialEvents = useRef<ProjectEventDto[] | null>(null);
  if (events.data && !initialEvents.current) initialEvents.current = events.data.items;
  const [area, setArea] = useState(request.areaId);
  const [scope, setScope] = useState<'one' | 'following'>('one');
  const [assignee, setAssignee] = useState('keep');
  const close = closeContentAreaMove;
  const title = t('areas.assignTitle', { name: contentName(content) });
  if (!rights.edit || rights.guest) return null;
  if (snap.error) return <Sheet open onClose={close} title={title}><LoadError onRetry={() => void snap.refetch()} /></Sheet>;
  if (!snap.data) return <Sheet open onClose={close} title={title}><ViewSkeleton kind="list" /></Sheet>;
  const areas = snap.data.areas.filter(a => a.version > 0);
  if (area === undefined) return <TargetPicker key="areas" title={title} onClose={close} closeOnPick={false} onPick={id => setArea(id === 'general' ? null : id)} options={[
    { id: 'general', label: t('areas.general'), current: source === null },
    ...areaTree(areas).map(({area:a,depth}) => ({id:a.id,label:a.name,depth,current:a.id===source})),
  ]} />;
  if (area === source || (area !== null && !areas.some(a => a.id === area))) return <Sheet open onClose={close} title={title}><p>{t('contentArea.changed')}</p></Sheet>;
  const following = series ? (initialEvents.current ?? []).filter(e => e.series?.id === series.id && e.series.index >= series.index) : [];
  const complete = !!series && !events.isError && following.length === series.count - series.index + 1;
  const fromPrivate = areas.find(a => a.id === source)?.visibility === 'private';
  const toPrivate = areas.find(a => a.id === area)?.visibility === 'private';
  const losesAccess = content.kind === 'intake' && snap.data.project.limits?.intake === 'assigned' && assignee !== 'keep' && (assignee === 'none' || assignee !== content.item.assigneeId);
  const target = areas.find(a => a.id === area)?.name ?? t('areas.general');
  return <Sheet open onClose={close} title={title}><div className="space-y-4" data-business-area-confirm="">
    <p>{t('contentArea.confirm', {name:contentName(content),area:target})}</p>
    <p className="text-sm text-zinc-500">{t(`businessArea.${content.kind}Hint`)}</p>
    {series && <Field label={t('businessArea.scope')}><Select value={scope} onChange={e => setScope(e.target.value as 'one' | 'following')} data-business-area-scope=""><option value="one">{t('businessArea.one')}</option><option value="following" disabled={!complete}>{t('businessArea.following', {n:series.count-series.index+1})}</option></Select>{!complete && <p className="text-sm text-zinc-500">{t('businessArea.incomplete')}</p>}</Field>}
    {content.kind === 'intake' && <Field label={t('businessArea.assignee')}><Select value={assignee} onChange={e => setAssignee(e.target.value)} data-business-area-assignee=""><option value="keep">{t('businessArea.keepAssignee')}</option><option value="none">{t('intake.nobody')}</option>{snap.data.members.filter(m => m.role !== 'guest').map(m => <option key={m.userId} value={m.userId}>{m.name}</option>)}</Select></Field>}
    {losesAccess && <p className="rounded-lg border border-amber-300 p-3 text-sm">{t('businessArea.handoffWarning')}</p>}
    {fromPrivate !== toPrivate && <p data-business-private-confirm="" className="rounded-lg border border-amber-300 p-3 text-sm">{t(toPrivate ? 'areas.private.hideText' : 'areas.private.publishText',{name:contentName(content),target})}</p>}
    <div className="flex gap-2"><Button variant="ghost" onClick={close}>{t('common.cancel')}</Button><Button variant="primary" disabled={scope === 'following' && !complete} data-business-area-move="" onClick={() => {
      moveBusinessArea(content, area, {scope, losesAccess, events:scope === 'following' ? following.map(e => ({id:e.id,version:e.version,areaId:e.areaId})) : undefined, ...(content.kind === 'intake' && assignee !== 'keep' ? {assigneeId:assignee === 'none' ? null : assignee} : {})}); close();
    }}>{t('contentArea.move')}</Button></div>
  </div></Sheet>;
}
