import { and, asc, desc, eq, inArray, isNull, ne, or } from 'drizzle-orm';
import { APPROVAL_RULE_REFS, BUILTIN_RULE_FIELDS, type ApprovalRuleRef, type StatusRuleDto, type TaskTransitionsDto, type TransitionProblemDto } from '@werft/contracts';
import { AppError, forbidden, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { seesTask, type Access } from '../access/service.js';
import { changedSince, target as approvalTarget } from '../approvals/service.js';
import { statusesForList } from './repository.js';

/**
 * ADR 0170 (Briefing „Zusammenhänge“ W3): optionale, verbindliche Übergänge. EIN Prüfdienst für alle Schreibwege, die
 * den Status einer Aufgabe setzen (Einzeländerung, Haken, Ziehen, Tabelle, Sammelaktion, Anlegen im Zielstatus, Import,
 * Offline-Abgleich, Automationen): er läuft im fachlichen Schreibvorgang auf dem frischen Stand. Ohne Regel ändert sich
 * nichts. Regeln sind Bedingungen, keine Aktionen – sie verschieben nie etwas (Verhältnis zu ADR 0127).
 */
const { statusRule, task, taskAssignee, taskDependency, projectMember, approval, customField, fileLink, contentLink } = schema;
type Q = Tx | typeof db;
type Rule = typeof statusRule.$inferSelect;

/** Zustand, gegen den geprüft wird – bei einer Änderung schon mit den Werten derselben Änderung */
export interface TaskState {
  taskId: string | null;
  assigneeIds?: string[];
  dueDate: string | null;
  description: string | null;
  priority: number | null;
  fields: Record<string, unknown>;
}

const isUuid = (x: string) => /^[0-9a-f-]{36}$/i.test(x);

async function brokenRefs(q: Q, projectId: string, rules: Rule[]) {
  const ids = rules.filter((r) => r.kind === 'field' && r.ref && isUuid(r.ref)).map((r) => r.ref!);
  const known = ids.length ? new Set((await q.select({ id: customField.id }).from(customField).where(and(eq(customField.projectId, projectId), inArray(customField.id, ids)))).map((x) => x.id)) : new Set<string>();
  return (r: Rule) => r.kind === 'field' && (!r.ref || (isUuid(r.ref) ? !known.has(r.ref) : !(BUILTIN_RULE_FIELDS as readonly string[]).includes(r.ref)));
}

export async function listRules(q: Q, projectId: string): Promise<StatusRuleDto[]> {
  const rows = await q.select().from(statusRule).where(eq(statusRule.projectId, projectId)).orderBy(asc(statusRule.createdAt));
  const broken = await brokenRefs(q, projectId, rows);
  return rows.map((r) => ({ id: r.id, statusId: r.statusId, kind: r.kind, ref: r.ref, mode: r.mode, exception: r.exception, version: r.version, broken: broken(r) }));
}

const empty = (v: unknown) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');

/** Nicht erfüllte Voraussetzungen für den Eintritt in `statusId` – `access` bestimmt, was als „verborgen“ gilt */
export async function problemsFor(q: Q, projectId: string, state: TaskState, statusId: string, access?: Access, rules?: Rule[]): Promise<TransitionProblemDto[]> {
  const all = rules ?? (await q.select().from(statusRule).where(and(eq(statusRule.projectId, projectId), eq(statusRule.statusId, statusId))));
  const mine = all.filter((r) => r.statusId === statusId);
  if (!mine.length) return [];
  const broken = await brokenRefs(q, projectId, mine);
  const out: TransitionProblemDto[] = [];
  const add = (r: Rule, extra: Partial<TransitionProblemDto> = {}) => out.push({ ruleId: r.id, kind: r.kind, ref: r.ref, mode: r.mode, exception: r.exception, ...extra });
  for (const r of mine) {
    if (broken(r)) {
      add(r, { kind: 'broken' });
      continue;
    }
    if (r.kind === 'field') {
      const v = r.ref === 'dueDate' ? state.dueDate : r.ref === 'description' ? state.description : r.ref === 'priority' ? state.priority : state.fields[r.ref!];
      if (empty(v)) add(r);
    } else if (r.kind === 'assignee') {
      const ids = state.assigneeIds ?? (state.taskId ? (await q.select({ userId: taskAssignee.userId }).from(taskAssignee).where(eq(taskAssignee.taskId, state.taskId))).map((x) => x.userId) : []);
      const members = ids.length ? await q.select({ userId: projectMember.userId }).from(projectMember).where(and(eq(projectMember.projectId, projectId), inArray(projectMember.userId, ids))) : [];
      if (!members.length) add(r);
    } else if (r.kind === 'predecessors') {
      if (!state.taskId) continue;
      const open = await q
        .select({ id: task.id, areaId: task.areaId })
        .from(taskDependency)
        .innerJoin(task, eq(task.id, taskDependency.dependsOnId))
        .where(and(eq(taskDependency.taskId, state.taskId), isNull(task.completedAt), isNull(task.archivedAt)));
      if (open.length) add(r, access && open.some((t) => !seesTask(access, t)) ? { hidden: true } : {});
    } else if (r.kind === 'approval') {
      if (!state.taskId) {
        add(r);
        continue;
      }
      const v = await approvalValid(q, projectId, state.taskId, (r.ref ?? 'task') as ApprovalRuleRef);
      if (!v.ok) add(r, v.stale ? { stale: true } : {});
    }
  }
  return out;
}

/**
 * W-R04 (ADR 0173): Gilt eine Abnahme für genau den festgelegten Bezug und ihren geprüften Stand?
 * - `task`: letzte nicht zurückgezogene Abnahme der Aufgabe ist erteilt und der Inhalt seitdem unverändert,
 * - `file`/`page`: für mindestens eine mit der Aufgabe verknüpfte Datei/Seite ist die letzte nicht zurückgezogene Abnahme
 *   erteilt und gilt der aktuellen Fassung. Abnahmen anderer, nicht verknüpfter Inhalte zählen nie.
 * `stale`: eine erteilte Abnahme gibt es, aber ihr Stand ist überholt (erneut abnehmen lassen).
 */
async function approvalValid(q: Q, projectId: string, taskId: string, ref: ApprovalRuleRef): Promise<{ ok: boolean; stale: boolean }> {
  let targets: string[] = [];
  if (ref === 'task') targets = [taskId];
  else if (ref === 'file') targets = (await q.select({ id: fileLink.fileId }).from(fileLink).where(and(eq(fileLink.projectId, projectId), eq(fileLink.taskId, taskId)))).map((x) => x.id);
  else {
    const rows = await q
      .select({ aKind: contentLink.aKind, aId: contentLink.aId, bKind: contentLink.bKind, bId: contentLink.bId })
      .from(contentLink)
      .where(and(eq(contentLink.projectId, projectId), or(and(eq(contentLink.aKind, 'task'), eq(contentLink.aId, taskId), eq(contentLink.bKind, 'page')), and(eq(contentLink.bKind, 'task'), eq(contentLink.bId, taskId), eq(contentLink.aKind, 'page')))));
    targets = rows.map((x) => (x.aKind === 'page' ? x.aId : x.bId));
  }
  let stale = false;
  for (const id of targets) {
    const [a] = await q
      .select({ state: approval.state, targetKind: approval.targetKind, versionId: approval.versionId, createdAt: approval.createdAt })
      .from(approval)
      .where(and(eq(approval.projectId, projectId), eq(approval.targetKind, ref), eq(approval.targetId, id), ne(approval.state, 'withdrawn')))
      .orderBy(desc(approval.createdAt))
      .limit(1);
    if (a?.state !== 'approved') continue;
    const cur = await approvalTarget(q, projectId, { kind: ref, id });
    if (!cur) continue;
    if (!changedSince(a, cur)) return { ok: true, stale: false };
    stale = true;
  }
  return { ok: false, stale };
}

const reasonText = (p: TransitionProblemDto, fieldName: (id: string) => string | undefined) =>
  p.kind === 'broken'
    ? 'eine Regel muss repariert werden (Bezug fehlt)'
    : p.kind === 'assignee'
      ? 'eine zuständige Person'
      : p.kind === 'predecessors'
        ? 'alle Vorarbeiten erledigt'
        : p.kind === 'approval'
          ? `${p.ref === 'file' ? 'eine erteilte Abnahme einer verknüpften Datei' : p.ref === 'page' ? 'eine erteilte Abnahme einer verknüpften Seite' : 'eine erteilte Abnahme'}${p.stale ? ' (der Inhalt wurde seit der Abnahme geändert – bitte erneut abnehmen lassen)' : ''}`
          : `die Angabe „${p.ref === 'dueDate' ? 'Fällig' : p.ref === 'description' ? 'Beschreibung' : p.ref === 'priority' ? 'Priorität' : (fieldName(p.ref!) ?? 'Feld')}“`;

/**
 * Im Schreibvorgang prüfen: Sperren werfen 409 `transition_blocked` (Ausgangszustand bleibt), Hinweise lassen durch.
 * Ausnahme nur durch die Leitung mit Begründung und nur für Regeln mit erlaubter Ausnahme – kaputte Regeln nie.
 */
export async function guardTransition(tx: Tx, ctx: { projectId: string; actor: { id: string }; access?: Access }, state: TaskState, statusId: string, statusName: string, override?: { reason: string }) {
  const problems = await problemsFor(tx, ctx.projectId, state, statusId, ctx.access);
  const blocking = problems.filter((p) => p.mode === 'block');
  if (!blocking.length) return { overridden: null as string | null, hints: problems };
  if (override) {
    const [m] = await tx.select({ role: projectMember.role }).from(projectMember).where(and(eq(projectMember.projectId, ctx.projectId), eq(projectMember.userId, ctx.actor.id)));
    if (m?.role !== 'lead') throw forbidden('Eine Ausnahme kann nur die Projektleitung machen.');
    if (blocking.some((p) => !p.exception || p.kind === 'broken')) throw unprocessable('Für diese Voraussetzung ist keine Ausnahme erlaubt.');
    return { overridden: override.reason, hints: problems };
  }
  throw new AppError(409, 'transition_blocked', `„${statusName}“ verlangt: ${await blockedText(tx, blocking)}.`, { current: { statusId, problems: blocking } });
}

/** Lesbarer Text der Voraussetzungen („eine zuständige Person, …“) – für Sperren, Hinweise und Vorschauen */
export async function blockedText(q: Q, problems: TransitionProblemDto[]): Promise<string> {
  const ids = problems.filter((p) => p.kind === 'field' && p.ref && isUuid(p.ref)).map((p) => p.ref!);
  const names = new Map(ids.length ? (await q.select({ id: customField.id, name: customField.name }).from(customField).where(inArray(customField.id, ids))).map((x) => [x.id, x.name]) : []);
  return problems.map((p) => reasonText(p, (id) => names.get(id))).join(', ');
}

/** Voraussetzungen je Status für eine Aufgabe (Anzeige vor dem Wechsel) */
export async function transitionsOf(projectId: string, taskId: string, access?: Access): Promise<TaskTransitionsDto> {
  const rules = await db.select().from(statusRule).where(eq(statusRule.projectId, projectId));
  if (!rules.length) return { statuses: [] };
  const [t] = await db.select().from(task).where(and(eq(task.projectId, projectId), eq(task.id, taskId)));
  if (!t) throw notFound();
  const state: TaskState = { taskId, dueDate: t.dueDate, description: t.description, priority: t.priority, fields: t.fields ?? {} };
  const allowed = new Set((await statusesForList(db, projectId, t.listId)).map(s => s.id));
  const statusIds = [...new Set(rules.filter(r => allowed.has(r.statusId)).map((r) => r.statusId))];
  const out: TaskTransitionsDto['statuses'] = [];
  for (const statusId of statusIds) out.push({ statusId, problems: await problemsFor(db, projectId, state, statusId, access, rules) });
  return { statuses: out };
}

type RuleCtx = { workspaceId: string; projectId: string; actor: { id: string } };
const scopeOf = (projectId: string) => ({ type: 'project' as const, id: projectId });

async function emitRule(tx: Tx, ctx: RuleCtx, opId: string, id: string, change: 'added' | 'changed' | 'removed') {
  // Verlauf: Regeländerungen werden protokolliert (ohne Aufgabentitel); vorhandene Aufgaben bleiben, wo sie sind
  await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'status.rule.changed', actorId: ctx.actor.id, opId, entityId: id, payload: { id, change }, meta: { action: 'status-rule' } });
}

export async function addRule(ctx: RuleCtx, input: { opId: string; id: string; statusId: string; kind: Rule['kind']; ref?: string | null; mode: 'hint' | 'block'; exception: boolean }) {
  const { opId, ...request } = input;
  return runOperation<StatusRuleDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'status.rule.add', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    const [st] = await tx.select({ id: schema.taskStatus.id }).from(schema.taskStatus).where(and(eq(schema.taskStatus.projectId, ctx.projectId), eq(schema.taskStatus.id, input.statusId)));
    if (!st) throw unprocessable('Diesen Status gibt es in diesem Projekt nicht.', { statusId: ['unbekannt'] });
    // W-R04: „Abnahme erteilt“ trägt ihren Bezug ausdrücklich (Vorgabe: die Aufgabe selbst)
    const ref = input.kind === 'field' ? (input.ref ?? null) : input.kind === 'approval' ? (input.ref ?? 'task') : null;
    if (input.kind === 'approval' && !(APPROVAL_RULE_REFS as readonly string[]).includes(ref!)) throw unprocessable('Diesen Abnahmebezug gibt es nicht.', { ref: ['unbekannt'] });
    if (input.kind === 'field') {
      if (!ref) throw unprocessable('Welche Angabe ist Pflicht?', { ref: ['fehlt'] });
      if (isUuid(ref)) {
        const [f] = await tx.select({ id: customField.id }).from(customField).where(and(eq(customField.projectId, ctx.projectId), eq(customField.id, ref)));
        if (!f) throw unprocessable('Dieses Feld gibt es in diesem Projekt nicht.', { ref: ['unbekannt'] });
      } else if (!(BUILTIN_RULE_FIELDS as readonly string[]).includes(ref)) throw unprocessable('Diese Angabe gibt es nicht.', { ref: ['unbekannt'] });
    }
    await tx.insert(statusRule).values({ id: input.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, statusId: input.statusId, kind: input.kind, ref, mode: input.mode, exception: input.exception, createdBy: ctx.actor.id });
    await emitRule(tx, ctx, opId, input.id, 'added');
    return (await listRules(tx, ctx.projectId)).find((r) => r.id === input.id)!;
  });
}

export async function updateRule(ctx: RuleCtx, id: string, input: { opId: string; expectedVersion: number; patch: { mode?: 'hint' | 'block'; exception?: boolean } }) {
  const { opId, ...request } = input;
  return runOperation<StatusRuleDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'status.rule.update', request: { id, ...request } }, 200, async (tx) => {
    const [r] = await tx.select().from(statusRule).where(and(eq(statusRule.projectId, ctx.projectId), eq(statusRule.id, id))).for('update');
    if (!r) throw notFound();
    if (r.version !== input.expectedVersion) throw versionConflict((await listRules(tx, ctx.projectId)).find((x) => x.id === id));
    await tx.update(statusRule).set({ ...input.patch, version: r.version + 1 }).where(eq(statusRule.id, id));
    await emitRule(tx, ctx, opId, id, 'changed');
    return (await listRules(tx, ctx.projectId)).find((x) => x.id === id)!;
  });
}

export async function removeRule(ctx: RuleCtx, id: string, opId: string) {
  return runOperation<{ removed: true }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'status.rule.remove', request: { id } }, 200, async (tx) => {
    const [r] = await tx.select().from(statusRule).where(and(eq(statusRule.projectId, ctx.projectId), eq(statusRule.id, id)));
    if (!r) throw notFound();
    await tx.delete(statusRule).where(eq(statusRule.id, id));
    await emitRule(tx, ctx, opId, id, 'removed');
    return { removed: true as const };
  });
}
