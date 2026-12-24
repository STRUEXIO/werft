import { and, eq, inArray, isNull, sql, or } from 'drizzle-orm';
import { apiOpenWorkspace } from '../policies/rules.js';
import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { PlanCandidate, PlanItem } from '@werft/domain';
import { planAddDays, isLinkGuestEmail } from '@werft/domain';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { config } from '../../app/config.js';
import { requireUser, type AppEnv } from '../../app/context.js';
import { notifyInbox } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { crossTaskCondition, restrictedProjects, accessFor, ctxSees, seesTool } from '../access/service.js';
import { planningFail } from './security.js';
import { hit } from '../../platform/ratelimit.js';
export { db, type Tx };
export type { AppEnv };
export const plannerUser = (c: Context<AppEnv>) => requireUser(c).id;
export const plannerAuth = createMiddleware<AppEnv>(async (c, next) => {
  const user = requireUser(c);
  if (c.get('token') || isLinkGuestEmail(user.email))
    planningFail('session_required', 'Bitte mit deinem persönlichen Konto anmelden.', 403);
  await next();
});
export const plannerUrl = config.publicUrl;
export const plannerSecret = config.secret;
export const plannerSecretConfigured = !config.secretMissing && config.secret.length >= 32;
export const plannerEnv = (name: string) => process.env['WERFT_PLAN_' + name];
export const plannerNotify = notifyInbox;
export const plannerRate = (userId: string) => hit('planning:' + userId, 30, 60000);
export async function plannerLockTask(tx: Tx, id: string) {
  await tx.select({ id: schema.task.id }).from(schema.task).where(eq(schema.task.id, id)).for('share');
}
export async function plannerMutation<T>(
  userId: string,
  opId: string,
  kind: string,
  request: unknown,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return (await runOperation({ scope: 'instance', actorId: userId, opId, kind: 'planning.' + kind, request }, 200, fn))
    .body;
}

/** Persönliche Lesesicht: keine Frist wird als Belegung interpretiert. Rechte bei jedem Abruf erneut prüfen. */
export async function plannerInternal(
  userId: string,
  from: string,
  to: string,
  taskIds: string[],
  q: Tx | typeof db = db,
): Promise<{ candidates: PlanCandidate[]; items: PlanItem[] }> {
  const {
    project,
    projectMember,
    workspaceMember,
    task,
    taskAssignee,
    myDay,
    projectEvent,
    eventAttendee,
    projectShift,
  } = schema;
  const projects = await q
    .select({ id: project.id, name: project.name, role: projectMember.role })
    .from(project)
    .innerJoin(projectMember, and(eq(projectMember.projectId, project.id), eq(projectMember.userId, userId)))
    .innerJoin(
      workspaceMember,
      and(
        eq(workspaceMember.workspaceId, project.workspaceId),
        eq(workspaceMember.userId, userId),
        eq(workspaceMember.suspended, false),
      ),
    )
    .where(
      and(
        isNull(project.archivedAt),
        isNull(project.trashedAt),
        sql`coalesce((${project.settings}->>'template')::boolean,false)=false`,
        // ADR 0375: API access leaves out workspaces that switched it off
        apiOpenWorkspace(project.workspaceId),
      ),
    );
  if (!projects.length) return { candidates: [], items: [] };
  const ids = projects.map((p) => p.id),
    names = new Map(projects.map((p) => [p.id, p.name]));
  const visible = crossTaskCondition(await restrictedProjects(q, userId), task.projectId, task.id, task.areaId);
  const rows = await q
    .select({
      id: task.id,
      title: task.title,
      projectId: task.projectId,
      due: task.dueDate,
      completed: task.completedAt,
      archived: task.archivedAt,
    })
    .from(task)
    .where(
      and(
        inArray(task.projectId, ids),
        visible,
        or(
          sql`exists(select 1 from ${taskAssignee} a where a.task_id=${task.id} and a.user_id=${userId})`,
          sql`exists(select 1 from ${myDay} d where d.task_id=${task.id} and d.user_id=${userId})`,
          taskIds.length ? inArray(task.id, taskIds) : undefined,
        ),
      ),
    );
  const candidates = rows.map((r) => ({
    id: r.id,
    title: r.title,
    contextId: r.projectId,
    context: names.get(r.projectId)!,
    due: r.due,
    estimate: null,
    href: `/p/${r.projectId}?aufgabe=${r.id}`,
    active: !r.completed && !r.archived,
  }));
  const events = await q
    .select({ event: projectEvent, response: eventAttendee.response, attendee: eventAttendee.userId })
    .from(projectEvent)
    .leftJoin(eventAttendee, and(eq(eventAttendee.eventId, projectEvent.id), eq(eventAttendee.userId, userId)))
    .where(
      and(
        inArray(projectEvent.projectId, ids),
        isNull(projectEvent.cancelledAt),
        or(sql`${userId}=any(${projectEvent.responsibleIds})`, eq(eventAttendee.userId, userId)),
        sql`${projectEvent.startDay}<${planAddDays(to, 1)} and coalesce(${projectEvent.endDay},${projectEvent.startDay})>=${planAddDays(from, -1)}`,
      ),
    );
  const items: PlanItem[] = [];
  const accesses = new Map(
    await Promise.all(projects.map(async (p) => [p.id, await accessFor(q, p.id, userId, p.role)] as const)),
  );
  for (const { event: e, response } of events) {
    if (
      // ADR 0235: Termine nur, wenn das Werkzeug für die Person freigegeben ist
      !seesTool(accesses.get(e.projectId), 'events') ||
      !ctxSees({ access: accesses.get(e.projectId) }, e.areaId) ||
      (response === 'no' && !e.responsibleIds.includes(userId))
    )
      continue;
    items.push({
      id: 'event:' + e.id,
      kind: 'event',
      title: e.title,
      start: e.allDay ? null : (e.startAt?.toISOString() ?? null),
      end: e.allDay ? null : (e.endAt?.toISOString() ?? null),
      startDay: e.allDay ? e.startDay : null,
      endDay: e.allDay ? planAddDays(e.endDay ?? e.startDay!, 1) : null,
      busy: true,
      hidden: false,
      context: names.get(e.projectId)!,
      color: '#426aa8',
      // ADR 0231: ohne Ort zeigt die Planung den Teilnahmelink als Ort (anklickbar in Kalendern)
      location: e.location ?? e.onlineUrl ?? undefined,
    });
  }
  const shifts = await q
    .select({ shift: projectShift, cancelled: projectEvent.cancelledAt, area: projectEvent.areaId })
    .from(projectShift)
    .leftJoin(projectEvent, eq(projectEvent.id, projectShift.eventId))
    .where(
      and(
        inArray(projectShift.projectId, ids),
        eq(projectShift.userId, userId),
        sql`${projectShift.state}<>'declined' and ${projectShift.startAt}<${to}::date+interval '1 day' and ${projectShift.endAt}>${from}::date-interval '1 day'`,
      ),
    );
  for (const { shift: s, cancelled, area } of shifts) {
    if (cancelled || !ctxSees({ access: accesses.get(s.projectId) }, area)) continue;
    items.push({
      id: 'shift:' + s.id,
      kind: 'shift',
      title: s.title,
      start: s.startAt.toISOString(),
      end: s.endAt.toISOString(),
      startDay: null,
      endDay: null,
      busy: true,
      hidden: false,
      context: names.get(s.projectId)!,
      color: '#3a8176',
      location: s.location ?? undefined,
    });
  }
  return { candidates, items };
}
