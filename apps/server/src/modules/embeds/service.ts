import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import type { EmbedDto } from '@werft/contracts';
import { notFound } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';
import { areaOf, seesIntake, seesStructure, taskCondition, type Access, seesData } from '../access/service.js';
import * as budget from '../budget/service.js';
import { getProject, toProjectDto } from '../projects/repository.js';
import * as schedule from '../schedule/service.js';
import type { ProjectCtx } from '../tasks/service.js';
import { statusesForList } from '../tasks/repository.js';

/**
 * ADR 0129 (check 0.111 U05): data of a living embedding – always with the rights of the viewing person and
 * only when he sees the tool.
 */
type Ctx = ProjectCtx & { role: string; access: Access };
const { task, taskList, file, fileVersion, approval } = schema;

async function tools(ctx: Ctx) {
  const p = await getProject(db, ctx.projectId);
  return p ? toProjectDto(p, ctx.role as never, ctx.access).tools : [];
}

export async function tasksEmbed(ctx: Ctx, listId: string, filter: 'open' | 'all', statusId: string | null = null): Promise<EmbedDto> {
  const [l] = await db.select().from(taskList).where(and(eq(taskList.id, listId), eq(taskList.projectId, ctx.projectId), isNull(taskList.archivedAt)));
  if (!l || !seesStructure(ctx.access, l.areaId)) throw notFound();
  // ADR 0229: only one column – it must belong to the list’s expiry; a removed column again shows the entire list
  const column = statusId ? (await statusesForList(db, ctx.projectId, l.id)).find((s) => s.id === statusId) ?? null : null;
  const base = and(eq(task.listId, l.id), isNull(task.parentId), isNull(task.archivedAt), taskCondition(ctx.access), column ? eq(task.statusId, column.id) : undefined);
  const [c] = await db.select({ open: sql<number>`count(*) filter (where ${task.completedAt} is null)::int`, done: sql<number>`count(*) filter (where ${task.completedAt} is not null)::int` }).from(task).where(base);
  const rows = await db
    .select({ id: task.id, number: task.number, title: task.title, completedAt: task.completedAt, dueDate: task.dueDate })
    .from(task)
    .where(and(base, filter === 'open' ? isNull(task.completedAt) : undefined))
    .orderBy(sql`${task.completedAt} is not null`, asc(task.position))
    .limit(15);
  const total = filter === 'open' ? c!.open : c!.open + c!.done;
  return { kind: 'tasks', title: l.name ?? '', status: column?.name ?? null, open: c!.open, done: c!.done, items: rows.map((r) => ({ id: r.id, number: r.number, title: r.title, done: !!r.completedAt, dueDate: r.dueDate })), more: Math.max(0, total - rows.length) };
}

export async function eventEmbed(ctx: Ctx, id: string): Promise<EmbedDto> {
  if (!(await tools(ctx)).includes('events')) throw notFound();
  const e = (await schedule.list(ctx.projectId, ctx.access)).find((x) => x.id === id);
  if (!e) throw notFound();
  return { kind: 'event', id: e.id, title: e.title, state: e.state, allDay: e.allDay, startDay: e.startDay, endDay: e.endDay, startTime: e.startTime, endTime: e.endTime, location: e.location, onlineUrl: e.onlineUrl, agenda: e.agenda.length };
}

/** Budget: only who sees budget (direction, “edit”) – sums only via visible positions */
export async function budgetEmbed(ctx: Ctx): Promise<EmbedDto> {
  if (!(await tools(ctx)).includes('budget') || !seesData(ctx.access, 'budget')) throw notFound();
  const b = await budget.overview(ctx as budget.BudgetCtx);
  return { kind: 'budget', currency: b.currency, planCents: b.totals.planCents, committedCents: b.totals.committedCents, actualCents: b.totals.actualCents, availableCents: b.totals.availableCents, lines: b.lines.length };
}

/** File: current version and status of the most recent approval (version) – visual inspection via `requireEntity` in the route */
export async function fileEmbed(ctx: Ctx, id: string): Promise<EmbedDto> {
  if (!(await tools(ctx)).includes('files')) throw notFound();
  const [f] = await db.select().from(file).where(and(eq(file.id, id), eq(file.projectId, ctx.projectId), isNull(file.deletedAt)));
  if (!f) throw notFound();
  // 0.131 (check 0.130.2 R01): View of the file area here Check – for each caller (route and export)
  const e = await areaOf(db, 'file', f.id);
  if (!e || !ctx.access.sees(e.areaId)) throw notFound();
  const [v] = await db.select({ number: fileVersion.number }).from(fileVersion).where(eq(fileVersion.id, f.currentVersionId!));
  const [a] = await db
    .select({ state: approval.state, number: approval.versionNumber })
    .from(approval)
    .where(and(eq(approval.projectId, ctx.projectId), eq(approval.targetKind, 'file'), eq(approval.targetId, f.id), sql`${approval.state} <> 'withdrawn'`))
    .orderBy(desc(approval.createdAt))
    .limit(1);
  return { kind: 'file', id: f.id, name: f.name, version: v?.number ?? 1, updatedAt: f.updatedAt.toISOString(), approval: (a?.state as 'pending' | 'approved' | 'changes' | undefined) ?? null, approvalVersion: a?.number ?? null };
}

/* ---------- Export: frozen status with date and source (rights of the exporting person) ---------- */

const euro = (cents: number) => new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(cents / 100);
const day = (d: string | null) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' }) : '');
const p = (text: string, marks?: { type: string }[]) => ({ type: 'paragraph', content: text ? [{ type: 'text', text, ...(marks ? { marks } : {}) }] : [] });
const APPROVAL: Record<string, string> = { pending: 'Abnahme angefragt', approved: 'abgenommen', changes: 'Änderungen angefragt' };

export async function frozen(ctx: Ctx, a: { kind: string; ref: string | null; filter: 'open' | 'all'; status?: string | null }, today: string) {
  const stand = `Stand ${day(today)}`;
  if (a.kind === 'tasks' && a.ref) {
    const e = (await tasksEmbed(ctx, a.ref, a.filter, a.status ?? null)) as Extract<EmbedDto, { kind: 'tasks' }>;
    return [
      p(`Aufgabenliste „${e.title || 'Aufgaben'}“${e.status ? `, Spalte „${e.status}“` : ''} – ${e.open} offen, ${e.done} erledigt (${stand}, Quelle: Werft)`, [{ type: 'bold' }]),
      { type: 'taskList', content: e.items.map((i) => ({ type: 'taskItem', attrs: { checked: i.done }, content: [p(`${i.title}${i.dueDate ? ` – fällig ${day(i.dueDate)}` : ''}`)] })) },
      ...(e.more ? [p(`… und ${e.more} weitere`)] : []),
    ];
  }
  if (a.kind === 'event' && a.ref) {
    const e = (await eventEmbed(ctx, a.ref)) as Extract<EmbedDto, { kind: 'event' }>;
    const when = e.startDay ? `${day(e.startDay)}${e.startTime ? `, ${e.startTime}` : ''}${e.endDay && e.endDay !== e.startDay ? ` bis ${day(e.endDay)}` : ''}` : 'ohne Datum';
    return [p(`Termin „${e.title}“: ${when}${e.location ? `, ${e.location}` : ''}${e.onlineUrl ? `, online: ${e.onlineUrl}` : ''}${e.state === 'cancelled' ? ' (abgesagt)' : ''} (${stand}, Quelle: Werft)`, [{ type: 'bold' }])];
  }
  if (a.kind === 'budget') {
    const e = (await budgetEmbed(ctx)) as Extract<EmbedDto, { kind: 'budget' }>;
    return [p(`Budget (${stand}, Quelle: Werft): Plan ${euro(e.planCents)} · Zusagen ${euro(e.committedCents)} · Ist ${euro(e.actualCents)} · Verfügbar ${euro(e.availableCents)}`, [{ type: 'bold' }])];
  }
  if (a.kind === 'file' && a.ref) {
    const e = (await fileEmbed(ctx, a.ref)) as Extract<EmbedDto, { kind: 'file' }>;
    return [p(`Datei „${e.name}“, Fassung ${e.version}${e.approval ? ` – ${APPROVAL[e.approval]} (Fassung ${e.approvalVersion})` : ''} (${stand}, Quelle: Werft)`, [{ type: 'bold' }])];
  }
  return null;
}
