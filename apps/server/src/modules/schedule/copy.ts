import { and, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { addDays, utcToZoned, zonedToUtc } from '@werft/domain';
import { schema } from '../../platform/db/index.js';
import { mapArea } from '../areas/copy.js';
import type { CopyRun } from '../templates/types.js';

/**
 * ADR 0072: Dates come with the duplicate/create as template – not cancelled, only responsible persons when
 * they come with them. With a new first date they wander around the same calendar days; times remain local time
 * (even over a time change).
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
  // ADR 0079: Series remain series (new common identifier)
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
      // ADR 0074: the cut-off date rule comes with (the copy keeps the cut-off dates)
      anchorRule: e.anchorRule,
      seriesId: e.seriesId ? series.get(e.seriesId)! : null,
      seriesIndex: e.seriesIndex,
      seriesCount: e.seriesCount,
      seriesRule: e.seriesRule,
      createdBy: run.actorId,
    };
  });
  // Cancelled dates do not come with – recounting the number and space in the series
  const bySeries = new Map<string, typeof values>();
  for (const v of values) if (v.seriesId) bySeries.set(v.seriesId, [...(bySeries.get(v.seriesId) ?? []), v]);
  for (const list of bySeries.values()) {
    list.sort((a, b) => (a.seriesIndex ?? 0) - (b.seriesIndex ?? 0));
    list.forEach((v, i) => ((v.seriesIndex = i + 1), (v.seriesCount = list.length)));
  }
  await run.tx.insert(schema.projectEvent).values(values);
}

/**
 * ADR 0114: Modify date bindings of copied tasks to the copied dates; without co-copied date, the due date is
 * fixed (binding is omitted) `copyTasks` and `copyEvents`.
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
