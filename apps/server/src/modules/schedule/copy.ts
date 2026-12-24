import { and, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { addDays, utcToZoned, zonedToUtc } from '@werft/domain';
import { schema } from '../../platform/db/index.js';
import { mapArea } from '../areas/copy.js';
import type { CopyRun } from '../templates/types.js';

/**
 * ADR 0072: Termine kommen beim Duplizieren/als Vorlage mit – abgesagte nicht, Verantwortliche nur, wenn sie mitkommen.
 * Mit neuem ersten Termin wandern sie um dieselben Kalendertage; Uhrzeiten bleiben Ortszeit (auch über eine
 * Zeitumstellung hinweg).
 */
export async function copyEvents(run: CopyRun) {
  const rows = (await run.tx.select().from(schema.projectEvent).where(eq(schema.projectEvent.projectId, run.from))).filter((e) => !e.cancelledAt && run.access.sees(e.areaId));
  if (!rows.length) return;
  const shift = (at: Date, zone: string) => {
    if (!run.shiftDays) return at;
    const l = utcToZoned(at, zone);
    const r = zonedToUtc(addDays(l.day, run.shiftDays), l.time, zone);
    return r.kind === 'ok' ? r.at : r.kind === 'ambiguous' ? r.earlier : new Date(at.getTime() + run.shiftDays * 86_400_000);
  };
  // ADR 0079: Serien bleiben Serien (neue gemeinsame Kennung)
  const series = new Map<string, string>();
  const values = rows.map((e) => {
    const id = randomUUID();
    if (e.seriesId && !series.has(e.seriesId)) series.set(e.seriesId, randomUUID());
    run.maps.event.set(e.id, id);
    return {
      id,
      workspaceId: run.workspaceId,
      projectId: run.to,
      areaId: mapArea(run, e.areaId),
      title: e.title,
      allDay: e.allDay,
      startDay: e.startDay ? addDays(e.startDay, run.shiftDays) : null,
      endDay: e.endDay ? addDays(e.endDay, run.shiftDays) : null,
      startAt: e.startAt ? shift(e.startAt, e.timeZone) : null,
      endAt: e.endAt ? shift(e.endAt, e.timeZone) : null,
      timeZone: e.timeZone,
      location: e.location,
      onlineUrl: e.onlineUrl,
      notes: e.notes,
      responsibleIds: e.responsibleIds.filter((u) => run.members.has(u)),
      agenda: e.agenda,
      // ADR 0074: die Stichtag-Regel kommt mit (die Kopie behält die Stichtage)
      anchorRule: e.anchorRule,
      seriesId: e.seriesId ? series.get(e.seriesId)! : null,
      seriesIndex: e.seriesIndex,
      seriesCount: e.seriesCount,
      seriesRule: e.seriesRule,
      createdBy: run.actorId,
    };
  });
  // abgesagte Termine kommen nicht mit – Platz und Anzahl in der Serie neu zählen
  const bySeries = new Map<string, typeof values>();
  for (const v of values) if (v.seriesId) bySeries.set(v.seriesId, [...(bySeries.get(v.seriesId) ?? []), v]);
  for (const list of bySeries.values()) {
    list.sort((a, b) => (a.seriesIndex ?? 0) - (b.seriesIndex ?? 0));
    list.forEach((v, i) => ((v.seriesIndex = i + 1), (v.seriesCount = list.length)));
  }
  await run.tx.insert(schema.projectEvent).values(values);
}

/**
 * ADR 0114: Terminbindungen kopierter Aufgaben auf die kopierten Termine umstellen; ohne mitkopierten Termin wird die
 * Fälligkeit fest (Bindung entfällt). Läuft nach `copyTasks` und `copyEvents`.
 */
export async function remapBindings(run: CopyRun) {
  const bound = await run.tx
    .select({ id: schema.task.id, b: schema.task.eventBinding })
    .from(schema.task)
    .where(and(eq(schema.task.projectId, run.to), sql`${schema.task.eventBinding} is not null`));
  for (const t of bound) {
    const to = run.maps.event.get(t.b!.eventId);
    await run.tx.update(schema.task).set({ eventBinding: to ? { ...t.b!, eventId: to } : null }).where(eq(schema.task.id, t.id));
  }
}
