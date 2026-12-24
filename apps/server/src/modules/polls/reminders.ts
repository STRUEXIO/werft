import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { utcToZoned } from '@werft/domain';
import { singleton } from '../../platform/cluster.js';
import { db, schema } from '../../platform/db/index.js';
import { notify } from '../notifications/service.js';
import { calendarOf } from '../workspaces/calendar.js';

const { poll, pollVote, project, projectMember } = schema;
export const REMIND_HOUR = 9;

/** Day before (YYYY-MM-DD), without time zone arithmetic */
export function dayBefore(day: string): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/** Is the reminder due? From 9 o'clock on the day before the deadline (or on the deadline day itself, if later) */
export function reminderDue(deadline: string, localDay: string, localTime: string): boolean {
  return localDay >= dayBefore(deadline) && localDay <= deadline && Number(localTime.slice(0, 2)) >= REMIND_HOUR;
}

/**
 * 0.308: one reminder per deadline for open polls – to project members who have not answered yet. Whether someone
 * sees the poll (tool, area, guests) is decided by `notify` exactly as for every notice; the person's notification
 * settings (inbox, mail, push) apply. Link answers (ADR 0308) have no account and are never reminded.
 */
export async function runPollReminders(now = new Date()): Promise<number> {
  let sent = 0;
  await singleton('poll-reminders', async () => {
    const rows = await db
      .select({ id: poll.id, workspaceId: poll.workspaceId, projectId: poll.projectId, title: poll.title, deadline: poll.deadline })
      .from(poll)
      .innerJoin(project, eq(project.id, poll.projectId))
      .where(and(eq(poll.state, 'open'), isNotNull(poll.deadline), isNull(poll.remindedAt), isNull(project.archivedAt), sql`coalesce((${project.settings}->>'template')::boolean, false) = false`))
      .limit(500);
    for (const r of rows) {
      const zone = (await calendarOf(r.workspaceId)).zone;
      const local = utcToZoned(now, zone);
      if (!reminderDue(r.deadline!, local.day, local.time)) {
        // deadline already passed without a reminder (e.g. set to today after 9 o'clock yesterday): never remind late
        if (local.day > r.deadline!) await db.update(poll).set({ remindedAt: now }).where(eq(poll.id, r.id));
        continue;
      }
      await db.transaction(async (tx) => {
        const [locked] = await tx.select({ remindedAt: poll.remindedAt, state: poll.state }).from(poll).where(eq(poll.id, r.id)).for('update');
        if (!locked || locked.remindedAt || locked.state !== 'open') return;
        await tx.update(poll).set({ remindedAt: now }).where(eq(poll.id, r.id));
        const members = await tx.select({ userId: projectMember.userId }).from(projectMember).where(eq(projectMember.projectId, r.projectId));
        const votes = await tx.select({ userId: pollVote.userId }).from(pollVote).where(eq(pollVote.pollId, r.id));
        const voted = new Set(votes.map((v) => v.userId));
        const to = members.map((m) => m.userId).filter((u) => !voted.has(u));
        if (!to.length) return;
        const got = await notify(tx, { workspaceId: r.workspaceId, projectId: r.projectId, taskId: null, pollId: r.id, kind: 'poll', actorId: null, title: r.title, excerpt: `Frist: ${r.deadline!.split('-').reverse().join('.')}`, userIds: to });
        sent += got.length;
      });
    }
  });
  return sent;
}
