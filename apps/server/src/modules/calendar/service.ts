import { policyAllows, requirePolicy } from '../policies/rules.js';
import { feedEvents } from '../schedule/service.js';
import { createHash, randomBytes } from 'node:crypto';
import { and, asc, eq, gte, isNotNull, isNull } from 'drizzle-orm';
import type { CalendarFeedDto } from '@werft/contracts';
import { addDays, meetingLink } from '@werft/domain';
import { config } from '../../app/config.js';
import type { SessionUser } from '../../app/context.js';
import { db, schema } from '../../platform/db/index.js';
import { runOperation } from '../../platform/ops.js';
import { taskCondition } from '../access/service.js';
import { projectAccess } from '../projects/policy.js';
import { toIcs } from './ics.js';

/**
 * calendar subscription (P16), ADR 0019: Calendar apps don't send you a login -- the secret address is the
 * access now sees in the project (access area); without membership 404.
 */
const { calendarFeed, task, project } = schema;
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const urlOf = (token: string) => `${config.publicUrl}/api/ics/${token}.ics`;
type Ctx = { actor: SessionUser; workspaceId: string; projectId: string };

export async function feedState(projectId: string, userId: string): Promise<CalendarFeedDto> {
  const [row] = await db.select().from(calendarFeed).where(and(eq(calendarFeed.projectId, projectId), eq(calendarFeed.userId, userId)));
  return { active: !!row, createdAt: row?.createdAt.toISOString() ?? null };
}

/** Create or renew – the old address becomes invalid; the new one is only in this answer */
export async function createFeed(ctx: Ctx, opId: string) {
  await requirePolicy(ctx.workspaceId, 'calendarFeeds');
  return runOperation<CalendarFeedDto>(
    { scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'calendar.feed', request: { projectId: ctx.projectId } },
    201,
    async (tx) => {
      const token = randomBytes(32).toString('base64url');
      await tx.delete(calendarFeed).where(and(eq(calendarFeed.projectId, ctx.projectId), eq(calendarFeed.userId, ctx.actor.id)));
      const [row] = await tx.insert(calendarFeed).values({ workspaceId: ctx.workspaceId, projectId: ctx.projectId, userId: ctx.actor.id, tokenHash: hash(token) }).returning();
      return { active: true, createdAt: row!.createdAt.toISOString(), url: urlOf(token) };
    },
    ({ url: _secret, ...rest }) => rest,
  );
}

export async function revokeFeed(ctx: Ctx, opId: string) {
  return runOperation<CalendarFeedDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'calendar.feed.revoke', request: { projectId: ctx.projectId } }, 200, async (tx) => {
    await tx.delete(calendarFeed).where(and(eq(calendarFeed.projectId, ctx.projectId), eq(calendarFeed.userId, ctx.actor.id)));
    return { active: false, createdAt: null };
  });
}

/** Content of the subscription (or zero: unknown address, no longer accessed, archived project) */
export async function feedIcs(token: string): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  const [feed] = await db.select().from(calendarFeed).where(eq(calendarFeed.tokenHash, hash(token)));
  if (!feed) return null;
  const access = await projectAccess(feed.userId, feed.projectId);
  if (!access) return null;
  const [p] = await db.select({ name: project.name, archivedAt: project.archivedAt, workspaceId: project.workspaceId }).from(project).where(eq(project.id, feed.projectId));
  if (!p || p.archivedAt) return null;
  // ADR 0282: policy off = existing subscriptions rest as well
  if (!(await policyAllows(p.workspaceId, 'calendarFeeds'))) return null;
  // Review 60 days, all coming (at most 2000)
  const from = addDays(new Date().toISOString().slice(0, 10), -60);
  const rows = await db
    .select({ id: task.id, title: task.title, due: task.dueDate, done: task.completedAt, milestone: task.milestone, updatedAt: task.updatedAt })
    .from(task)
    .where(and(eq(task.projectId, feed.projectId), isNull(task.archivedAt), isNotNull(task.dueDate), gte(task.dueDate, from), taskCondition(access)))
    .orderBy(asc(task.dueDate), asc(task.id))
    .limit(2000);
  const tasks = rows.map((r) => {
    const url = `${config.publicUrl}/p/${feed.projectId}?aufgabe=${r.id}`;
    return { uid: `${r.id}@werft`, day: r.due!, summary: `${r.done ? '✓ ' : ''}${r.milestone ? '◆ ' : ''}${r.title}`, description: url, url, stamp: r.updatedAt };
  });
  // ADR 0072: Project dates (planned and cancelled), only visible; no people, no notes. ADR 0076: the sequence
  // (Program points) is in the description before the link.
  const events = (await feedEvents(db, feed.projectId, access))
    .filter((e) => e.endDay! >= from)
    .map((e) => {
      const url = `${config.publicUrl}/p/${feed.projectId}/termine?termin=${e.id}`;
      const agenda = (e.agenda ?? []).map((x) => (x.time ? `${x.time} ${x.title}` : `– ${x.title}`)).join('\n');
      // ADR 0231: Participation link first in the description (all calendars make it clickable), without location also as a location
      const meeting = meetingLink(e.onlineUrl);
      const join = meeting && e.onlineUrl ? `${meeting.known ? `${meeting.provider} – ` : ''}Online teilnehmen: ${e.onlineUrl}` : '';
      const text = [join, agenda, url].filter(Boolean).join('\n\n');
      return { uid: `${e.id}@werft-termin`, day: e.startDay!, endDay: e.endDay!, ...(e.startAt && e.endAt ? { startAt: e.startAt, endAt: e.endAt } : {}), summary: e.title, location: e.location ?? (meeting ? e.onlineUrl : null), conference: meeting && e.onlineUrl ? { url: e.onlineUrl, label: meeting.provider } : null, description: text, url, stamp: e.updatedAt, cancelled: !!e.cancelledAt, sequence: e.version, busy: true };
    });
  return toIcs(`${p.name} (Werft)`, [...tasks, ...events]);
}
