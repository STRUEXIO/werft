import '../../i18n/deLazy.js';
import { useState } from 'react';
import type { FolderDto } from '@werft/contracts';
import { useQuery } from '@tanstack/react-query';
import { api, newUuid } from '../../platform/api.js';
import { useProjectSnapshot } from '../../platform/queries.js';
import { useRights } from '../../platform/rights.js';
import { t } from '../../i18n/index.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input } from '../../ui/ui.js';
import { TargetPicker, type TargetOption } from '../../ui/TargetPicker.js';
import { areaTree } from './AreaBar.js';
import { contentArea, contentName, type MaterialContent } from './ContentAreaDrag.js';
import { closeContentAreaMove, type ContentAreaRequest } from './contentAreaMove.js';
import { moveContentArea } from './contentAreaActions.js';
import { LoadError, ViewSkeleton } from '../../ui/Skeleton.js';

export function ContentAreaMoveDialog({ request }: { request: ContentAreaRequest<MaterialContent> }) {
  const { content } = request, pid = content.projectId;
  const snapshot = useProjectSnapshot(pid);
  const rights = useRights();
  const foldersQuery = useQuery({ queryKey: ['p', pid, 'files', 'area-targets'], queryFn: () => api.get<{ folders: FolderDto[] }>(`/api/projects/${pid}/files`), enabled: content.kind === 'file', staleTime: 0 });
  const [area, setArea] = useState(request.areaId);
  const [folder, setFolder] = useState<string | null | undefined>(undefined);
  const [newName, setNewName] = useState(t('tools.files'));
  const [newId] = useState(newUuid);
  const snap = snapshot.data;
  const source = contentArea(content);
  const name = contentName(content);
  const close = closeContentAreaMove;
  if (!rights.edit || rights.guest) return null;
  if (snapshot.error || foldersQuery.error) return <Sheet open onClose={close} title={t('areas.assign')}><LoadError onRetry={() => { void snapshot.refetch(); void foldersQuery.refetch(); }} /></Sheet>;
  if (!snap || (content.kind === 'file' && !foldersQuery.data)) return <Sheet open onClose={close} title={t('areas.assign')}><ViewSkeleton kind="list" />{foldersQuery.fetchStatus === 'paused' && <p>{t('feedback.offline')}</p>}</Sheet>;
  const areas = snap.areas.filter(a => a.version > 0);
  const title = t('areas.assignTitle', { name });
  if (area === undefined) return <TargetPicker key="areas" title={title} closeOnPick={false} onClose={close} onPick={id => setArea(id === 'general' ? null : id)} options={[
    { id: 'general', label: t('areas.general'), current: source === null },
    ...areaTree(areas).map(({ area: a, depth }) => ({ id: a.id, label: a.name, depth, current: a.id === source })),
  ]} />;
  if (area === source || (area !== null && !areas.some(a => a.id === area))) return <Sheet open onClose={close} title={title}><p>{t('contentArea.changed')}</p></Sheet>;
  const folders = (foldersQuery.data?.folders ?? []).filter(f => f.areaId === area && f.version > 0);
  const creating = content.kind === 'file' && area !== null && !folders.length;
  if (content.kind === 'file' && folder === undefined && !creating) {
    const path = (f: FolderDto) => {
      const out = [f.name]; let p = f.parentId;
      for (let n = 0; p && n < 100; n++) { const parent = folders.find(x => x.id === p); if (!parent) break; out.unshift(parent.name); p = parent.parentId; }
      return out.join(' › ');
    };
    const options: TargetOption[] = [...(area === null ? [{ id: 'root', label: t('files.rootFolder') }] : []), ...folders.map(f => ({ id: f.id, label: path(f) }))];
    return <TargetPicker key={`folders:${area}`} title={t('contentArea.pickFolder', { name })} closeOnPick={false} onClose={close} onPick={id => setFolder(id === 'root' ? null : id)} options={options} />;
  }
  const targetName = area ? areas.find(a => a.id === area)!.name : t('areas.general');
  const fromPrivate = areas.find(a => a.id === source)?.visibility === 'private';
  const toPrivate = areas.find(a => a.id === area)?.visibility === 'private';
  const commit = () => {
    moveContentArea(content, area, creating ? newId : folder, creating ? { name: newName.trim() } : undefined);
    close();
  };
  return <Sheet open onClose={close} title={title}><div className="space-y-4" data-content-area-confirm="">
    <p>{t('contentArea.confirm', { name, area: targetName })}</p>
    {content.kind !== 'file' && <p className="text-sm text-zinc-500">{t(content.item.parentId ? 'contentArea.detach' : 'contentArea.subtree')}</p>}
    {content.kind === 'file' && !creating && <p className="text-sm">{t('contentArea.folder', { name: folder ? folders.find(f => f.id === folder)?.name ?? '' : t('files.rootFolder') })}</p>}
    {creating && <label className="block space-y-2 text-sm">{t('contentArea.newFolder')}<Input value={newName} maxLength={255} onChange={e => setNewName(e.target.value)} /></label>}
    {fromPrivate !== toPrivate && <p data-content-private-confirm="" className="rounded-lg border border-amber-300 p-3 text-sm">{t(toPrivate ? 'areas.private.hideText' : 'areas.private.publishText', { name, target: targetName })}</p>}
    <div className="flex gap-2"><Button variant="ghost" onClick={close}>{t('common.cancel')}</Button><Button variant="primary" disabled={creating && !newName.trim()} onClick={commit} data-content-area-move="">{t('contentArea.move')}</Button></div>
  </div></Sheet>;
}

