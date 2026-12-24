import type { TaskStatusDto } from '@werft/contracts';
import { keyBetween } from '@werft/domain';
import { newOpId } from '../../platform/api.js';
import { outbox } from '../../platform/sync.js';

/** Spalte an einen Index verschieben (Menü „nach links/rechts“) */
export function moveStatus(projectId: string, s: TaskStatusDto, ordered: TaskStatusDto[], to: number) {
  if (to < 0 || to >= ordered.length || ordered[to]?.id === s.id) return;
  const others = ordered.filter((x) => x.id !== s.id);
  const prev = others[to - 1] ?? null;
  const next = others[to] ?? null;
  let position = s.position;
  try {
    position = keyBetween(prev?.position ?? null, next?.position ?? null);
  } catch {
    /* Server rechnet neu */
  }
  const opId = newOpId();
  void outbox
    .enqueue({
      opId,
      kind: 'status.move',
      projectId,
      method: 'POST',
      url: `/api/statuses/${s.id}/move`,
      body: { opId, expectedVersion: s.version, ...(prev ? { afterId: prev.id } : next ? { beforeId: next.id } : {}) },
      overlay: { type: 'statusPatch', statusId: s.id, fields: { position } },
    })
    .catch(() => {});
}

/** Farbe gilt für das ganze Projekt; Rückmeldung und Offline-Speicherung über den Ausgangskorb. */
export function setStatusColor(projectId: string, s: TaskStatusDto, color: string | null, icon: TaskStatusDto['icon'] = s.icon) {
  const opId = newOpId();
  void outbox.enqueue({
    opId, kind: 'status.update', projectId, method: 'PATCH', url: `/api/statuses/${s.id}`,
    body: { opId, expectedVersion: s.version, patch: { color, icon } },
    overlay: { type: 'statusPatch', statusId: s.id, fields: { color, icon } },
    meta: { colorBefore: s.color },
  }).catch(() => {});
}

