import type { FileDto, FolderDto, PageDto } from '@werft/contracts';
import { api, newOpId } from '../../platform/api.js';
import { outbox } from '../../platform/sync.js';
import { t } from '../../i18n/index.js';
import { offerUndo } from '../../platform/undo.js';
import type { MaterialContent } from './ContentAreaDrag.js';
const base = { page: '/api/pages', folder: '/api/folders', file: '/api/files' };
export function moveContentArea(content: MaterialContent, areaId: string | null, folderId?: string | null, createFolder?: { name: string }) {
  const { item, kind, projectId } = content;
  const opId = newOpId();
  const url = `${base[kind]}/${item.id}/area-move`;
  const body = { opId, expectedVersion: item.version, sourceAreaId: content.kind === 'file' ? content.areaId : content.item.areaId, areaId, ...(kind === 'file' ? { folderId: folderId ?? null, ...(createFolder ? { createFolder } : {}) } : {}) };
  const overlay = kind === 'file' ? { type: 'filePatch' as const, fileId: item.id, fields: { folderId: folderId ?? null } } : kind === 'page' ? { type: 'pagePatch' as const, pageId: item.id, fields: { parentId: null, areaId } } : { type: 'folderPatch' as const, folderId: item.id, fields: { parentId: null, areaId } };
  const done = outbox.enqueue<PageDto | FolderDto | FileDto>({ opId, kind: `contentArea.${kind}`, projectId, method: 'POST', url, body, overlay });
  // No automatic rebase: a concurrent move must be reviewed rather than overwritten.
  offerUndo(t('contentArea.moved'), [{ opId, done, revert: async () => {
    const result = await done;
    const current = kind === 'folder' ? (await api.get<{ folders: FolderDto[] }>(`/api/projects/${projectId}/files`)).folders.find(f => f.id === item.id) : await api.get<PageDto | FileDto>(`${base[kind]}/${item.id}`);
    if (!current || current.version !== result.version) return t('contentArea.changed');
    const restore = { opId: newOpId(), expectedVersion: current.version, sourceAreaId: areaId, areaId: content.kind === 'file' ? content.areaId : content.item.areaId, ...(content.kind === 'file' ? { folderId: content.item.folderId } : { parentId: content.item.parentId }) };
    await outbox.enqueue({ opId: restore.opId, kind: `contentArea.${kind}`, projectId, method: 'POST', url, body: restore });
    return null;
  } }]);
  void done.catch(() => {});
}
