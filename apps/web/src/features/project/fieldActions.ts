import type { CustomFieldDto, FieldOptionDto, FieldValue, TaskDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { ApiError, newOpId, newUuid } from '../../platform/api.js';
import { keys, queryClient } from '../../platform/queries.js';
import { removeField, upsertField, upsertTask } from '../../platform/realtime.js';
import { outbox } from '../../platform/sync.js';
import { toast } from '../../platform/toast.js';

/**
 * Eigene Felder (P18, ADR 0021): Felder selbst nach Bestätigung (Struktur, wie Labels), Werte sofort (Overlay) und
 * als Delta – zwei Personen, zwei Felder, beide Änderungen bleiben.
 */
const failed = (err: unknown) => {
  if (err instanceof ApiError && err.status === 404) return;
  toast(t('sync.failed', { message: err instanceof Error ? err.message : t('task.failed') }), { kind: 'error' });
};

outbox.register('field.create', { done: (e, r) => upsertField(e.projectId, r as CustomFieldDto), fail: (_e, err) => failed(err) });
outbox.register('field.update', {
  done: (e, r) => upsertField(e.projectId, r as CustomFieldDto),
  fail: (e, err) => {
    const current = err instanceof ApiError && err.code === 'version_conflict' ? (err.body.current as CustomFieldDto) : null;
    const n = (e.meta?.rebases as number | undefined) ?? 0;
    if (current && n < 3) return { opId: newOpId(), body: { ...(e.body as object), expectedVersion: current.version }, meta: { ...e.meta, rebases: n + 1 } };
    if (current) upsertField(e.projectId, current);
    failed(err);
  },
});
outbox.register('field.remove', { done: (e) => removeField(e.projectId, (e.meta as { id: string }).id), fail: (_e, err) => failed(err) });
outbox.register('task.fields', {
  done: (e, r) => {
    upsertTask(e.projectId, r as TaskDto);
    // ADR 0240: Belegung der Terminfelder („vergeben“) neu laden
    void queryClient.invalidateQueries({ queryKey: ['p', e.projectId, 'field-usage'] });
    // ADR 0241: Terminfelder erscheinen als Bezug am Termin und an der Aufgabe
    void queryClient.invalidateQueries({ queryKey: ['p', e.projectId, 'links'] });
  },
  fail: (_e, err) => failed(err),
});

export function createField(projectId: string, name: string, kind: CustomFieldDto['kind'], options: FieldOptionDto[] = [], listIds: string[] | null = null, source?: CustomFieldDto['source'], extra: { multiple?: boolean; showOnCard?: boolean } = {}): Promise<CustomFieldDto> {
  const opId = newOpId();
  return outbox.enqueue<CustomFieldDto>({ opId, kind: 'field.create', projectId, method: 'POST', url: `/api/projects/${projectId}/fields`, body: { opId, id: newUuid(), name, kind, options, listIds, ...(source ? { source } : {}), ...(extra.multiple ? { multiple: true } : {}), ...(extra.showOnCard ? { showOnCard: true } : {}) } });
}

export function updateField(projectId: string, f: CustomFieldDto, patch: { name?: string; options?: FieldOptionDto[]; afterId?: string | null; listIds?: string[] | null; source?: CustomFieldDto['source']; multiple?: boolean; showOnCard?: boolean }) {
  const opId = newOpId();
  const { afterId, ...visible } = patch;
  queryClient.setQueryData(keys.snapshot(projectId), (old: { fields: CustomFieldDto[] } | undefined) => {
    if (!old) return old;
    let fields = old.fields.map((x) => (x.id === f.id ? { ...x, ...visible } : x));
    if (afterId !== undefined) {
      const me = fields.find((x) => x.id === f.id)!;
      fields = fields.filter((x) => x.id !== f.id);
      fields.splice(afterId ? fields.findIndex((x) => x.id === afterId) + 1 : 0, 0, me);
    }
    return { ...old, fields };
  });
  void outbox.enqueue({ opId, kind: 'field.update', projectId, method: 'PATCH', url: `/api/fields/${f.id}`, body: { opId, expectedVersion: f.version, patch } }).catch(() => {});
}

export function deleteField(projectId: string, f: CustomFieldDto) {
  const opId = newOpId();
  removeField(projectId, f.id);
  void outbox.enqueue({ opId, kind: 'field.remove', projectId, method: 'DELETE', url: `/api/fields/${f.id}`, body: { opId }, meta: { id: f.id } }).catch(() => {});
}

/** Werte als Delta; null leert. Sofort sichtbar über das Overlay. */
export function setFieldValues(task: TaskDto, set: Record<string, FieldValue | null>): Promise<unknown> {
  const opId = newOpId();
  const fields = { ...task.fields };
  for (const [id, v] of Object.entries(set)) {
    if (v === null || v === '' || v === false) delete fields[id];
    else fields[id] = v;
  }
  return outbox
    .enqueue({ opId, kind: 'task.fields', projectId: task.projectId, method: 'PATCH', url: `/api/tasks/${task.id}/fields`, body: { opId, set }, overlay: { type: 'patch', taskId: task.id, fields: { fields } } })
    .catch(() => {});
}
