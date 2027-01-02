/*
 * F11 (ADR 0289): capacity planning.
 * - Effort per task (split among the assignees or in full for each), kept by those who may edit the task.
 * - Work pattern and absences per person (kind only, never a reason) – kept by the person.
 * - Capacity per workspace: the own row always; the whole team for workspace admins and people with the grant
 *   "plan capacity". Task titles only from projects the viewer is a member of (and may see the task).
 * - Switched on per workspace (settings.capacity) by its admins.
 */
import { and, asc, eq, gte, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { addDays, capacity as compute, weekdayIndex, dayRange, todayIn, utcToZoned, type CapacityPerson, type CapacityShift, type CapacityTask } from '@werft/domain';
import { estimateDemand } from '../time/costs.js';
import { insertTask, type ProjectCtx } from '../tasks/service.js';
import type { capacityTaskInput, capacityForecastInput, capacityActionInput, CapacityState, DemandPlansDto, AvailabilityDto, CapacityDto, CapacityItemDto, TaskEffortDto, TimeViewerDto } from '@werft/contracts';
import type { SessionUser } from '../../app/context.js';
import { badRequest, forbidden, notFound, versionConflict } from '../../app/errors.js';
import { config } from '../../app/config.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { restrictedProjects, seesTask, stageOf, type Access } from '../access/service.js';
import { calendarOf } from '../workspaces/calendar.js';
import { requireWorkspace } from '../workspaces/policy.js';

const { taskEffort, workPattern, absence, capacityViewer, task, taskAssignee, taskStatus, project, projectMember, projectShift, user, workspace, workspaceMember, team } = schema;
const MAX_DAYS = 92;
const EMPTY_AV: AvailabilityDto = { pattern: null, absences: [], fromCalendar: true, calendarAbsences: [], calendarConnected: false };
const OPEN_LIMIT = 50;

async function enabledIn(q: Tx | typeof db, workspaceId: string) {
  const [w] = await q.select({ settings: workspace.settings }).from(workspace).where(eq(workspace.id, workspaceId));
  return !!w?.settings?.capacity;
}

/* ---------- effort on a task ---------- */

export interface EffortCtx {
  actor: SessionUser;
  workspaceId: string;
  projectId: string;
  role: string;
  access: Access;
}
const mayEdit = (ctx: EffortCtx) => ctx.role !== 'guest' && stageOf(ctx.access) === 'edit';

export async function getEffort(ctx: EffortCtx, taskId: string): Promise<TaskEffortDto> {
  const [row] = await db.select({ minutes: taskEffort.minutes, full: taskEffort.full }).from(taskEffort).where(eq(taskEffort.taskId, taskId));
  return { enabled: await enabledIn(db, ctx.workspaceId), minutes: row?.minutes ?? null, full: row?.full ?? false, canEdit: mayEdit(ctx) };
}

export async function setEffort(ctx: EffortCtx, taskId: string, input: { opId: string; minutes: number | null; full: boolean }) {
  if (!mayEdit(ctx)) throw forbidden('Den Aufwand pflegt, wer die Aufgabe bearbeiten darf.');
  if (!(await enabledIn(db, ctx.workspaceId))) throw badRequest('Die Auslastungsplanung ist in dieser Arbeitsgruppe nicht eingeschaltet.');
  return runOperation<TaskEffortDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'task.effort', request: { taskId, minutes: input.minutes, full: input.full } }, 200, async (tx) => {
    const [t] = await tx.select({ areaId: task.areaId }).from(task).where(and(eq(task.id, taskId), eq(task.projectId, ctx.projectId), isNull(task.archivedAt)));
    if (!t) throw notFound();
    if (input.minutes === null) await tx.delete(taskEffort).where(eq(taskEffort.taskId, taskId));
    else
      await tx
        .insert(taskEffort)
        .values({ taskId, workspaceId: ctx.workspaceId, projectId: ctx.projectId, minutes: input.minutes, full: input.full, updatedBy: ctx.actor.id })
        .onConflictDoUpdate({ target: taskEffort.taskId, set: { minutes: input.minutes, full: input.full, updatedBy: ctx.actor.id, updatedAt: new Date() } });
    await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'task.effort', actorId: ctx.actor.id, opId: input.opId, entityId: taskId, area: t.areaId, payload: { id: taskId } });
    return { enabled: true, minutes: input.minutes, full: input.minutes === null ? false : input.full, canEdit: true };
  });
}

/* ---------- own availability ---------- */

/**
 * F10 (ADR 0290): out-of-office entries ("Abwesend" in Outlook) of the people's enabled calendars in the personal
 * planning, as absences per local day: all-day → full; timed ≥ 6 h on a day → full, ≥ 2 h → half. Only day and kind
 * leave the calendar snapshot – never titles. As far as the calendar has been synchronised.
 */
export async function calendarAbsences(userIds: string[], from: string, to: string, zone: string, conn: Tx | typeof db = db): Promise<Map<string, { day: string; kind: 'full' | 'half' }[]>> {
  const out = new Map<string, { day: string; kind: 'full' | 'half' }[]>();
  if (!userIds.length) return out;
  const rows = await conn
    .select({ userId: schema.planConnection.userId, occ: schema.planSource.occurrences })
    .from(schema.planSource)
    .innerJoin(schema.planConnection, eq(schema.planConnection.id, schema.planSource.connectionId))
    .where(and(inArray(schema.planConnection.userId, userIds), eq(schema.planSource.enabled, true), eq(schema.planConnection.paused, false)));
  const perUser = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const days = perUser.get(r.userId) ?? new Map<string, number>();
    for (const o of r.occ ?? []) {
      if (!o.away || o.cancelled || o.declined) continue;
      if (o.startDay && o.endDay) {
        for (const d of dayRange(o.startDay < from ? from : o.startDay, o.endDay)) if (d < o.endDay && d <= to) days.set(d, 24 * 60);
      } else if (o.start && o.end) {
        const per = shiftPerDay(new Date(o.start), new Date(o.end), zone);
        for (const [d, m] of Object.entries(per)) if (d >= from && d <= to) days.set(d, Math.max(days.get(d) ?? 0, m));
      }
    }
    perUser.set(r.userId, days);
  }
  for (const [u, days] of perUser)
    out.set(u, [...days.entries()].filter(([, m]) => m >= 120).sort(([a], [b]) => a.localeCompare(b)).map(([day, m]) => ({ day, kind: m >= 360 ? 'full' : 'half' })));
  return out;
}

export async function myAvailability(actor: SessionUser): Promise<AvailabilityDto> {
  const [p] = await db.select({ minutes: workPattern.minutes, fromCalendar: workPattern.fromCalendar }).from(workPattern).where(eq(workPattern.userId, actor.id));
  const abs = await db.select().from(absence).where(and(eq(absence.userId, actor.id), gte(absence.toDay, sql`current_date - 31`))).orderBy(asc(absence.fromDay));
  const zone = config.timeZone;
  const today = todayIn(zone);
  const [src] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.planSource)
    .innerJoin(schema.planConnection, eq(schema.planConnection.id, schema.planSource.connectionId))
    .where(and(eq(schema.planConnection.userId, actor.id), eq(schema.planSource.enabled, true)));
  const fromCalendar = p?.fromCalendar ?? true;
  const cal = fromCalendar ? ((await calendarAbsences([actor.id], today, addDays(today, 55), zone)).get(actor.id) ?? []) : [];
  return { pattern: p?.minutes ?? null, absences: abs.map((a) => ({ id: a.id, from: a.fromDay, to: a.toDay, kind: a.kind })), fromCalendar, calendarAbsences: cal, calendarConnected: (src?.n ?? 0) > 0 };
}

export async function setWorkPattern(actor: SessionUser, input: { opId: string; minutes: number[] | null; fromCalendar?: boolean }) {
  return runOperation<AvailabilityDto>({ scope: `user:${actor.id}`, actorId: actor.id, opId: input.opId, kind: 'me.work-pattern', request: { minutes: input.minutes, fromCalendar: input.fromCalendar } }, 200, async (tx) => {
    const fc = input.fromCalendar !== undefined ? { fromCalendar: input.fromCalendar } : {};
    if (input.minutes === null) await tx.delete(workPattern).where(eq(workPattern.userId, actor.id));
    else await tx.insert(workPattern).values({ userId: actor.id, minutes: input.minutes, ...fc }).onConflictDoUpdate({ target: workPattern.userId, set: { minutes: input.minutes, ...fc, updatedAt: new Date() } });
    return EMPTY_AV;
  }).then(async (r) => ({ ...r, body: await myAvailability(actor) }));
}

export async function addAbsence(actor: SessionUser, input: { opId: string; id: string; from: string; to: string; kind: 'full' | 'half' }) {
  if (input.from > input.to) throw badRequest('Zeitraum ungültig.');
  if (dayRange(input.from, input.to).length > 366) throw badRequest('Zeitraum zu lang.');
  return runOperation<AvailabilityDto>({ scope: `user:${actor.id}`, actorId: actor.id, opId: input.opId, kind: 'me.absence.add', request: input }, 201, async (tx) => {
    const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(absence).where(eq(absence.userId, actor.id));
    if ((n?.n ?? 0) >= 500) throw badRequest('Zu viele Abwesenheiten eingetragen.');
    await tx.insert(absence).values({ id: input.id, userId: actor.id, fromDay: input.from, toDay: input.to, kind: input.kind }).onConflictDoNothing();
    return EMPTY_AV;
  }).then(async (r) => ({ ...r, body: await myAvailability(actor) }));
}

export async function removeAbsence(actor: SessionUser, id: string, opId: string) {
  return runOperation<AvailabilityDto>({ scope: `user:${actor.id}`, actorId: actor.id, opId, kind: 'me.absence.remove', request: { id } }, 200, async (tx) => {
    await tx.delete(absence).where(and(eq(absence.id, id), eq(absence.userId, actor.id)));
    return EMPTY_AV;
  }).then(async (r) => ({ ...r, body: await myAvailability(actor) }));
}

/* ---------- workspace switch ---------- */

export async function setEnabled(actor: SessionUser, workspaceId: string, input: { opId: string; on: boolean }) {
  await requireWorkspace(actor, workspaceId, 'admin');
  return runOperation<{ enabled: boolean }>({ scope: workspaceId, actorId: actor.id, opId: input.opId, kind: 'workspace.capacity', request: { on: input.on } }, 200, async (tx) => {
    const [w] = await tx
      .update(workspace)
      .set({ settings: sql`${workspace.settings} || ${JSON.stringify({ capacity: input.on })}::jsonb`, version: sql`${workspace.version} + 1` })
      .where(eq(workspace.id, workspaceId))
      .returning({ name: workspace.name, version: workspace.version });
    await emitEvent(tx, { scope: { type: 'workspace', id: workspaceId }, workspaceId, type: 'workspace.updated', actorId: actor.id, opId: input.opId, entityId: workspaceId, payload: { name: w!.name, version: w!.version } });
    return { enabled: input.on };
  });
}

/* ---------- grant "plan capacity" ---------- */

async function isViewer(q: Tx | typeof db, workspaceId: string, userId: string) {
  const [r] = await q.select({ u: capacityViewer.userId }).from(capacityViewer).where(and(eq(capacityViewer.workspaceId, workspaceId), eq(capacityViewer.userId, userId)));
  return !!r;
}

export async function viewers(actor: SessionUser, workspaceId: string): Promise<TimeViewerDto[]> {
  await requireWorkspace(actor, workspaceId, 'admin');
  const rows = await db
    .select({ userId: capacityViewer.userId, name: user.name, email: user.email, grantedAt: capacityViewer.grantedAt, grantedBy: capacityViewer.grantedBy })
    .from(capacityViewer)
    .innerJoin(user, eq(user.id, capacityViewer.userId))
    .where(eq(capacityViewer.workspaceId, workspaceId))
    .orderBy(asc(user.name));
  const ids = rows.map((r) => r.grantedBy).filter((x): x is string => !!x);
  const by = new Map(ids.length ? (await db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, ids))).map((u) => [u.id, u.name]) : []);
  return rows.map((r) => ({ userId: r.userId, name: r.name, email: r.email, grantedAt: r.grantedAt.toISOString(), grantedBy: r.grantedBy ? (by.get(r.grantedBy) ?? null) : null }));
}

export async function setViewer(actor: SessionUser, workspaceId: string, userId: string, on: boolean, opId: string) {
  await requireWorkspace(actor, workspaceId, 'admin');
  return runOperation<{ items: TimeViewerDto[] }>({ scope: workspaceId, actorId: actor.id, opId, kind: on ? 'workspace.capacity-viewer.grant' : 'workspace.capacity-viewer.revoke', request: { userId } }, 200, async (tx) => {
    if (on) {
      const [m] = await tx.select({ role: workspaceMember.role, suspended: workspaceMember.suspended }).from(workspaceMember).where(and(eq(workspaceMember.workspaceId, workspaceId), eq(workspaceMember.userId, userId)));
      if (!m || m.suspended || m.role === 'guest') throw badRequest('Nur aktive Mitglieder der Arbeitsgruppe können die Auslastung planen.');
      await tx.insert(capacityViewer).values({ workspaceId, userId, grantedBy: actor.id }).onConflictDoNothing();
    } else await tx.delete(capacityViewer).where(and(eq(capacityViewer.workspaceId, workspaceId), eq(capacityViewer.userId, userId)));
    return { items: [] };
  }).then(async (r) => ({ ...r, body: { items: await viewers(actor, workspaceId) } }));
}

/* ---------- capacity ---------- */

/** Minutes of a shift per local day of the workspace (15-minute steps, at most 14 days) */
export function shiftPerDay(startAt: Date, endAt: Date, zone: string): Record<string, number> {
  const out: Record<string, number> = {};
  const step = 15 * 60_000;
  const end = Math.min(endAt.getTime(), startAt.getTime() + 14 * 86_400_000);
  for (let t = startAt.getTime(); t < end; t += step) {
    const day = utcToZoned(new Date(t), zone).day;
    out[day] = (out[day] ?? 0) + Math.min(step, end - t) / 60_000;
  }
  return out;
}

function canLead(id: string) {
  return or(eq(team.leadId, id), sql`(${team.deputy}->>'userId') = ${id}
    and (${team.deputy}->>'from')::timestamptz <= statement_timestamp()
    and (${team.deputy}->>'until')::timestamptz > statement_timestamp()`);
}

async function loadCapacity(actor: SessionUser, workspaceId: string, q: { from?: string; to?: string; team?: string; led?: string }, teamOnly: boolean, conn: Tx | typeof db = db, projected?: Map<string, { start: string | null; due: string }>) {
  const { role } = await requireWorkspace(actor, workspaceId, 'member', conn);
  const re = /^\d{4}-\d{2}-\d{2}$/;
  const from = q.from ?? '';
  const to = q.to ?? '';
  if (!re.test(from) || !re.test(to) || from > to) throw badRequest('Zeitraum ungültig.');
  if (dayRange(from, to).length > MAX_DAYS) throw badRequest('Zeitraum zu lang.');
  const enabled = await enabledIn(conn, workspaceId);
  const teamScope = role === 'admin' || (await isViewer(conn, workspaceId, actor.id));
  const led = enabled && !teamOnly ? await conn.select({ deputy: team.deputy, id: team.id, name: team.name, memberIds: team.memberIds }).from(team)
    .where(and(eq(team.workspaceId, workspaceId), eq(team.archived, false), canLead(actor.id))).orderBy(asc(team.name)) : [];
  const selected = q.led ? led.find(t => t.id === q.led && t.memberIds.includes(actor.id)) : undefined;
  if (q.led && (!selected || q.team)) throw notFound();
  const teams = teamScope && !teamOnly && !selected
    ? (await conn.select({ id: team.id, name: team.name, memberIds: team.memberIds }).from(team).where(and(eq(team.workspaceId, workspaceId), eq(team.archived, false))).orderBy(asc(team.name)))
    : [];
  const empty: CapacityDto = { enabled, scope: selected ? 'led' : teamScope ? 'team' : 'self', from, to, people: [], open: { noDue: [], noAssignee: [] }, teams,
    ...(led.length ? { ledTeams: led.map(({ id, name, deputy }) => ({
      id, name, ...(deputy?.userId === actor.id ? { until: deputy.until } : {}),
    })) } : {}) };
  if (!enabled || (teamOnly && !teamScope)) return { empty };

  if (role === 'admin' && !selected && !teamOnly && !q.team) {
    const late = await conn.select({ teamId: team.id, name: team.name, count: sql<number>`count(*)::int` }).from(draft)
      .innerJoin(team, eq(team.id, draft.teamId))
      .innerJoin(project, eq(project.id, draft.projectId))
      .innerJoin(projectMember, and(eq(projectMember.projectId, draft.projectId), eq(projectMember.userId, draft.userId)))
      .innerJoin(workspaceMember, and(eq(workspaceMember.workspaceId, project.workspaceId), eq(workspaceMember.userId, draft.userId)))
      .leftJoin(capacityViewer, and(eq(capacityViewer.workspaceId, project.workspaceId), eq(capacityViewer.userId, draft.userId)))
      .where(and(activeRequest(workspaceId), eq(draft.state, 'pending'),
        sql`${draft.changedAt} <= statement_timestamp() - interval '48 hours'`))
      .groupBy(team.id).orderBy(asc(team.name));
    if (late.length) empty.escalations = late;
  }

  // people
  let members = await conn
    .select({ id: user.id, name: user.name })
    .from(workspaceMember)
    .innerJoin(user, eq(user.id, workspaceMember.userId))
    .where(and(eq(workspaceMember.workspaceId, workspaceId), eq(workspaceMember.suspended, false), sql`${workspaceMember.role} <> 'guest'`))
    .orderBy(asc(user.name));
  if (selected) {
    const allowed = new Set(selected.memberIds);
    members = members.filter(m => allowed.has(m.id));
  } else if (!teamScope) members = members.filter((m) => m.id === actor.id);
  else if (q.team) {
    const t = teams.find((x) => x.id === q.team);
    if (!t) throw notFound();
    const set = new Set(t.memberIds);
    members = members.filter((m) => set.has(m.id));
  }
  const ids = members.map((m) => m.id);
  if (!ids.length) return { empty };
  const patternRows = await conn.select().from(workPattern).where(inArray(workPattern.userId, ids));
  const patterns = new Map(patternRows.map((p) => [p.userId, p.minutes]));
  const absences = await conn.select().from(absence).where(and(inArray(absence.userId, ids), lte(absence.fromDay, to), gte(absence.toDay, from)));
  const calZone = (await calendarOf(workspaceId)).zone;
  const fromCal = await calendarAbsences(patternRows.filter((p) => p.fromCalendar).map((p) => p.userId), from, to, calZone, conn);
  const people: CapacityPerson[] = members.map((m) => ({
    id: m.id,
    pattern: patterns.get(m.id) ?? null,
    absences: [...absences.filter((a) => a.userId === m.id).map((a) => ({ from: a.fromDay, to: a.toDay, kind: a.kind })), ...(fromCal.get(m.id) ?? []).map((a) => ({ from: a.day, to: a.day, kind: a.kind }))],
  }));

  // tasks with effort in live projects: overlapping the range, or without due date
  const rows = await conn
    .select({ assignees: sql<string[]>`(select coalesce(json_agg(${taskAssignee.userId}), '[]'::json)
      from ${taskAssignee} where ${taskAssignee.taskId} = ${task.id})`, id: task.id, projectId: task.projectId, areaId: task.areaId, title: task.title, start: task.startDate, due: task.dueDate, minutes: taskEffort.minutes, full: taskEffort.full, projectName: project.name })
    .from(taskEffort)
    .innerJoin(task, eq(task.id, taskEffort.taskId))
    .innerJoin(project, eq(project.id, task.projectId))
    .where(
      and(
        eq(taskEffort.workspaceId, workspaceId),
        isNull(task.archivedAt),
        isNull(task.completedAt),
        isNull(project.archivedAt),
        isNull(project.trashedAt),
        or(projected && inArray(task.id, [...projected.keys()]), isNull(task.dueDate), and(gte(task.dueDate, from), lte(sql`coalesce(least(${task.startDate}, ${task.dueDate}), ${task.dueDate})`, to))),
      ),
    );
  // Substitute dates before distributing effort so the existing load is never counted twice.
  if (projected) for (const row of rows) {
    const dates = projected.get(row.id);
    if (dates) Object.assign(row, dates);
  }
  const byTask = new Map(rows.map(r => [r.id, r.assignees]));
  const idSet = new Set(ids);
  // without the team view only own tasks count (also for the open points)
  const relevant = teamScope || selected ? rows : rows.filter((r) => (byTask.get(r.id) ?? []).includes(actor.id));
  const tasks: CapacityTask[] = relevant.map((r) => ({ id: r.id, projectId: r.projectId, minutes: r.minutes, full: r.full, start: r.start, due: r.due, assignees: byTask.get(r.id) ?? [], done: false }));

  // shifts assigned to the people
  const cal = await calendarOf(workspaceId);
  const startUtc = new Date(Date.parse(`${from}T00:00:00Z`) - 86_400_000);
  const endUtc = new Date(Date.parse(`${to}T00:00:00Z`) + 2 * 86_400_000);
  const shiftRows = await conn
    .select({ id: projectShift.id, projectId: projectShift.projectId, userId: projectShift.userId, title: projectShift.title, startAt: projectShift.startAt, endAt: projectShift.endAt, projectName: project.name })
    .from(projectShift)
    .innerJoin(project, eq(project.id, projectShift.projectId))
    .where(and(eq(projectShift.workspaceId, workspaceId), inArray(projectShift.userId, ids), inArray(projectShift.state, ['assigned', 'confirmed']), lte(projectShift.startAt, endUtc), gte(projectShift.endAt, startUtc), isNull(project.archivedAt), isNull(project.trashedAt)));
  const shifts: CapacityShift[] = shiftRows.map((s) => ({ id: s.id, projectId: s.projectId, userId: s.userId!, perDay: shiftPerDay(s.startAt, s.endAt, cal.zone) }));

  const result = compute({ from, to, people, tasks, shifts, holiday: cal.isHoliday });

  const bookings = await conn.select({ person: draft.bookedUser, slots: draft.bookedDays }).from(draft)
    .innerJoin(project, eq(project.id, draft.projectId))
    .where(and(eq(project.workspaceId, workspaceId), isNull(project.archivedAt), isNull(project.trashedAt),
      eq(draft.state, 'reserved'), inArray(draft.bookedUser, ids),
      sql`coalesce(${draft.alternative}, ${draft.week}) between ${addDays(from, -6)} and ${to}`));
  const balances = new Map(result.rows.map(row => [row.personId, row]));
  const reserved = new Map<string, number>();
  for (const { person, slots } of bookings) {
    const row = person && balances.get(person);
    if (!row || !slots) continue;
    for (const day of row.days) {
      const amount = slots[day.day] ?? 0;
      day.planned += amount;
      row.planned += amount;
      if (row.remaining !== null) row.remaining -= amount;
      reserved.set(row.personId, (reserved.get(row.personId) ?? 0) + amount);
    }
  }

  // titles: only where the viewer is a member of the project and may see the task
  const memberOf = new Set((await conn.select({ p: projectMember.projectId }).from(projectMember).where(and(eq(projectMember.workspaceId, workspaceId), eq(projectMember.userId, actor.id)))).map((r) => r.p));
  const restricted = await restrictedProjects(conn, actor.id);
  const info = new Map<string, { title: string; projectName: string; projectId: string; areaId: string | null }>();
  for (const r of rows) info.set(r.id, { title: r.title, projectName: r.projectName, projectId: r.projectId, areaId: r.areaId });
  for (const s of shiftRows) info.set(s.id, { title: s.title, projectName: s.projectName, projectId: s.projectId, areaId: null });
  const titleOf = (id: string, kind: 'task' | 'shift') => {
    const i = info.get(id);
    if (!i || !memberOf.has(i.projectId)) return null;
    if (kind === 'task' && !seesTask(restricted.get(i.projectId), { id, areaId: i.areaId })) return null;
    return i.title;
  };
  const names = new Map(members.map((m) => [m.id, m.name]));
  return { empty, result, reserved, idSet, names, titleOf, rows, info, teamScope, byTask };
}

/** Group overloads by visible task without disclosing other bookings or absence reasons. */
export async function schedulePressure(ctx: ProjectCtx, moves: { taskId: string; start: string | null; due: string }[]) {
  if (ctx.access?.guest || !moves.length || !await enabledIn(db, ctx.workspaceId)) return undefined;
  const from = moves.reduce((min, m) => (m.start ?? m.due) < min ? m.start ?? m.due : min, '9999-12-31');
  const to = moves.reduce((max, m) => m.due > max ? m.due : max, '');
  if (dayRange(from, to).length > MAX_DAYS) return { limited: true, items: [] };
  const projected = new Map(moves.map(m => [m.taskId, { start: m.start, due: m.due }]));
  const { result, titleOf, names } = await loadCapacity(ctx.actor, ctx.workspaceId, { from, to }, true, db, projected);
  if (!result) return undefined;
  const groups = new Map<string, { day: string; name: string }[]>();
  for (const row of result.rows) for (const d of row.days) {
    if (d.available === null || d.planned <= d.available) continue;
    for (const item of d.items) {
      if (item.kind !== 'task' || item.projectId !== ctx.projectId || !projected.has(item.id) || titleOf(item.id, 'task') === null) continue;
      const entries = groups.get(item.id) ?? [];
      entries.push({ day: d.day, name: names.get(row.personId)! });
      groups.set(item.id, entries);
    }
  }
  const items = [...groups].map(([taskId, entries]) => {
    entries.sort((a, b) => a.day.localeCompare(b.day) || a.name.localeCompare(b.name));
    return { taskId, ...entries[0]!, count: entries.length, ...(entries.length > 1 ? { entries } : {}) };
  });
  return { limited: false, items };
}

/** Report only conflicts to which a visible item in this project contributes. */
export async function reportOverloads(actor: SessionUser, workspaceId: string, projectId: string) {
  if (!(await enabledIn(db, workspaceId))) return null;
  const today = todayIn((await calendarOf(workspaceId)).zone);
  const from = addDays(today, -weekdayIndex(today));
  const { result, names, titleOf } = await loadCapacity(actor, workspaceId, { from, to: addDays(from, 27) }, true);
  if (!result) return null;
  const conflicts = [];
  for (const row of result.rows) {
    const name = names.get(row.personId);
    if (!name) continue;
    for (const d of row.days) {
      if (d.available === null || d.planned <= d.available) continue;
      const visible = d.items.filter(i => i.projectId === projectId && i.minutes > 0 && titleOf(i.id, i.kind) !== null);
      if (!visible.length) continue;
      const minutes = d.planned - d.available;
      // Only offer headroom for work visible in this project. Shifts remain fixed.
      const effort = visible.reduce((sum, i) => sum + (i.kind === 'task' ? i.minutes : 0), 0);
      const alternative = effort >= minutes ? row.days.find(next =>
        next.day > d.day && next.available !== null && next.available - next.planned >= minutes,
      ) : undefined;
      conflicts.push({ name, day: d.day, minutes, ...(alternative ? { alternativeDay: alternative.day } : {}) });
    }
  }
  return { from, conflicts: conflicts.sort((a, b) => a.day.localeCompare(b.day)) };
}

export async function overview(actor: SessionUser, workspaceId: string, q: { from?: string; to?: string; team?: string; led?: string }): Promise<CapacityDto> {
  const { empty, result, reserved, idSet, names, titleOf, rows, info, teamScope, byTask } = await loadCapacity(actor, workspaceId, q, false);
  if (!result) return empty;
  const minutesOf = new Map(rows.map((r) => [r.id, r.minutes]));
  const openItem = (id: string) => ({ id, title: titleOf(id, 'task'), projectName: info.get(id)?.projectName ?? '', minutes: minutesOf.get(id) ?? 0 });
  return {
    ...empty,
    people: result.rows
      .filter((r) => idSet.has(r.personId))
      .map((r) => {
        const items = new Map<string, CapacityItemDto>();
        if (empty.scope !== 'led') for (const d of r.days)
          for (const i of d.items) {
            const prev = items.get(i.id);
            if (prev) prev.minutes += i.minutes;
            else items.set(i.id, { kind: i.kind, id: i.id, projectId: i.projectId, projectName: info.get(i.id)?.projectName ?? '', title: titleOf(i.id, i.kind), minutes: i.minutes });
          }
        return {
          userId: r.personId,
          name: names.get(r.personId) ?? '',
          days: r.days.map((d) => ({ day: d.day, available: d.available, planned: d.planned })),
          available: r.available,
          reserved: reserved.get(r.personId),
          planned: r.planned,
          remaining: r.remaining,
          items: [...items.values()].sort((a, b) => b.minutes - a.minutes),
        };
      }),
    open: empty.scope === 'led' ? empty.open : {
      noDue: result.open.noDue
        .filter((id) => teamScope || (byTask.get(id) ?? []).includes(actor.id))
        .slice(0, OPEN_LIMIT)
        .map(openItem),
      noAssignee: teamScope ? result.open.noAssignee.slice(0, OPEN_LIMIT).map(openItem) : [],
    },
  };
}

const draft = schema.capacityDraft;
async function planningProjects(q: Tx | typeof db, actor: SessionUser, workspaceId: string) {
  const { role } = await requireWorkspace(actor, workspaceId, 'member', q);
  if (!await enabledIn(q, workspaceId) || (role !== 'admin' && !await isViewer(q, workspaceId, actor.id))) throw forbidden();
  return q.select({ id: project.id, name: project.name }).from(project)
    .innerJoin(projectMember, eq(projectMember.projectId, project.id))
    .where(and(eq(project.workspaceId, workspaceId), isNull(project.archivedAt), isNull(project.trashedAt),
      eq(projectMember.userId, actor.id), eq(projectMember.role, 'lead')))
    .orderBy(asc(project.name));
}

export async function demandForecast(actor: SessionUser, workspaceId: string, input: typeof capacityForecastInput._output) {
  const projects = await planningProjects(db, actor, workspaceId);
  if (!projects.some(p => p.id === input.projectId)) throw notFound();
  if (weekdayIndex(input.week) !== 0 || addDays(input.week, input.weeks * 7 - 1).length !== 10) throw badRequest('Zeitraum ungültig.');
  if (input.personId) {
    const [active] = await db.select({ id: workspaceMember.userId }).from(workspaceMember)
      .where(and(eq(workspaceMember.workspaceId, workspaceId), eq(workspaceMember.userId, input.personId),
        eq(workspaceMember.suspended, false), sql`${workspaceMember.role} <> 'guest'`));
    if (!active) throw notFound();
  }
  return estimateDemand(input);
}

export async function demandPlans(actor: SessionUser, workspaceId: string): Promise<DemandPlansDto> {
  const projects = await planningProjects(db, actor, workspaceId);
  const targets = projects.length ? await receivingTeams(db, workspaceId, actor.id) : [];
  const rows = projects.length ? await db.select({
    ...sharedFields, projectId: draft.projectId, teamId: draft.teamId, teamName: team.name,
  }).from(draft).leftJoin(team, eq(team.id, draft.teamId))
    .where(and(eq(draft.userId, actor.id), inArray(draft.projectId, projects.map(p => p.id))))
    .orderBy(asc(draft.week), asc(draft.role), asc(draft.id)) : [];
  const transfers = projects.length ? await transferable(db, actor, workspaceId, projects.map(p => p.id)) : [];
  const byId = new Map(transfers.map(r => [r.id, r]));
  const drafts = rows.map(row => {
    const current = byId.get(row.id);
    return current?.days && current.revision === row.revision
      ? { ...row, transfer: { name: current.name, days: current.days } } : row;
  });
  return { projects, drafts, targets };
}

export async function changeDemand(actor: SessionUser, workspaceId: string, input:
  { opId: string; id: string } | { opId: string; projectId: string; week: string; minutes: number; role: string }) {
  const { opId, ...request } = input;
  const allowed = await planningProjects(db, actor, workspaceId);
  if (!allowed.length || ('projectId' in request && !allowed.some(p => p.id === request.projectId))) throw notFound();
  return runOperation<{ id: string }>({ scope: workspaceId, actorId: actor.id, opId, kind: 'capacity.draft', request }, 200, async tx => {
    const projects = await planningProjects(tx, actor, workspaceId);
    if (!projects.length) throw notFound();
    if ('id' in request) {
      const [removed] = await tx.delete(draft).where(and(eq(draft.id, request.id), eq(draft.userId, actor.id),
        inArray(draft.state, ['private', 'declined', 'withdrawn', 'allocated']),
        inArray(draft.projectId, projects.map(p => p.id)))).returning({ id: draft.id });
      if (!removed) throw notFound();
      return removed;
    }
    if (!projects.some(p => p.id === request.projectId)) throw notFound();
    if (weekdayIndex(request.week) !== 0) throw badRequest('Zeitraum ungültig.');
    const [saved] = await tx.insert(draft).values({ ...request, userId: actor.id }).returning({ id: draft.id });
    return saved!;
  });
}

// This projection is also the entire team-facing payload. Never include a project or a requester.
const sharedFields = {
  id: draft.id, role: draft.role, week: draft.week, minutes: draft.minutes,
  converted: draft.converted, state: draft.state, revision: draft.revision, alternative: draft.alternative,
};

async function receivingTeams(q: Tx | typeof db, workspaceId: string, requester: string) {
  return q.select({ id: team.id, name: team.name }).from(team)
    .innerJoin(workspaceMember, and(eq(workspaceMember.workspaceId, team.workspaceId), eq(workspaceMember.userId, team.leadId)))
    .where(and(eq(team.workspaceId, workspaceId), eq(team.archived, false), eq(workspaceMember.suspended, false),
      sql`${workspaceMember.role} <> 'guest' and ${team.leadId} <> ${requester}`)).orderBy(asc(team.name));
}

function activeRequest(workspaceId: string) {
  return and(eq(team.workspaceId, workspaceId), eq(team.archived, false),
      eq(project.workspaceId, workspaceId), isNull(project.archivedAt), isNull(project.trashedAt),
      eq(projectMember.role, 'lead'), eq(workspaceMember.suspended, false), sql`${workspaceMember.role} <> 'guest'`,
      sql`(${workspaceMember.role} = 'admin' or ${capacityViewer.userId} is not null)`);
}

function inbox(q: Tx | typeof db, actor: SessionUser, workspaceId: string, filter: ReturnType<typeof eq>, replay = false) {
  return q.select({ ...sharedFields, bookedUser: draft.bookedUser }).from(draft)
    .innerJoin(team, eq(team.id, draft.teamId))
    .innerJoin(project, eq(project.id, draft.projectId))
    .innerJoin(projectMember, and(eq(projectMember.projectId, draft.projectId), eq(projectMember.userId, draft.userId)))
    .innerJoin(workspaceMember, and(eq(workspaceMember.workspaceId, project.workspaceId), eq(workspaceMember.userId, draft.userId)))
    .leftJoin(capacityViewer, and(eq(capacityViewer.workspaceId, project.workspaceId), eq(capacityViewer.userId, draft.userId)))
    .where(and(filter, canLead(actor.id), activeRequest(workspaceId),
      sql`${draft.userId} <> ${actor.id}`, inArray(draft.state, replay ? ['pending', 'alternative', 'reserved', 'approved', 'declined'] : ['pending', 'alternative', 'reserved', 'approved'])))
    .orderBy(asc(draft.week), asc(draft.id));
}

export async function teamRequests(actor: SessionUser, workspaceId: string, teamId: string) {
  await requireWorkspace(actor, workspaceId, 'member');
  if (!await enabledIn(db, workspaceId)) throw notFound();
  const [appointed] = await db.select({ id: team.id }).from(team).where(and(eq(team.id, teamId),
    eq(team.workspaceId, workspaceId), canLead(actor.id), eq(team.archived, false)));
  if (!appointed) throw notFound();
  return { items: (await inbox(db, actor, workspaceId, eq(draft.teamId, teamId))).map(({ bookedUser, ...item }) => bookedUser ? { ...item, bookedUser } : item) };
}

export async function actOnDemand(actor: SessionUser, workspaceId: string, input: typeof capacityActionInput._output) {
  const { opId, ...request } = input;
  const { action, id, revision } = request;
  const responding = action === 'reserve' || action === 'release' || action === 'approve' || action === 'decline' || action === 'suggest';
  async function check(q: Tx | typeof db) {
    await requireWorkspace(actor, workspaceId, 'member', q);
    if (!await enabledIn(q, workspaceId)) throw notFound();
    if (responding) {
      const [row] = await inbox(q, actor, workspaceId, eq(draft.id, id), true);
      if (!row) throw notFound();
      return row;
    }
    const projects = await planningProjects(q, actor, workspaceId);
    const [row] = await q.select(sharedFields).from(draft).where(and(eq(draft.id, id), eq(draft.userId, actor.id),
      inArray(draft.projectId, projects.map(p => p.id))));
    if (!row) throw notFound();
    return row;
  }
  await check(db);
  return runOperation<{ id: string }>({ scope: workspaceId, actorId: actor.id, opId, kind: 'capacity.request', request }, 200, async tx => {
    if (action === 'reserve') await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'capacity:' + workspaceId}))`);
    const row = await check(tx);
    const states: Record<typeof action, CapacityState> = {
      reserve: 'reserved', release: 'approved', send: 'pending', suggest: 'alternative', approve: 'approved', decline: 'declined', accept: 'approved', withdraw: 'withdrawn',
    };
    const valid = action === 'reserve' ? row.state === 'approved' : action === 'release' ? row.state === 'reserved' :
      action === 'send' ? row.state === 'private' : action === 'withdraw' ?
      ['pending', 'alternative', 'reserved', 'approved'].includes(row.state) : action === 'accept' ? row.state === 'alternative' : row.state === 'pending';
    if (!valid || row.revision !== revision) throw versionConflict({ revision: row.revision });
    if (request.action === 'send' && !(await receivingTeams(tx, workspaceId, actor.id)).some(t => t.id === request.teamId)) throw notFound();
    if (action === 'accept') {
      const [target] = await tx.select({ teamId: draft.teamId }).from(draft).where(eq(draft.id, id));
      if (!(await receivingTeams(tx, workspaceId, actor.id)).some(t => t.id === target?.teamId)) throw notFound();
    }
    if (request.action === 'suggest' && (weekdayIndex(request.week) !== 0 || request.week === row.week)) throw badRequest('Zeitraum ungültig.');
    const bookedDays: Record<string, number> = {};
    if (request.action === 'reserve') {
      const [target] = await tx.select({ teamId: draft.teamId }).from(draft).where(eq(draft.id, id));
      if (!target?.teamId) throw notFound();
      const from = row.alternative ?? row.week;
      const { result } = await loadCapacity(actor, workspaceId, { from, to: addDays(from, 6), led: target.teamId }, false, tx);
      const person = result?.rows.find(r => r.personId === request.personId);
      if (!person) throw notFound();
      let left = row.minutes - row.converted;
      for (const day of person.days) {
        const amount = Math.min(left, Math.max(0, (day.available ?? 0) - day.planned));
        if (amount) bookedDays[day.day] = amount;
        left -= amount;
      }
      if (left) throw versionConflict({ revision });
    }
    const [updated] = await tx.update(draft).set({
      allowTasks: request.action === 'reserve' && !!request.allowTasks,
      bookedUser: request.action === 'reserve' ? request.personId : null,
      bookedDays: request.action === 'reserve' ? bookedDays : null,
      revision: revision + 1, state: states[action], changedAt: new Date(),
      ...(request.action === 'send' ? { teamId: request.teamId } : {}),
      ...(request.action === 'suggest' ? { alternative: request.week } : {}),
      ...(responding ? { decidedBy: actor.id } : {}),
    }).where(and(eq(draft.id, id), eq(draft.revision, revision))).returning({ id: draft.id });
    if (!updated) throw versionConflict({});
    return updated;
  });
}

function transferable(q: Tx | typeof db, actor: SessionUser, workspaceId: string, projects: string[]) {
  return q.select({ id: draft.id, name: user.name, person: user.id, revision: draft.revision,
    days: draft.bookedDays, minutes: draft.minutes, converted: draft.converted }).from(draft)
    .innerJoin(team, eq(team.id, draft.teamId))
    .innerJoin(user, eq(user.id, draft.bookedUser))
    .innerJoin(projectMember, and(eq(projectMember.projectId, draft.projectId), eq(projectMember.userId, user.id)))
    .innerJoin(workspaceMember, and(eq(workspaceMember.workspaceId, workspaceId), eq(workspaceMember.userId, user.id)))
    .where(and(inArray(draft.projectId, projects), eq(draft.userId, actor.id), eq(draft.allowTasks, true),
      eq(draft.state, 'reserved'), eq(team.workspaceId, workspaceId), eq(team.archived, false),
      sql`${team.memberIds} ? ${user.id}`, eq(workspaceMember.suspended, false),
      sql`${workspaceMember.role} <> 'guest' and ${projectMember.role} <> 'guest'`));
}

export async function convertDemand(ctx: ProjectCtx, input: typeof capacityTaskInput._output) {
  const { actor, workspaceId, projectId } = ctx;
  const { opId, ...request } = input;
  const { id, revision, day, minutes, title } = request;
  async function check(q: Tx | typeof db) {
    if (!(await planningProjects(q, actor, workspaceId)).some(p => p.id === projectId)) throw notFound();
  }
  await check(db);
  return runOperation<{ taskId: string }>({ scope: workspaceId, actorId: actor.id, opId,
    kind: 'capacity.task', request: { projectId, ...request } }, 201, async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'capacity:' + workspaceId}))`);
    await check(tx);
    const row = (await transferable(tx, actor, workspaceId, [projectId])).find(r => r.id === id);
    if (!row?.days) throw notFound();
    const held = row.days[day] ?? 0;
    if (row.revision !== revision || held < minutes) throw versionConflict({});
    const { result } = await loadCapacity(actor, workspaceId, { from: day, to: day }, true, tx);
    const balance = result?.rows.find(r => r.personId === row.person)?.days[0];
    if (!balance || balance.available === null || balance.planned > balance.available) throw versionConflict({});
    const days = { ...row.days };
    if (held === minutes) delete days[day];
    else days[day] = held - minutes;
    const converted = row.converted + minutes;
    const [changed] = await tx.update(draft).set({
      revision: revision + 1, converted, changedAt: new Date(),
      ...(converted === row.minutes ? { state: 'allocated' as const, bookedUser: null, bookedDays: null, allowTasks: false }
        : { bookedDays: days }),
    }).where(and(eq(draft.id, id), eq(draft.revision, revision))).returning({ id: draft.id });
    if (!changed) throw versionConflict({});
    const created = await insertTask(tx, ctx, opId, { title, dueDate: day, assigneeIds: [row.person] });
    await tx.insert(taskEffort).values({ taskId: created.id, workspaceId, projectId, minutes, full: false, updatedBy: actor.id });
    return { taskId: created.id };
  });
}
