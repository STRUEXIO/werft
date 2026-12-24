import { eq, inArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { addDays, todayIn } from '@werft/domain';
import { schema } from '../../platform/db/index.js';
import { mapArea } from '../areas/copy.js';
import { calendarOf } from '../workspaces/calendar.js';
import type { CopyRun } from '../templates/types.js';

/**
 * ADR 0316: Abstimmungen kommen beim Duplizieren/als Vorlage mit – als neue, offene Abstimmung mit Frage, Optionen
 * und Einstellungen, aber ohne Antworten (auch nicht über Link), ohne Abstimmungslink, Ergebnis, angelegten Termin
 * und Erinnerungsstand. Terminvorschläge und Frist wandern mit dem neuen Starttermin; liegt die Frist danach in
 * der Vergangenheit, entfällt sie (sonst wäre die Abstimmung sofort zu).
 */
export async function copyPolls(run: CopyRun) {
  const rows = (await run.tx.select().from(schema.poll).where(eq(schema.poll.projectId, run.from))).filter((p) => run.access.sees(p.areaId));
  if (!rows.length) return;
  const options = await run.tx.select().from(schema.pollOption).where(inArray(schema.pollOption.pollId, rows.map((p) => p.id)));
  const today = todayIn((await calendarOf(run.workspaceId)).zone);
  const move = (d: string) => addDays(d, run.shiftDays);
  for (const p of rows) {
    const id = randomUUID();
    const deadline = p.deadline ? move(p.deadline) : null;
    await run.tx.insert(schema.poll).values({
      id,
      workspaceId: run.workspaceId,
      projectId: run.to,
      areaId: mapArea(run, p.areaId),
      kind: p.kind,
      title: p.title,
      description: p.description,
      multiple: p.multiple,
      allowMaybe: p.allowMaybe,
      hideVotes: p.hideVotes,
      deadline: deadline && deadline >= today ? deadline : null,
      createdBy: run.actorId,
    });
    const mine = options.filter((o) => o.pollId === p.id).sort((a, b) => a.position - b.position);
    if (mine.length)
      await run.tx.insert(schema.pollOption).values(
        mine.map((o) => ({
          id: randomUUID(),
          pollId: id,
          position: o.position,
          label: o.label,
          when: o.when ? { ...o.when, startDay: move(o.when.startDay), ...(o.when.endDay ? { endDay: move(o.when.endDay) } : {}) } : null,
        })),
      );
  }
}
