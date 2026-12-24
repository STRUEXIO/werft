import { and, eq, sql } from 'drizzle-orm';
import type { CustomFieldDto } from '@werft/contracts';
import { unprocessable } from '../../app/errors.js';
import { schema, type Tx } from '../../platform/db/index.js';
import { ctxSees, seesTool } from '../access/service.js';
import { getProject, projectSettings } from '../projects/repository.js';
import type { ProjectCtx } from '../tasks/service.js';

/**
 * ADR 0239: Feldart „Termin“ – der Wert ist die ID eines Termins des Projekts. Datum und Titel kommen immer vom Termin;
 * wird er verschoben, wandert der Wert mit (es gibt nichts zu kopieren). Wird der Termin gelöscht, leert sich das Feld.
 */
const { projectEvent, customField, task } = schema;

export async function requireEventsTool(q: Tx, projectId: string) {
  const p = await getProject(q, projectId);
  if (!p || !(projectSettings(p).tools as string[]).includes('events')) throw unprocessable('Terminfelder brauchen das Werkzeug „Termine“ – schalte es zuerst zu.', { kind: ['ohne Termine'] });
}

export async function checkEventValue(tx: Tx, ctx: ProjectCtx, f: CustomFieldDto, raw: unknown): Promise<string> {
  if (typeof raw !== 'string' || !/^[0-9a-f-]{36}$/.test(raw)) throw unprocessable(`„${f.name}“ erwartet einen Termin.`, { [f.id]: ['ungültig'] });
  if (!seesTool(ctx.access, 'events')) throw unprocessable('Termine sind für dich in diesem Projekt nicht freigegeben.', { [f.id]: ['ohne Termine'] });
  const [e] = await tx.select({ id: projectEvent.id, areaId: projectEvent.areaId }).from(projectEvent).where(and(eq(projectEvent.projectId, ctx.projectId), eq(projectEvent.id, raw)));
  if (!e || !ctxSees(ctx, e.areaId)) throw unprocessable('Diesen Termin gibt es in diesem Projekt nicht.', { [f.id]: ['unbekannt'] });
  return raw;
}

/** Termin gelöscht: Terminfelder, die auf ihn zeigen, leeren */
export async function clearEventValues(tx: Tx, projectId: string, eventId: string) {
  const fields = await tx.select({ id: customField.id }).from(customField).where(and(eq(customField.projectId, projectId), eq(customField.kind, 'event')));
  for (const f of fields)
    await tx
      .update(task)
      .set({ fields: sql`${task.fields} - ${f.id}::text`, version: sql`${task.version} + 1`, updatedAt: new Date() })
      .where(and(eq(task.projectId, projectId), sql`${task.fields}->>${f.id}::text = ${eventId}`));
}
