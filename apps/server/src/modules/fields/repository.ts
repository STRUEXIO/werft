import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { CustomFieldDto } from '@werft/contracts';
import { schema, type DB, type Tx } from '../../platform/db/index.js';
import { taskCondition, type Access } from '../access/service.js';

type Q = Tx | DB;
const { customField } = schema;

export function toFieldDto(r: typeof customField.$inferSelect): CustomFieldDto {
  return { id: r.id, listIds: r.listIds, name: r.name, kind: r.kind, options: r.kind === 'select' ? r.options : [], ...(r.kind === 'person' && r.source && r.source !== 'members' ? { source: r.source } : {}), ...(r.kind === 'person' && r.multiple ? { multiple: true } : {}), ...(r.showOnCard ? { showOnCard: true } : {}), position: r.position, version: r.version };
}

export async function fields(q: Q, projectId: string): Promise<CustomFieldDto[]> {
  const rows = await q.select().from(customField).where(eq(customField.projectId, projectId)).orderBy(asc(customField.position), asc(customField.id));
  return rows.map(toFieldDto);
}

/** Auch historische Werte einer sichtbaren, verschobenen Aufgabe bleiben lesbar. Keine Metadaten fremder Aufgaben. */
export async function visibleFields(q: Q, projectId: string, listIds: Set<string>, access?: Access): Promise<CustomFieldDto[]> {
  const all = await fields(q, projectId);
  const hidden = all.filter(f => f.listIds && !f.listIds.some(id => listIds.has(id)));
  if (!hidden.length) return all;
  const rows = await q.selectDistinct({ id: sql<string>`jsonb_object_keys(${schema.task.fields})` }).from(schema.task)
    .where(and(eq(schema.task.projectId, projectId), access ? taskCondition(access) : undefined));
  const used = new Set(rows.map(r => r.id));
  return all.filter(f => !f.listIds || f.listIds.some(id => listIds.has(id)) || used.has(f.id));
}

/** ADR 0240: Belegung eines Terminfelds – Termin-ID → sichtbare Aufgaben (ohne Archiv, ohne Unteraufgaben) */
export async function eventUsage(q: Q, projectId: string, fieldId: string, access: Access): Promise<{ eventId: string; taskId: string; title: string; done: boolean }[]> {
  const rows = await q
    .select({ eventId: sql<string>`${schema.task.fields}->>${fieldId}::text`, taskId: schema.task.id, title: schema.task.title, completedAt: schema.task.completedAt })
    .from(schema.task)
    .where(and(eq(schema.task.projectId, projectId), isNull(schema.task.archivedAt), sql`${schema.task.fields} ? ${fieldId}::text`, taskCondition(access)))
    .orderBy(schema.task.title);
  return rows.map((r) => ({ eventId: r.eventId, taskId: r.taskId, title: r.title, done: !!r.completedAt }));
}
