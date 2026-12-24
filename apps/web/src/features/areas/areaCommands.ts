import type { AreaDto, AreaRole, AreaVisibility } from '@werft/contracts';
import { keyBetween } from '@werft/domain';
import { newOpId, newUuid } from '../../platform/api.js';
import { outbox } from '../../platform/sync.js';
import { toast } from '../../platform/toast.js';
import { t } from '../../i18n/index.js';
import type { AssignKind } from './areaActions.js';

/** Area management will load only with their surface; starting basket handlers will remain in the starting package. */
export function createArea(projectId: string, areas: AreaDto[], meId: string, name: string, parentId: string | null, color: string | null, icon: AreaDto['icon'] = null): string {
  const opId = newOpId();
  const id = newUuid();
  const siblings = areas.filter((a) => a.parentId === parentId);
  const area: AreaDto = { id, projectId, parentId, name, color, icon, position: keyBetween(siblings.at(-1)?.position ?? null, null), visibility: 'project', members: [{ userId: meId, role: 'lead' }], version: 0 };
  void outbox
    .enqueue({ opId, kind: 'area.change', projectId, method: 'POST', url: `/api/projects/${projectId}/areas`, body: { opId, id, name, parentId, color, icon }, overlay: { type: 'areaCreate', area } })
    .catch(() => {});
  return id;
}

/**
 * ADR 0210: own private area “For me” – only upstairs, without a team, only visible to me. Without dialogue:
 * name and appearance can then be changed as with any area.
 */
export function createPrivateArea(projectId: string, areas: AreaDto[], meId: string): string {
  const opId = newOpId();
  const id = newUuid();
  const name = t('areas.private.defaultName');
  const top = areas.filter((a) => a.parentId === null);
  const area: AreaDto = { id, projectId, parentId: null, name, color: null, icon: null, position: keyBetween(top.at(-1)?.position ?? null, null), visibility: 'private', ownerId: meId, members: [], version: 0 };
  void outbox
    .enqueue({ opId, kind: 'area.change', projectId, method: 'POST', url: `/api/projects/${projectId}/areas`, body: { opId, id, name, parentId: null, color: null, icon: null, private: true }, overlay: { type: 'areaCreate', area } })
    .catch(() => {});
  toast(t('areas.private.created'));
  return id;
}

export function updateArea(a: AreaDto, patch: { icon?: AreaDto['icon']; name?: string; color?: string | null; visibility?: AreaVisibility }) {
  const opId = newOpId();
  void outbox
    .enqueue({ opId, kind: 'area.change', projectId: a.projectId, method: 'PATCH', url: `/api/areas/${a.id}`, body: { opId, expectedVersion: a.version, patch }, overlay: { type: 'areaPatch', areaId: a.id, fields: patch } })
    .catch(() => {});
}

export function moveArea(a: AreaDto, parentId: string | null, beforeId: string | null, position?: string) {
  const opId = newOpId();
  void outbox
    .enqueue({ opId, kind: 'area.move', projectId: a.projectId, method: 'POST', url: `/api/areas/${a.id}/move`, body: { opId, expectedVersion: a.version, parentId, beforeId }, overlay: { type: 'areaPatch', areaId: a.id, fields: { parentId, ...(position ? { position } : {}) } } })
    .catch(() => {});
}

export function dissolveArea(a: AreaDto) {
  const opId = newOpId();
  void outbox.enqueue({ opId, kind: 'area.dissolve', projectId: a.projectId, method: 'DELETE', url: `/api/areas/${a.id}`, body: { opId } }).catch(() => {});
  toast(t('areas.dissolved', { name: a.name }));
}

export function setAreaMember(a: AreaDto, userId: string, role: AreaRole) {
  const opId = newOpId();
  const members = a.members.some((m) => m.userId === userId) ? a.members.map((m) => (m.userId === userId ? { ...m, role } : m)) : [...a.members, { userId, role }];
  void outbox
    .enqueue({ opId, kind: 'area.change', projectId: a.projectId, method: 'PUT', url: `/api/areas/${a.id}/members/${userId}`, body: { opId, role }, overlay: { type: 'areaPatch', areaId: a.id, fields: { members } } })
    .catch(() => {});
}

export function removeAreaMember(a: AreaDto, userId: string) {
  const opId = newOpId();
  void outbox
    .enqueue({
      opId,
      kind: 'area.change',
      projectId: a.projectId,
      method: 'DELETE',
      url: `/api/areas/${a.id}/members/${userId}`,
      body: { opId },
      overlay: { type: 'areaPatch', areaId: a.id, fields: { members: a.members.filter((m) => m.userId !== userId) } },
    })
    .catch(() => {});
}

/* ---------- Assigning content ---------- */


const assignUrl = { list: '/api/lists', folder: '/api/folders', page: '/api/pages', topic: '/api/topics' } as const;

export function assignArea(kind: AssignKind, projectId: string, id: string, areaId: string | null) {
  const opId = newOpId();
  const overlay =
    kind === 'list'
      ? ({ type: 'listPatch', listId: id, fields: { areaId } } as const)
      : kind === 'folder'
        ? ({ type: 'folderPatch', folderId: id, fields: { areaId } } as const)
        : kind === 'page'
          ? ({ type: 'pagePatch', pageId: id, fields: { areaId } } as const)
          : ({ type: 'talkTopicPatch', topicId: id, fields: { areaId } } as const);
  void outbox.enqueue({ opId, kind: 'area.assign', projectId, method: 'PUT', url: `${assignUrl[kind]}/${id}/area`, body: { opId, areaId }, overlay, meta: { kind } }).catch(() => {});
}

