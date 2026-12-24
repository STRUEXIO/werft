import { and, asc, eq, inArray, isNull, lte, sql } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import { addDays as addDaysIn, addWorkdays, addWorkdays as addWorkdaysIn, formatDayDe, todayIn, utcToZoned } from '@werft/domain';
import { calendarOf, calendarOfProject } from '../workspaces/calendar.js';
import { DEFAULT_TASK_ORIGINS, recipeParams, triggerOf, type AssignTo, type AutomationPreviewDto, type RecipeKey, type RecipeParams, type TriggerKind } from '@werft/contracts';
import { config } from '../../app/config.js';
import type { SessionUser } from '../../app/context.js';
import { automationScope } from '../../platform/automationScope.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { registerJob } from '../../platform/jobs.js';
import type { Signal } from './signal.js';
import { runOperation } from '../../platform/ops.js';
import { accessFor, seesIntake, seesTask, type Access, seesData } from '../access/service.js';
import { insertItems } from '../checklists/service.js';
import { addLinkTx } from '../links/service.js';
import { notify } from '../notifications/service.js';
import { getProject, projectSettings } from '../projects/repository.js';
import { changeAssignees, changeLabels, insertTask, setFieldValuesTx, updateTask, type ProjectCtx } from '../tasks/service.js';
import * as intake from '../intake/service.js';
import { insertPageWithText } from '../docs/service.js';

/**
 * Automations-Engine (G02, ADR 0066). Fachdienste melden einen Anlass (`signal`) in IHRER Transaktion – daraus wird ein
 * dauerhafter Auftrag; ausgeführt wird nach dem Commit, im Namen der Regel-Eigentümerin, mit deren HEUTIGEN Rechten.
 * Jede Aktion läuft über die normalen Dienste mit einer aus dem Laufschlüssel abgeleiteten opId: Wiederholungen
 * liefern das gespeicherte Ergebnis statt einer zweiten Wirkung. Ketten sind auf MAX_DEPTH begrenzt; eine Regel löst
 * sich nie selbst aus. Nie: Abnahmen erteilen, einladen, Links erzeugen, externe Mails.
 */

const { automationRule, automationRun, task, projectMember } = schema;
export const MAX_DEPTH = 3;

registerJob('automation.signal', async (payload) => {
  const p = payload as Signal & { depth: number; chain: string[] };
  const rules = await db
    .select()
    .from(automationRule)
    .where(and(eq(automationRule.projectId, p.projectId), eq(automationRule.trigger, p.trigger), eq(automationRule.state, 'active')))
    .orderBy(asc(automationRule.createdAt));
  for (const rule of rules) if (concerns(rule, p)) await execute(rule, p, p.depth, p.chain);
});

/** ADR 0127: eigene Regeln nur für ihre Spalte bzw. Person ins Protokoll – andere Wechsel betreffen sie nicht */
function concerns(rule: { recipe: string; params: Record<string, unknown> }, s: Signal) {
  if (rule.recipe !== 'A14' || !s.detail) return true;
  const when = rule.params.when as { kind?: string; statusId?: string; userId?: string | null; from?: string[]; labelId?: string | null; change?: string; fieldId?: string } | undefined;
  if (s.trigger === 'task.status') return when?.statusId === s.detail;
  if (s.trigger === 'task.assigned') return !when?.userId || when.userId === s.detail;
  // ADR 0377: nur die angehakten Herkünfte, die gewählte Spalte, das gewählte Etikett/Feld bzw. die gewählte Art der Änderung
  if (s.trigger === 'task.created') return (when?.from ?? DEFAULT_TASK_ORIGINS).includes(s.detail);
  if (s.trigger === 'task.statusLeft') return when?.statusId === s.detail;
  if (s.trigger === 'task.labeled' || s.trigger === 'task.unlabeled') return !when?.labelId || when.labelId === s.detail;
  if (s.trigger === 'task.dueChanged') return !when?.change || when.change === 'any' || when.change === s.detail;
  if (s.trigger === 'task.fieldChanged') return when?.fieldId === s.detail;
  return true;
}

type Rule = typeof automationRule.$inferSelect;
type Effect = { text: string; run: (opId: string) => Promise<unknown> };
type Plan = { ok: true; target: { kind: string; id: string; title: string | null }; effects: Effect[] } | { ok: false; reason: string; target: { kind: string; id: string; title: string | null } | null };

const opIdFor = (runKey: string, i: number) => `auto_${createHash('sha256').update(`${runKey}#${i}`).digest('hex').slice(0, 40)}`;

/** Ausführungsidentität: die Eigentümerin – nur solange sie Projektleitung und aktiv im Workspace ist */
async function executor(rule: Rule): Promise<(ProjectCtx & { role: string; access: Access }) | null> {
  if (!rule.ownerId) return null;
  const [u] = await db.select({ id: schema.user.id, name: schema.user.name, email: schema.user.email }).from(schema.user).where(eq(schema.user.id, rule.ownerId));
  const [m] = await db.select({ role: projectMember.role }).from(projectMember).where(and(eq(projectMember.projectId, rule.projectId), eq(projectMember.userId, rule.ownerId)));
  const [w] = await db.select({ suspended: schema.workspaceMember.suspended }).from(schema.workspaceMember).where(and(eq(schema.workspaceMember.workspaceId, rule.workspaceId), eq(schema.workspaceMember.userId, rule.ownerId)));
  if (!u || m?.role !== 'lead' || !w || w.suspended) return null;
  const actor: SessionUser = { id: u.id, name: u.name, email: u.email, isInstanceAdmin: false };
  return { actor, workspaceId: rule.workspaceId, projectId: rule.projectId, role: 'lead', access: await accessFor(db, rule.projectId, u.id, 'lead') };
}

async function record(rule: Rule, runKey: string, depth: number, state: 'done' | 'skipped' | 'failed', reason: string, target: { kind: string; id: string; title: string | null } | null, effects: string[]) {
  await db
    .update(automationRun)
    .set({ state, reason, effects, targetKind: target?.kind ?? null, targetId: target?.id ?? null, targetTitle: target?.title?.slice(0, 300) ?? null, updatedAt: new Date() })
    .where(eq(automationRun.runKey, runKey));
  await db.transaction(async (tx) => {
    await emitEvent(tx, { scope: { type: 'project', id: rule.projectId }, workspaceId: rule.workspaceId, type: 'automation.run', actorId: null, opId: null, entityId: rule.id, payload: { ruleId: rule.id } });
  });
  void depth;
}

/**
 * Eine Regel für einen Anlass ausführen (oder den Grund festhalten, warum nicht). Ergebnis: Laufzustand.
 * `force` = manuell erneut versuchen (fehlgeschlagener Lauf).
 */
export async function execute(rule: Rule, s: Signal, depth: number, chain: string[], opts: { force?: boolean } = {}): Promise<{ state: 'done' | 'skipped' | 'failed'; reason: string; effects: string[] }> {
  const runKey = `${rule.id}:${rule.version}:${s.key}`;
  const inserted = await db
    .insert(automationRun)
    .values({ workspaceId: rule.workspaceId, projectId: rule.projectId, ruleId: rule.id, ruleVersion: rule.version, runKey, state: 'running', depth, targetKind: s.target.kind, targetId: s.target.kind === 'project' ? null : s.target.id })
    .onConflictDoNothing()
    .returning({ id: automationRun.id });
  if (!inserted.length) {
    const [prev] = await db.select().from(automationRun).where(eq(automationRun.runKey, runKey));
    const stale = prev?.state === 'running' && prev.updatedAt.getTime() < Date.now() - 10 * 60_000;
    if (!prev || !(stale || (opts.force && prev.state === 'failed'))) return { state: (prev?.state === 'running' ? 'skipped' : prev?.state) ?? 'skipped', reason: 'Schon ausgeführt.', effects: prev?.effects ?? [] };
    await db.update(automationRun).set({ state: 'running', updatedAt: new Date() }).where(eq(automationRun.runKey, runKey));
  }
  if (chain.includes(rule.id)) return finish('skipped', 'Diese Regel würde sich selbst auslösen – übersprungen.', null, []);
  if (depth >= MAX_DEPTH) return finish('skipped', `Kettenlimit erreicht (höchstens ${MAX_DEPTH} Regeln hintereinander).`, null, []);
  const ctx = await executor(rule);
  if (!ctx) {
    await db.update(automationRule).set({ state: 'error', problem: 'Die Person, in deren Namen die Regel handelt, ist nicht mehr Projektleitung.', updatedAt: new Date() }).where(eq(automationRule.id, rule.id));
    return finish('failed', 'Nicht mehr berechtigt: Die Regel handelt im Namen einer Person, die nicht mehr Projektleitung ist.', null, []);
  }
  let plan: Plan;
  try {
    plan = await planRule(rule.recipe as RecipeKey, rule.params, { ...s, ruleId: rule.id }, ctx);
  } catch (err) {
    return finish('failed', `Vorbereitung fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`, null, []);
  }
  if (!plan.ok) return finish('skipped', plan.reason, plan.target, []);
  const done: string[] = [];
  try {
    await automationScope.run({ depth: depth + 1, chain: [...chain, rule.id], ruleName: rule.name }, async () => {
      for (const [i, e] of plan.effects.entries()) {
        await e.run(opIdFor(runKey, i));
        done.push(e.text);
      }
    });
  } catch (err) {
    return finish('failed', `Abgebrochen: ${err instanceof Error ? err.message : String(err)}`, plan.target, done);
  }
  return finish('done', 'Ausgeführt.', plan.target, done);

  async function finish(state: 'done' | 'skipped' | 'failed', reason: string, target: { kind: string; id: string; title: string | null } | null, effects: string[]) {
    await record(rule, runKey, depth, state, reason, target ?? { kind: s.target.kind, id: s.target.id, title: null }, effects);
    return { state, reason, effects };
  }
}

/** Vorschau/Testlauf: dieselbe Planung, ohne Schreibwirkung */
export async function preview(ctx: ProjectCtx & { role: string; access: Access }, recipe: RecipeKey, params: unknown, s: Signal): Promise<AutomationPreviewDto> {
  const plan = await planRule(recipe, params, s, ctx);
  return plan.ok ? { wouldRun: true, reason: 'Würde ausgeführt.', effects: plan.effects.map((e) => e.text), target: plan.target } : { wouldRun: false, reason: plan.reason, effects: [], target: plan.target };
}

/* ---------- Bausteine ---------- */

const userName = async (id: string) => (await db.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, id)))[0]?.name ?? 'jemand';

/** Empfänger einer erzeugten Aufgabe – nur Projektmitglieder, die das Ziel sehen dürfen (Gäste nie automatisch) */
async function resolveAssignee(ctx: ProjectCtx, a: AssignTo | undefined, actorId: string | null, areaId: string | null): Promise<string | null> {
  let id: string | null = null;
  if (!a || a.kind === 'none') return null;
  if (a.kind === 'person') id = a.userId;
  if (a.kind === 'actor') id = actorId;
  if (a.kind === 'role') {
    const p = await getProject(db, ctx.projectId);
    id = p?.settings?.roles?.find((r) => r.key === a.roleKey)?.userId ?? null;
  }
  if (!id) return null;
  const [m] = await db.select({ role: projectMember.role }).from(projectMember).where(and(eq(projectMember.projectId, ctx.projectId), eq(projectMember.userId, id)));
  if (!m || m.role === 'guest') return null;
  const acc = await accessFor(db, ctx.projectId, id, m.role);
  return acc.sees(areaId) ? id : null;
}

/**
 * Liste für erzeugte Arbeit: nie in einen offeneren Bereich als die Quelle (Datenfluss). Mit `listId` muss die Liste
 * zum Bereich der Quelle passen; ohne die erste Liste in genau diesem Bereich.
 */
async function targetList(ctx: ProjectCtx, sourceArea: string | null, listId: string | null | undefined): Promise<{ id: string; areaId: string | null } | null> {
  const lists = await db.select({ id: schema.taskList.id, areaId: schema.taskList.areaId }).from(schema.taskList).where(and(eq(schema.taskList.projectId, ctx.projectId), isNull(schema.taskList.archivedAt))).orderBy(asc(schema.taskList.position));
  const fits = (l: { areaId: string | null }) => sourceArea === null || l.areaId === sourceArea;
  if (listId) {
    const l = lists.find((x) => x.id === listId);
    return l && fits(l) ? l : null;
  }
  return lists.find((l) => l.areaId === sourceArea) ?? lists.find(fits) ?? null;
}

/** Aufgabenpaket: Aufgabe (+ Checkliste) und Herkunft in EINER Operation */
function packageEffect(ctx: ProjectCtx, input: { title: string; description?: string | null; listId: string; assigneeId: string | null; dueDate: string | null; checklist: string[]; origin?: { kind: 'task' | 'page' | 'intake'; id: string; areaId: string | null }; fileId?: string }) {
  return async (opId: string) =>
    runOperation({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'automation.package', request: { projectId: ctx.projectId, ...input } }, 201, async (tx) => {
      const t = await insertTask(tx, ctx, opId, { title: input.title.slice(0, 500), listId: input.listId, ...(input.assigneeId ? { assigneeIds: [input.assigneeId] } : {}), ...(input.dueDate ? { dueDate: input.dueDate } : {}), description: input.description ?? null });
      if (input.checklist.length) await insertItems(tx, ctx, opId, t.id, input.checklist.map((text) => ({ text, done: false })));
      const [ta] = await tx.select({ areaId: task.areaId }).from(task).where(eq(task.id, t.id));
      if (input.origin) await addLinkTx(tx, ctx, opId, input.origin, { kind: 'task', id: t.id }, [input.origin.areaId, ta?.areaId ?? null], true);
      if (input.fileId) {
        await tx.insert(schema.fileLink).values({ projectId: ctx.projectId, fileId: input.fileId, taskId: t.id }).onConflictDoNothing();
        await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'link.changed', actorId: ctx.actor.id, opId, entityId: input.fileId, payload: { fileId: input.fileId, taskId: t.id }, area: ta?.areaId ?? null });
      }
      return { id: t.id };
    });
}

const fill = (tpl: string, vars: Record<string, string>) => tpl.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? '');

/* ---------- Rezepte ---------- */

export async function planRule(recipe: RecipeKey, raw: unknown, s: Signal & { ruleId?: string }, ctx: ProjectCtx & { access: Access }): Promise<Plan> {
  const parsed = recipeParams[recipe].safeParse(raw);
  if (!parsed.success) return { ok: false, reason: 'Die Einstellungen der Regel sind unvollständig.', target: null };
  if (triggerOf(recipe, parsed.data) !== s.trigger) return { ok: false, reason: 'Anlass passt nicht zur Regel.', target: null };
  switch (recipe) {
    case 'A01':
      return planA01(parsed.data as RecipeParams['A01'], s, ctx);
    case 'A03':
      return planA03(parsed.data as RecipeParams['A03'], s, ctx);
    case 'A04':
      return planA04(parsed.data as RecipeParams['A04'], s, ctx);
    case 'A05':
      return planA05(parsed.data as RecipeParams['A05'], s, ctx);
    case 'A06':
      return planA06(parsed.data as RecipeParams['A06'], s, ctx);
    case 'A07':
      return planA07(parsed.data as RecipeParams['A07'], s, ctx);
    case 'A10':
      return planA10(parsed.data as RecipeParams['A10'], s, ctx);
    case 'A09':
      return planA09(parsed.data as RecipeParams['A09'], s, ctx);
    case 'A11':
      return planA11(parsed.data as RecipeParams['A11'], s, ctx);
    case 'A14':
      return planA14(parsed.data as RecipeParams['A14'], s, ctx);
    case 'A08':
    case 'A02':
    case 'A12':
    case 'A13':
      return { ok: false, reason: 'Zeitregeln laufen über den täglichen Abgleich.', target: null };
  }
  return { ok: false, reason: 'Unbekanntes Rezept.', target: null };
}

/** A01 Anfrage sortieren: passende Vorgänge in einen Bereich legen und zuweisen – ungültiges Ziel bleibt in der Triage */
async function planA01(p: RecipeParams['A01'], s: Signal, ctx: ProjectCtx & { access: Access }): Promise<Plan> {
  const [item] = await db.select().from(schema.intakeItem).where(and(eq(schema.intakeItem.id, s.target.id), eq(schema.intakeItem.projectId, ctx.projectId)));
  if (!item) return { ok: false, reason: 'Den Vorgang gibt es nicht mehr.', target: null };
  const target = { kind: 'intake', id: item.id, title: item.subject };
  if (item.state !== 'new') return { ok: false, reason: 'Der Vorgang wird schon bearbeitet.', target };
  if (p.source !== 'any' && item.source !== p.source) return { ok: false, reason: `Bedingung nicht erfüllt: Quelle ist nicht ${p.source === 'form' ? 'ein Formular' : 'Mail'}.`, target };
  if (p.formId && item.formId !== p.formId) return { ok: false, reason: 'Bedingung nicht erfüllt: anderes Formular.', target };
  if (p.subjectContains && !item.subject.toLowerCase().includes(p.subjectContains.toLowerCase())) return { ok: false, reason: `Bedingung nicht erfüllt: Betreff enthält nicht „${p.subjectContains}“.`, target };
  if (p.field && p.equals !== null) {
    const [rc] = await db.select({ payload: schema.intakeReceipt.payload }).from(schema.intakeReceipt).where(and(eq(schema.intakeReceipt.itemId, item.id), sql`${schema.intakeReceipt.externalId} like 's:%'`));
    const answers = ((rc?.payload ?? {}) as { answers?: Record<string, unknown> }).answers ?? {};
    const v = answers[p.field];
    if (String(v ?? '').trim().toLowerCase() !== (p.equals ?? '').trim().toLowerCase()) return { ok: false, reason: `Bedingung nicht erfüllt: Antwort „${p.field}“ ist nicht „${p.equals}“.`, target };
  }
  const patch: { areaId?: string | null; assigneeId?: string | null } = {};
  const effects: string[] = [];
  if (p.areaId) {
    const [a] = await db.select({ name: schema.area.name, projectId: schema.area.projectId }).from(schema.area).where(eq(schema.area.id, p.areaId));
    if (!a || a.projectId !== ctx.projectId) return { ok: false, reason: 'Der Zielbereich existiert nicht mehr – der Vorgang bleibt in der Triage.', target };
    patch.areaId = p.areaId;
    effects.push(`Bereich „${a.name}“ setzen`);
  }
  if (p.assigneeId) {
    const ok = await resolveAssignee(ctx, { kind: 'person', userId: p.assigneeId }, null, patch.areaId ?? item.areaId);
    if (!ok) return { ok: false, reason: 'Die vorgesehene Person darf den Vorgang nicht bearbeiten – er bleibt in der Triage.', target };
    patch.assigneeId = p.assigneeId;
    effects.push(`Zuständig: ${await userName(p.assigneeId)}`);
  }
  if (!effects.length) return { ok: false, reason: 'Die Regel legt weder Bereich noch Zuständige fest.', target };
  return {
    ok: true,
    target,
    effects: [
      {
        text: effects.join(' · '),
        run: (opId) => intake.update({ ...ctx, role: 'lead' } as intake.IntakeCtx, item.id, { opId, expectedVersion: item.version, patch }),
      },
    ],
  };
}

/** Antworten einer Formular-Einreichung (Originalfassung in der Zustellquittung) */
async function answersOf(itemId: string): Promise<Record<string, unknown>> {
  const [rc] = await db.select({ payload: schema.intakeReceipt.payload }).from(schema.intakeReceipt).where(and(eq(schema.intakeReceipt.itemId, itemId), sql`${schema.intakeReceipt.externalId} like 's:%'`));
  return ((rc?.payload ?? {}) as { answers?: Record<string, unknown> }).answers ?? {};
}
const answerMatches = (v: unknown, want: string) => {
  const w = want.trim().toLowerCase();
  return Array.isArray(v) ? v.some((x) => String(x).trim().toLowerCase() === w) : String(v ?? '').trim().toLowerCase() === w;
};

/**
 * A09 Helfer einsetzen (ADR 0100): Einreichung eines bestimmten Formulars → Einsatzaufgabe mit Checkliste für die
 * benannte Person/Rolle, als „Entstanden aus“ mit dem Vorgang verbunden (Vorgang → Zugeordnet). Einmal je Vorgang;
 * keine Einladung, keine Rollenänderung, keine Mail nach außen.
 */
async function planA09(p: RecipeParams['A09'], s: Signal, ctx: ProjectCtx & { access: Access }): Promise<Plan> {
  const [item] = await db.select().from(schema.intakeItem).where(and(eq(schema.intakeItem.id, s.target.id), eq(schema.intakeItem.projectId, ctx.projectId)));
  if (!item) return { ok: false, reason: 'Den Vorgang gibt es nicht mehr.', target: null };
  const target = { kind: 'intake', id: item.id, title: item.subject };
  if (item.formId !== p.formId) return { ok: false, reason: 'Bedingung nicht erfüllt: anderes Formular.', target };
  if (item.state === 'closed' || item.state === 'spam') return { ok: false, reason: 'Der Vorgang ist abgeschlossen.', target };
  if (p.field && p.equals !== null && !answerMatches((await answersOf(item.id))[p.field], p.equals)) return { ok: false, reason: `Bedingung nicht erfüllt: Antwort „${p.field}“ ist nicht „${p.equals}“.`, target };
  const list = await targetList(ctx, item.areaId, p.listId);
  if (!list) return { ok: false, reason: 'Keine passende Liste im Bereich des Vorgangs – der Vorgang bleibt in der Triage.', target };
  const assigneeId = await resolveAssignee(ctx, p.assignTo, null, list.areaId);
  const due = p.dueInWorkdays !== null ? addWorkdays(s.day, p.dueInWorkdays, (await calendarOf(ctx.workspaceId)).isHoliday) : null;
  const title = fill(p.title, { name: item.senderName ?? item.subject, subject: item.subject }).trim() || item.subject;
  const [first] = await db.select({ body: schema.intakeMessage.body }).from(schema.intakeMessage).where(and(eq(schema.intakeMessage.itemId, item.id), eq(schema.intakeMessage.direction, 'in'))).orderBy(asc(schema.intakeMessage.createdAt)).limit(1);
  return {
    ok: true,
    target,
    effects: [
      {
        text: `Einsatzaufgabe „${title}“${p.checklist.length ? ` mit ${p.checklist.length} Checklistenpunkten` : ''}${assigneeId ? ` für ${await userName(assigneeId)}` : ''}${due ? `, fällig ${formatDayDe(due)}` : ''} anlegen und mit dem Vorgang verbinden`,
        run: (opId) =>
          runOperation({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'automation.a09', request: { projectId: ctx.projectId, itemId: item.id, title } }, 201, async (tx) => {
            // 0.316 (ADR 0305 for A09): mapped form answers come along – what the rule sets itself (due, assignee) wins
            const carried = await intake.carriedFromForm(tx, ctx, item);
            const dueDate = due ?? carried?.base.dueDate;
            let t = await insertTask(tx, ctx, opId, { title: title.slice(0, 500), listId: list.id, ...(assigneeId ? { assigneeIds: [assigneeId] } : {}), ...(dueDate ? { dueDate } : {}), ...(carried?.base.priority ? { priority: carried.base.priority } : {}), ...(carried?.base.labelIds ? { labelIds: carried.base.labelIds } : {}), description: first?.body ?? null });
            if (carried) {
              const set = await intake.customValues(tx, ctx, carried.custom, t.listId);
              if (Object.keys(set).length) t = await setFieldValuesTx(tx, ctx, opId, t.id, set);
            }
            if (p.checklist.length) await insertItems(tx, ctx, opId, t.id, p.checklist.map((text) => ({ text, done: false })));
            const [ta] = await tx.select({ areaId: task.areaId }).from(task).where(eq(task.id, t.id));
            await intake.linkDerivedTaskTx(tx, { ...ctx, role: 'lead' } as intake.IntakeCtx, opId, item.id, { id: t.id, title: t.title, areaId: ta?.areaId ?? null });
            return { id: t.id };
          }),
      },
    ],
  };
}

/**
 * A11 Budget prüfen (ADR 0100): neue oder erhöhte Kostenzusage ab Schwelle oder über dem Plan → Prüfung anfordern
 * (Hinweis an Verantwortliche der Position bzw. Person/Leitung – nur wer Budget sieht). Nie zahlen oder freigeben.
 */
async function planA11(p: RecipeParams['A11'], s: Signal, ctx: ProjectCtx & { access: Access }): Promise<Plan> {
  const [c] = await db.select().from(schema.budgetCommitment).where(and(eq(schema.budgetCommitment.id, s.target.id), eq(schema.budgetCommitment.projectId, ctx.projectId)));
  if (!c) return { ok: false, reason: 'Die Zusage gibt es nicht mehr.', target: null };
  const target = { kind: 'commitment', id: c.id, title: c.title };
  if (c.cancelled) return { ok: false, reason: 'Die Zusage ist storniert.', target };
  const [l] = await db.select().from(schema.budgetLine).where(eq(schema.budgetLine.id, c.lineId));
  if (!l) return { ok: false, reason: 'Die Position gibt es nicht mehr.', target };
  const sum = async (tbl: typeof schema.budgetCommitment | typeof schema.budgetExpense, extra = sql`true`) =>
    Number((await db.execute<{ n: string }>(sql`select coalesce(sum(amount_cents), 0)::bigint as n from ${tbl} where line_id = ${l.id} and ${extra}`))[0]?.n ?? 0);
  const committed = await sum(schema.budgetCommitment, sql`cancelled = false`);
  const why: string[] = [];
  if (p.minCents !== null && c.amountCents >= p.minCents) why.push(`ab ${formatEuro(p.minCents)}`);
  if (p.overPlan && l.planCents > 0 && committed > l.planCents) why.push(`Zusagen ${formatEuro(committed)} über Plan ${formatEuro(l.planCents)}`);
  if (!why.length) return { ok: false, reason: 'Bedingung nicht erfüllt: unter der Schwelle und im Plan.', target };
  const wanted = p.notify.kind !== 'none' ? [await resolveAssignee(ctx, p.notify, null, l.areaId)] : [l.responsibleId];
  let to = await budgetReaders(ctx.projectId, wanted.filter((x): x is string => !!x), l.areaId);
  if (!to.length) to = await budgetReaders(ctx.projectId, await leadsOf(ctx.projectId), l.areaId);
  if (!to.length) return { ok: false, reason: 'Niemand, der das Budget dieser Position sieht.', target };
  const names = to.length === 1 ? await userName(to[0]!) : `${to.length} Personen`;
  return {
    ok: true,
    target,
    effects: [
      {
        text: `Prüfung bei ${names} anfordern (${why.join('; ')})`,
        run: (opId) =>
          runOperation({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'automation.a11', request: { projectId: ctx.projectId, commitmentId: c.id, version: c.version } }, 200, async (tx) => {
            await notify(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId: null, kind: 'automation', actorId: null, title: `Kostenzusage prüfen: „${c.title}“ ${formatEuro(c.amountCents)} (Position „${l.title}“)`, excerpt: why.join('; '), userIds: to });
            return { ok: true };
          }),
      },
    ],
  };
}

const formatEuro = (cents: number) => new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(cents / 100);

/** Wer Budget und Kosten dieser Position sieht (Leitung, „Bearbeiten“, Bereich) */
async function budgetReaders(projectId: string, userIds: string[], areaId: string | null) {
  return intakeReaders(projectId, userIds, areaId);
}

/** A03 Paket per Knopf: eine Aufgabe mit Checkliste; mit „einmal“ kein zweites Paket */
async function planA03(p: RecipeParams['A03'], s: Signal & { ruleId?: string }, ctx: ProjectCtx & { access: Access }): Promise<Plan> {
  const target = { kind: 'project', id: ctx.projectId, title: null };
  if (p.once && s.ruleId) {
    const [prev] = await db.select({ id: automationRun.id }).from(automationRun).where(and(eq(automationRun.ruleId, s.ruleId), eq(automationRun.state, 'done'))).limit(1);
    if (prev) return { ok: false, reason: 'Das Paket wurde schon angelegt (diese Regel wirkt einmal je Projekt).', target };
  }
  const list = await targetList(ctx, null, p.listId);
  if (!list) return { ok: false, reason: 'Die gewählte Liste gibt es nicht mehr.', target };
  const assigneeId = await resolveAssignee(ctx, p.assignTo, s.actorId, list.areaId);
  const due = p.dueInWorkdays !== null ? addWorkdays(s.day, p.dueInWorkdays, (await calendarOf(ctx.workspaceId)).isHoliday) : null;
  return {
    ok: true,
    target,
    effects: [
      {
        text: `Aufgabe „${p.title}“${p.checklist.length ? ` mit ${p.checklist.length} Checklistenpunkten` : ''}${assigneeId ? ` für ${await userName(assigneeId)}` : ''}${due ? `, fällig ${formatDayDe(due)}` : ''} anlegen`,
        run: packageEffect(ctx, { title: p.title, listId: list.id, assigneeId, dueDate: due, checklist: p.checklist }),
      },
    ],
  };
}

/** A04 Bereit zur Arbeit: alle Vorgänger erledigt → Status/Etikett (der Hinweis an Zuständige besteht schon) */
async function planA04(p: RecipeParams['A04'], s: Signal, ctx: ProjectCtx & { access: Access }): Promise<Plan> {
  const [t] = await db.select().from(task).where(and(eq(task.id, s.target.id), eq(task.projectId, ctx.projectId), isNull(task.archivedAt)));
  if (!t) return { ok: false, reason: 'Die Aufgabe gibt es nicht mehr.', target: null };
  const target = { kind: 'task', id: t.id, title: t.title };
  if (t.completedAt) return { ok: false, reason: 'Die Aufgabe ist schon erledigt.', target };
  const open = await db.execute<{ n: number }>(sql`select count(*)::int as n from ${schema.taskDependency} d join ${task} v on v.id = d.depends_on_id where d.task_id = ${t.id} and v.completed_at is null and v.archived_at is null`);
  if ((open[0]?.n ?? 0) > 0) return { ok: false, reason: 'Bedingung nicht erfüllt: Es gibt noch offene Vorgänger.', target };
  const effects: Effect[] = [];
  if (p.statusId && p.statusId !== t.statusId) {
    const [st] = await db.select({ name: schema.taskStatus.name, category: schema.taskStatus.category }).from(schema.taskStatus).where(and(eq(schema.taskStatus.id, p.statusId), eq(schema.taskStatus.projectId, ctx.projectId)));
    if (!st) return { ok: false, reason: 'Den Status gibt es nicht mehr.', target };
    if (st.category === 'done') return { ok: false, reason: 'Eine Regel erledigt keine Aufgaben.', target };
    effects.push({ text: `Status „${st.name}“ setzen`, run: (opId) => updateTask(ctx, t.id, { opId, expectedVersion: t.version, patch: { statusId: p.statusId! } }) });
  }
  if (p.labelId) {
    const [l] = await db.select({ name: schema.label.name }).from(schema.label).where(and(eq(schema.label.id, p.labelId), eq(schema.label.projectId, ctx.projectId)));
    if (!l) return { ok: false, reason: 'Das Etikett gibt es nicht mehr.', target };
    effects.push({ text: `Etikett „${l.name}“ ergänzen`, run: (opId) => changeLabels(ctx, t.id, { opId, add: [p.labelId!], remove: [] }) });
  }
  if (!effects.length) return { ok: false, reason: 'Nichts zu tun – die Aufgabe hat den Status schon.', target };
  return { ok: true, target, effects };
}

/** A05 Entwurf prüfen: neue Dateifassung → Prüfaufgabe genau für diese Fassung (mit der Datei verknüpft) */
async function planA05(p: RecipeParams['A05'], s: Signal, ctx: ProjectCtx & { access: Access }): Promise<Plan> {
  const [f] = await db
    .select({ id: schema.file.id, name: schema.file.name, folderId: schema.file.folderId, deletedAt: schema.file.deletedAt, areaId: schema.folder.areaId })
    .from(schema.file)
    .leftJoin(schema.folder, eq(schema.folder.id, schema.file.folderId))
    .where(and(eq(schema.file.id, s.target.id), eq(schema.file.projectId, ctx.projectId)));
  if (!f || f.deletedAt) return { ok: false, reason: 'Die Datei gibt es nicht mehr.', target: null };
  const [v] = await db.select({ number: schema.fileVersion.number }).from(schema.fileVersion).where(eq(schema.fileVersion.id, s.key));
  const target = { kind: 'file', id: f.id, title: f.name };
  if (!v) return { ok: false, reason: 'Die Fassung gibt es nicht mehr.', target };
  if (p.folderId && f.folderId !== p.folderId) return { ok: false, reason: 'Bedingung nicht erfüllt: Datei liegt in einem anderen Ordner.', target };
  const list = await targetList(ctx, f.areaId ?? null, p.listId);
  if (!list) return { ok: false, reason: 'Keine Liste im Bereich der Datei – die Regel legt nichts in einem offeneren Bereich an.', target };
  const assigneeId = await resolveAssignee(ctx, p.assignTo, s.actorId, list.areaId);
  const title = `Fassung ${v.number} von „${f.name}“ prüfen`;
  const due = p.dueInWorkdays !== null ? addWorkdays(s.day, p.dueInWorkdays, (await calendarOf(ctx.workspaceId)).isHoliday) : null;
  return {
    ok: true,
    target,
    effects: [
      {
        text: `Prüfaufgabe „${title}“${assigneeId ? ` für ${await userName(assigneeId)}` : ''}${due ? `, fällig ${formatDayDe(due)}` : ''} anlegen und mit der Datei verknüpfen`,
        run: packageEffect(ctx, { title, description: `Zu prüfen ist genau Fassung ${v.number}. Spätere Fassungen brauchen eine eigene Prüfung.`, listId: list.id, assigneeId, dueDate: due, checklist: [], fileId: f.id }),
      },
    ],
  };
}

/** A06 Änderungen angefragt: Nacharbeit vorbereiten und zurückverknüpfen – nichts wird automatisch entschieden */
async function planA06(p: RecipeParams['A06'], s: Signal, ctx: ProjectCtx & { access: Access }): Promise<Plan> {
  const [a] = await db.select().from(schema.approval).where(and(eq(schema.approval.id, s.target.id), eq(schema.approval.projectId, ctx.projectId)));
  if (!a) return { ok: false, reason: 'Die Abnahme gibt es nicht mehr.', target: null };
  const target = { kind: 'approval', id: a.id, title: a.title };
  if (a.state !== 'changes') return { ok: false, reason: 'Bedingung nicht erfüllt: Die Abnahme fordert keine Änderungen (mehr).', target };
  let areaId: string | null = null;
  if (a.targetKind === 'task') areaId = (await db.select({ a: task.areaId }).from(task).where(eq(task.id, a.targetId)))[0]?.a ?? null;
  if (a.targetKind === 'page') areaId = (await db.select({ a: schema.docPage.areaId }).from(schema.docPage).where(eq(schema.docPage.id, a.targetId)))[0]?.a ?? null;
  if (a.targetKind === 'file') areaId = (await db.select({ a: schema.folder.areaId }).from(schema.file).leftJoin(schema.folder, eq(schema.folder.id, schema.file.folderId)).where(eq(schema.file.id, a.targetId)))[0]?.a ?? null;
  const list = await targetList(ctx, areaId, p.listId);
  if (!list) return { ok: false, reason: 'Keine Liste im Bereich des Inhalts – die Regel legt nichts in einem offeneren Bereich an.', target };
  const assigneeId = p.assignTo === 'requester' && a.requestedBy ? await resolveAssignee(ctx, { kind: 'person', userId: a.requestedBy }, null, list.areaId) : null;
  const due = p.dueInWorkdays !== null ? addWorkdays(s.day, p.dueInWorkdays, (await calendarOf(ctx.workspaceId)).isHoliday) : null;
  const title = `Nacharbeit: ${a.title}`;
  const description = [`Bei der Abnahme${a.versionNumber ? ` (Fassung ${a.versionNumber})` : ''} wurden Änderungen erbeten.`, a.comment ? `Rückmeldung: ${a.comment}` : '', 'Danach eine neue Abnahme anfragen – die Regel entscheidet nichts.'].filter(Boolean).join('\n\n');
  return {
    ok: true,
    target,
    effects: [
      {
        text: `Aufgabe „${title}“${assigneeId ? ` für ${await userName(assigneeId)}` : ''} anlegen und mit dem Inhalt verknüpfen`,
        run: packageEffect(ctx, {
          title,
          description,
          listId: list.id,
          assigneeId,
          dueDate: due,
          checklist: [],
          ...(a.targetKind === 'file' ? { fileId: a.targetId } : { origin: { kind: a.targetKind, id: a.targetId, areaId } }),
        }),
      },
    ],
  };
}

/** A07 Übergabe vorbereiten (Knopf an einer Aufgabe): erforderliche Angaben prüfen – Fehlendes erklären, nichts erfinden */
async function planA07(p: RecipeParams['A07'], s: Signal, ctx: ProjectCtx & { access: Access }): Promise<Plan> {
  const [t] = await db.select().from(task).where(and(eq(task.id, s.target.id), eq(task.projectId, ctx.projectId), isNull(task.archivedAt)));
  if (!t) return { ok: false, reason: 'Die Aufgabe gibt es nicht mehr.', target: null };
  const target = { kind: 'task', id: t.id, title: t.title };
  const assignees = (await db.select({ u: schema.taskAssignee.userId }).from(schema.taskAssignee).where(eq(schema.taskAssignee.taskId, t.id))).map((r) => r.u);
  const missing = [p.require.includes('assignee') && !assignees.length ? 'Zuständige' : '', p.require.includes('due') && !t.dueDate ? 'Termin' : '', p.require.includes('description') && !(t.description ?? '').trim() ? 'Beschreibung' : ''].filter(Boolean);
  if (missing.length) return { ok: false, reason: `Für die Übergabe fehlt noch: ${missing.join(', ')}.`, target };
  const list = await targetList(ctx, t.areaId, t.listId);
  if (!list) return { ok: false, reason: 'Die Liste der Aufgabe gibt es nicht mehr.', target };
  const names = await Promise.all(assignees.map(userName));
  const openChecks = (await db.select({ text: schema.checklistItem.text }).from(schema.checklistItem).where(and(eq(schema.checklistItem.taskId, t.id), eq(schema.checklistItem.done, false)))).map((r) => r.text);
  const body = [`Übergabe zu „${t.title}“`, names.length ? `Bisher zuständig: ${names.join(', ')}` : '', t.dueDate ? `Termin: ${formatDayDe(t.dueDate)}` : '', (t.description ?? '').trim() ? `Stand:\n${t.description!.trim()}` : '', openChecks.length ? `Offen:\n${openChecks.map((x) => `- ${x}`).join('\n')}` : ''].filter(Boolean).join('\n\n');
  const p0 = await getProject(db, ctx.projectId);
  const docs = !!p0 && projectSettings(p0).tools.includes('docs');
  const followTitle = fill(p.followUpTitle, { title: t.title }).slice(0, 300);
  const assigneeId = await resolveAssignee(ctx, p.followUpAssignTo, s.actorId, t.areaId);
  const effects: Effect[] = [];
  if (p.note && docs) {
    effects.push({
      text: `Notiz „Übergabe: ${t.title}“ mit dem Stand anlegen und verknüpfen`,
      run: (opId) =>
        runOperation({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'automation.note', request: { taskId: t.id, body } }, 201, async (tx) => {
          const pageId = await insertPageWithText(tx, ctx, opId, { title: `Übergabe: ${t.title}`.slice(0, 200), body, areaId: t.areaId });
          await addLinkTx(tx, ctx, opId, { kind: 'task', id: t.id }, { kind: 'page', id: pageId }, [t.areaId, t.areaId], true);
          return { id: pageId };
        }),
    });
  }
  effects.push({
    text: `Folgeschritt „${followTitle}“${assigneeId ? ` für ${await userName(assigneeId)}` : ''} anlegen`,
    run: packageEffect(ctx, { title: followTitle, description: p.note && docs ? 'Der Stand steht in der verknüpften Übergabe-Notiz.' : body, listId: list.id, assigneeId, dueDate: null, checklist: [], origin: { kind: 'task', id: t.id, areaId: t.areaId } }),
  });
  return { ok: true, target, effects };
}

/** A10 Nachbereitung: Meilenstein erledigt → Auswertungspaket; Frist ab heute (nie alte Fristen kopieren) */
async function planA10(p: RecipeParams['A10'], s: Signal, ctx: ProjectCtx & { access: Access }): Promise<Plan> {
  const [t] = await db.select().from(task).where(and(eq(task.id, s.target.id), eq(task.projectId, ctx.projectId), isNull(task.archivedAt)));
  if (!t) return { ok: false, reason: 'Den Meilenstein gibt es nicht mehr.', target: null };
  const target = { kind: 'task', id: t.id, title: t.title };
  if (!t.milestone || !t.completedAt) return { ok: false, reason: 'Bedingung nicht erfüllt: kein erledigter Meilenstein.', target };
  const list = await targetList(ctx, t.areaId, p.listId ?? t.listId);
  if (!list) return { ok: false, reason: 'Keine passende Liste im Bereich des Meilensteins.', target };
  const assigneeId = await resolveAssignee(ctx, p.assignTo, s.actorId, list.areaId);
  const due = p.dueInWorkdays !== null ? addWorkdays(s.day, p.dueInWorkdays, (await calendarOf(ctx.workspaceId)).isHoliday) : null;
  const title = fill(p.title, { title: t.title }).slice(0, 300);
  const late = t.dueDate && t.completedAt.toISOString().slice(0, 10) > t.dueDate ? ` (Meilenstein ${formatDayDe(t.dueDate)} geplant, erledigt ${formatDayDe(t.completedAt.toISOString().slice(0, 10))})` : '';
  return {
    ok: true,
    target,
    effects: [
      {
        text: `Aufgabe „${title}“${p.checklist.length ? ` mit ${p.checklist.length} Punkten` : ''}${assigneeId ? ` für ${await userName(assigneeId)}` : ''}${due ? `, fällig ${formatDayDe(due)}` : ''} anlegen`,
        run: packageEffect(ctx, { title, description: `Nachbereitung zu „${t.title}“${late}.`, listId: list.id, assigneeId, dueDate: due, checklist: p.checklist, origin: { kind: 'task', id: t.id, areaId: t.areaId } }),
      },
    ],
  };
}

/* ---------- A14: eigene Regel (ADR 0127) ---------- */

/**
 * A14 Eigene Regel: Auslöser „Aufgabe kommt in Spalte“ bzw. „jemand wird zuständig“, Bedingungen über stabile IDs, bis zu
 * drei Aktionen. Jede Aktion läuft über den normalen Dienst und liest den Stand beim Ausführen neu (Version). Statusaktionen erhalten
 * den Abschluss. Keine Abnahmen, Buchungen oder Nachrichten nach außen.
 */
async function planA14(p: RecipeParams['A14'], s: Signal, ctx: ProjectCtx & { access: Access }): Promise<Plan> {
  const [t] = await db.select().from(task).where(and(eq(task.id, s.target.id), eq(task.projectId, ctx.projectId), isNull(task.archivedAt)));
  if (!t) return { ok: false, reason: 'Die Aufgabe gibt es nicht mehr.', target: null };
  const target = { kind: 'task', id: t.id, title: t.title };
  if (!seesTask(ctx.access, { id: t.id, areaId: t.areaId })) return { ok: false, reason: 'Die Aufgabe liegt außerhalb der Sicht der Regel.', target };
  const assignees = (await db.select({ id: schema.taskAssignee.userId }).from(schema.taskAssignee).where(eq(schema.taskAssignee.taskId, t.id))).map((x) => x.id);
  // Auslöser gegen den HEUTIGEN Stand prüfen (der Anlass kann überholt sein)
  if (p.when.kind === 'status' && t.statusId !== p.when.statusId) return { ok: false, reason: 'Die Aufgabe ist nicht mehr in dieser Spalte.', target };
  if (p.when.kind === 'assigned') {
    const who = s.detail ?? null;
    if (!who || !assignees.includes(who)) return { ok: false, reason: 'Die Person ist nicht mehr zuständig.', target };
    if (p.when.userId && who !== p.when.userId) return { ok: false, reason: 'Bedingung nicht erfüllt: eine andere Person wurde zuständig.', target };
  }
  if ((p.when.kind === 'completed' && !t.completedAt) || (p.when.kind === 'reopened' && t.completedAt)) return { ok: false, reason: 'Der Abschlusszustand hat sich inzwischen geändert.', target };
  // ADR 0377: die neuen Auslöser ebenfalls gegen den heutigen Stand prüfen
  const w = p.when;
  if (w.kind === 'created' && s.detail && !w.from.includes(s.detail as (typeof w.from)[number])) return { ok: false, reason: 'Bedingung nicht erfüllt: Die Aufgabe kommt aus einer anderen Quelle.', target };
  if (w.kind === 'statusLeft' && t.statusId === w.statusId) return { ok: false, reason: 'Die Aufgabe ist wieder in dieser Spalte.', target };
  if (w.kind === 'labeled' || w.kind === 'unlabeled') {
    const id = w.labelId ?? s.detail ?? null;
    if (id) {
      const [has] = await db.select({ id: schema.taskLabel.labelId }).from(schema.taskLabel).where(and(eq(schema.taskLabel.taskId, t.id), eq(schema.taskLabel.labelId, id)));
      if (w.kind === 'labeled' && !has) return { ok: false, reason: 'Das Etikett ist nicht mehr an der Aufgabe.', target };
      if (w.kind === 'unlabeled' && has) return { ok: false, reason: 'Das Etikett ist wieder an der Aufgabe.', target };
    }
  }
  if (w.kind === 'dueChanged' && w.change !== 'any' && s.detail && s.detail !== w.change) return { ok: false, reason: 'Bedingung nicht erfüllt: Die Fälligkeit wurde anders geändert.', target };
  if (w.kind === 'dueReached') {
    if (t.completedAt) return { ok: false, reason: 'Die Aufgabe ist erledigt.', target };
    if (!t.dueDate || addDaysIn(t.dueDate, w.offsetDays) !== s.day) return { ok: false, reason: 'Die Fälligkeit hat sich inzwischen geändert.', target };
  }
  if (w.kind === 'checklistDone') {
    const [n] = await db.select({ open: sql<number>`count(*) filter (where not ${schema.checklistItem.done})::int`, all: sql<number>`count(*)::int` }).from(schema.checklistItem).where(eq(schema.checklistItem.taskId, t.id));
    if (!n?.all || n.open > 0) return { ok: false, reason: 'Die Checkliste ist nicht mehr komplett abgehakt.', target };
  }
  if (w.kind === 'unblocked') {
    const [b] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.taskDependency).innerJoin(task, eq(task.id, schema.taskDependency.dependsOnId)).where(and(eq(schema.taskDependency.taskId, t.id), isNull(task.completedAt), isNull(task.archivedAt)));
    if ((b?.n ?? 0) > 0) return { ok: false, reason: 'Die Aufgabe wartet wieder auf einen Vorgänger.', target };
  }
  if (w.kind === 'fieldChanged' && s.detail && s.detail !== w.fieldId) return { ok: false, reason: 'Bedingung nicht erfüllt: ein anderes Feld wurde geändert.', target };
  if (p.if.openOnly && t.completedAt) return { ok: false, reason: 'Bedingung nicht erfüllt: Die Aufgabe ist erledigt.', target };
  // 0.292: die Namen nennen – „andere Liste“ allein lässt offen, welche Bedingung die Regel einschränkt
  if (p.if.listId && t.listId !== p.if.listId) {
    const names = await db.select({ id: schema.taskList.id, name: schema.taskList.name }).from(schema.taskList).where(inArray(schema.taskList.id, [p.if.listId, t.listId].filter((x): x is string => !!x)));
    const nameOf = (id: string | null) => names.find((n) => n.id === id)?.name;
    const rule = nameOf(p.if.listId);
    return { ok: false, reason: rule ? `Bedingung nicht erfüllt: Die Regel gilt nur für die Liste „${rule}“, die Aufgabe liegt in „${nameOf(t.listId) ?? '–'}“.` : 'Bedingung nicht erfüllt: andere Liste.', target };
  }
  if (p.if.areaId && t.areaId !== p.if.areaId) {
    const [a] = await db.select({ name: schema.area.name }).from(schema.area).where(eq(schema.area.id, p.if.areaId));
    return { ok: false, reason: a ? `Bedingung nicht erfüllt: Die Regel gilt nur für den Bereich „${a.name}“.` : 'Bedingung nicht erfüllt: anderer Bereich.', target };
  }
  const labels = (await db.select({ id: schema.taskLabel.labelId }).from(schema.taskLabel).where(eq(schema.taskLabel.taskId, t.id))).map((x) => x.id);
  if (p.if.labelId && !labels.includes(p.if.labelId)) return { ok: false, reason: 'Bedingung nicht erfüllt: Etikett fehlt.', target };
  const version = async () => (await db.select({ v: task.version }).from(task).where(eq(task.id, t.id)))[0]?.v ?? t.version;
  const cal = await calendarOf(ctx.workspaceId);
  const effects: Effect[] = [];
  // Zuständige nach den Aktionen dieser Regel (ein Hinweis „an die Zuständigen“ erreicht auch die eben Zugewiesenen)
  const planned = [...assignees];
  for (const a of p.then) {
    if (a.kind === 'assign') {
      const uid = await resolveAssignee(ctx, a.to, s.actorId, t.areaId);
      if (uid && !planned.includes(uid)) planned.push(uid);
      if (uid && !assignees.includes(uid)) effects.push({ text: `${await userName(uid)} zuständig machen`, run: (opId) => changeAssignees(ctx, t.id, { opId, add: [uid], remove: [] }) });
    } else if (a.kind === 'status') {
      const { statusesForList } = await import('../tasks/repository.js');
      const column = (await statusesForList(db, ctx.projectId, t.listId)).find(c => c.id === a.statusId);
      if (!column) return { ok: false, reason: 'Die Zielspalte gehört nicht zum Ablauf dieser Liste.', target };
      if (column.id !== t.statusId) effects.push({ text: `Nach „${column.name}“ verschieben`, run: async opId => {
        const [fresh] = await db.select().from(task).where(and(eq(task.id, t.id), eq(task.projectId, ctx.projectId)));
        if (!fresh || (p.when.kind === 'completed' && !fresh.completedAt) || (p.when.kind === 'reopened' && fresh.completedAt)) return;
        return updateTask(ctx, t.id, { opId, expectedVersion: fresh.version, patch: { statusId: column.id, completed: !!fresh.completedAt } });
      } });
    } else if (a.kind === 'column') {
      // ADR 0299: in jeder Liste die Spalte dieser Art – Listen mit eigenem Ablauf heißen oft anders („Ausgespielt“ statt „Erledigt“)
      const { firstStatusOf } = await import('../tasks/repository.js');
      const column = await firstStatusOf(db, ctx.projectId, a.role, t.listId);
      if (!column) return { ok: false, reason: a.role === 'done' ? 'Die Liste der Aufgabe hat keine Abschluss-Spalte.' : 'Die Liste der Aufgabe hat keine offene Spalte.', target };
      if (column.id !== t.statusId) effects.push({ text: `Nach „${column.name}“ verschieben`, run: async opId => {
        const [fresh] = await db.select().from(task).where(and(eq(task.id, t.id), eq(task.projectId, ctx.projectId)));
        if (!fresh || (p.when.kind === 'completed' && !fresh.completedAt) || (p.when.kind === 'reopened' && fresh.completedAt)) return;
        return updateTask(ctx, t.id, { opId, expectedVersion: fresh.version, patch: { statusId: column.id, completed: !!fresh.completedAt } });
      } });
    } else if (a.kind === 'due') {
      if (a.onlyIfEmpty && t.dueDate) continue;
      const due = addWorkdays(s.day, a.inWorkdays, cal.isHoliday);
      if (due !== t.dueDate) effects.push({ text: `Fällig am ${formatDayDe(due)} setzen`, run: async (opId) => updateTask(ctx, t.id, { opId, expectedVersion: await version(), patch: { dueDate: due } }) });
    } else if (a.kind === 'label') {
      if (labels.includes(a.labelId)) continue;
      const [l] = await db.select({ name: schema.label.name }).from(schema.label).where(and(eq(schema.label.id, a.labelId), eq(schema.label.projectId, ctx.projectId)));
      if (!l) return { ok: false, reason: 'Das Etikett gibt es nicht mehr.', target };
      effects.push({ text: `Etikett „${l.name}“ ergänzen`, run: (opId) => changeLabels(ctx, t.id, { opId, add: [a.labelId], remove: [] }) });
    } else if (a.kind === 'notify') {
      const wanted = a.to.kind === 'assignees' ? planned : [await resolveAssignee(ctx, a.to, s.actorId, t.areaId)].filter((x): x is string => !!x);
      // nur, wer die Aufgabe sieht
      const to: string[] = [];
      for (const u of wanted) {
        const [m] = await db.select({ role: projectMember.role }).from(projectMember).where(and(eq(projectMember.projectId, ctx.projectId), eq(projectMember.userId, u)));
        if (m && seesTask(await accessFor(db, ctx.projectId, u, m.role), { id: t.id, areaId: t.areaId })) to.push(u);
      }
      if (!to.length) continue;
      const text = fill(a.text, { title: t.title }).slice(0, 200);
      effects.push({
        text: `Hinweis „${text}“ an ${to.length === 1 ? await userName(to[0]!) : `${to.length} Personen`}`,
        run: (opId) =>
          runOperation({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'automation.a14.notify', request: { projectId: ctx.projectId, taskId: t.id } }, 200, async (tx) => {
            await notify(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId: t.id, kind: 'automation', actorId: null, title: text, excerpt: t.title, userIds: to });
            return { ok: true };
          }),
      });
    } else if (a.kind === 'nextStep') {
      const list = await targetList(ctx, t.areaId, t.listId);
      if (!list) return { ok: false, reason: 'Keine passende Liste im Bereich der Aufgabe.', target };
      const assigneeId = await resolveAssignee(ctx, a.assignTo, s.actorId, list.areaId);
      const due = a.dueInWorkdays !== null ? addWorkdays(s.day, a.dueInWorkdays, cal.isHoliday) : null;
      const title = fill(a.title, { title: t.title }).slice(0, 300);
      effects.push({
        text: `Nächsten Schritt „${title}“${assigneeId ? ` für ${await userName(assigneeId)}` : ''}${due ? `, fällig ${formatDayDe(due)}` : ''} anlegen`,
        run: packageEffect(ctx, { title, listId: list.id, assigneeId, dueDate: due, checklist: [], origin: { kind: 'task', id: t.id, areaId: t.areaId } }),
      });
    }
  }
  if (!effects.length) return { ok: false, reason: 'Nichts zu tun – die Aufgabe hat das schon.', target };
  return { ok: true, target, effects };
}

/* ---------- A08: Zeitregel (täglicher Abgleich) ---------- */

/**
 * A08 Vor Stichtag erinnern: N Werktage vor jedem Stichtag (Meilensteine oder ein Vorlagen-Stichtag) je Person EINE
 * Zusammenfassung ihrer offenen, sichtbaren Vorbereitung. Zeitjobs prüfen Datum, Status und Rechte erneut;
 * verpasste Tage werden höchstens einmal nachgeholt (bis zum Stichtag), nie als Lawine.
 */
export async function sweepTimeRules(today = todayIn(config.timeZone)) {
  const rules = await db.select().from(automationRule).where(and(inArray(automationRule.trigger, ['time.anchor', 'time.intake', 'time.due', 'time.waiting', 'time.taskDue']), eq(automationRule.state, 'active')));
  for (const rule of rules) {
    if (rule.trigger === 'time.taskDue') {
      await sweepTaskDue(rule, today);
      continue;
    }
    if (rule.recipe === 'A02' || rule.recipe === 'A12' || rule.recipe === 'A13') {
      await sweepReminders(rule, today);
      continue;
    }
    const parsed = recipeParams.A08.safeParse(rule.params);
    if (!parsed.success) continue;
    const p = parsed.data;
    const project = await getProject(db, rule.projectId);
    if (!project || project.archivedAt || projectSettings(project).template) continue;
    const anchors: { key: string; name: string; date: string; areaId: string | null; excludeId?: string }[] = [];
    if (p.anchor === 'milestones') {
      const ms = await db
        .select({ id: task.id, title: task.title, due: task.dueDate, areaId: task.areaId })
        .from(task)
        .where(and(eq(task.projectId, rule.projectId), eq(task.milestone, true), isNull(task.completedAt), isNull(task.archivedAt), sql`${task.dueDate} >= ${today}::date`));
      for (const m of ms) if (m.due) anchors.push({ key: `m:${m.id}`, name: m.title, date: m.due, areaId: m.areaId, excludeId: m.id });
    } else {
      const k = p.anchor.slice('anchor:'.length);
      const a = project.settings?.anchors?.find((x) => x.key === k);
      if (a?.date && a.date >= today) anchors.push({ key: `a:${k}`, name: a.name, date: a.date, areaId: null });
    }
    for (const a of anchors) {
      if (today < addWorkdays(a.date, -p.workdays, (await calendarOf(rule.workspaceId)).isHoliday)) continue;
      const s: Signal = { workspaceId: rule.workspaceId, projectId: rule.projectId, trigger: 'time.anchor', target: { kind: 'project', id: rule.projectId }, key: `${a.key}:${a.date}`, actorId: null, day: today };
      await executeA08(rule, s, a, today);
    }
  }
}

/**
 * ADR 0377: eigene Regel „Fälligkeit erreicht“ – N Tage vor/nach der Fälligkeit offener Aufgaben. Jede Aufgabe je
 * Fälligkeit und Abstand höchstens einmal (Laufschlüssel); verpasste Tage werden nicht nachgeholt.
 */
async function sweepTaskDue(rule: Rule, today: string) {
  const parsed = recipeParams.A14.safeParse(rule.params);
  if (!parsed.success || parsed.data.when.kind !== 'dueReached') return;
  const offset = parsed.data.when.offsetDays;
  const project = await getProject(db, rule.projectId);
  if (!project || project.archivedAt || projectSettings(project).template) return;
  const due = addDaysIn(today, -offset);
  const rows = await db.select({ id: task.id }).from(task).where(and(eq(task.projectId, rule.projectId), eq(task.dueDate, due), isNull(task.completedAt), isNull(task.archivedAt))).limit(500);
  for (const r of rows) {
    const s: Signal = { workspaceId: rule.workspaceId, projectId: rule.projectId, trigger: 'time.taskDue', target: { kind: 'task', id: r.id }, key: `due:${r.id}:${due}:${offset}`, actorId: null, day: today };
    await execute(rule, s, 0, []);
  }
}

async function executeA08(rule: Rule, s: Signal, a: { key: string; name: string; date: string; excludeId?: string }, today: string) {
  const runKey = `${rule.id}:${rule.version}:${s.key}`;
  const inserted = await db.insert(automationRun).values({ workspaceId: rule.workspaceId, projectId: rule.projectId, ruleId: rule.id, ruleVersion: rule.version, runKey, state: 'running', targetKind: 'project' }).onConflictDoNothing().returning({ id: automationRun.id });
  if (!inserted.length) return;
  const ctx = await executor(rule);
  const target = { kind: 'anchor', id: rule.projectId, title: `${a.name} (${formatDayDe(a.date)})` };
  if (!ctx) {
    await db.update(automationRule).set({ state: 'error', problem: 'Die Person, in deren Namen die Regel handelt, ist nicht mehr Projektleitung.', updatedAt: new Date() }).where(eq(automationRule.id, rule.id));
    return record(rule, runKey, 0, 'failed', 'Nicht mehr berechtigt.', target, []);
  }
  const open = await db
    .select({ id: task.id, title: task.title, areaId: task.areaId, due: task.dueDate, userId: schema.taskAssignee.userId })
    .from(task)
    .innerJoin(schema.taskAssignee, eq(schema.taskAssignee.taskId, task.id))
    .where(and(eq(task.projectId, rule.projectId), isNull(task.completedAt), isNull(task.archivedAt), lte(task.dueDate, a.date), sql`${task.dueDate} >= ${today}::date`));
  const byUser = new Map<string, { id: string; title: string; areaId: string | null }[]>();
  for (const t of open) if (t.id !== a.excludeId) byUser.set(t.userId, [...(byUser.get(t.userId) ?? []), t]);
  const effects: string[] = [];
  const members = await db.select({ userId: projectMember.userId, role: projectMember.role }).from(projectMember).where(and(eq(projectMember.projectId, rule.projectId), inArray(projectMember.userId, [...byUser.keys()].length ? [...byUser.keys()] : ['-'])));
  for (const m of members) {
    const acc = await accessFor(db, rule.projectId, m.userId, m.role);
    const mine = (byUser.get(m.userId) ?? []).filter((t) => seesTask(acc, t));
    if (!mine.length) continue;
    const title = `${mine.length === 1 ? '1 offene Vorbereitung' : `${mine.length} offene Vorbereitungen`} bis „${a.name}“ (${formatDayDe(a.date)})`;
    await automationScope.run({ depth: 1, chain: [rule.id], ruleName: rule.name }, () =>
      db.transaction(async (tx) => {
        await notify(tx, { workspaceId: rule.workspaceId, projectId: rule.projectId, taskId: mine.length === 1 ? mine[0]!.id : null, kind: 'automation', actorId: null, title, excerpt: mine.map((t) => t.title).join(' · ').slice(0, 280), userIds: [m.userId] });
      }),
    );
    effects.push(`Erinnerung an ${await userName(m.userId)} (${mine.length})`);
  }
  await record(rule, runKey, 0, effects.length ? 'done' : 'skipped', effects.length ? 'Ausgeführt.' : 'Keine offene Vorbereitung mit Zuständigen.', target, effects);
}

/* ---------- A02/A13: einmalige Erinnerungen nach Frist (täglicher Abgleich) ---------- */

type Notice = Omit<Parameters<typeof notify>[1], 'workspaceId' | 'projectId' | 'kind' | 'actorId'>;
type Reminder = { key: string; target: { kind: string; id: string; title: string | null }; text: string; notices: Notice[]; draft?: { itemId: string; body: string } };
const dayOf = (at: Date) => utcToZoned(at, config.timeZone).day;
const leadsOf = async (projectId: string) => (await db.select({ id: projectMember.userId }).from(projectMember).where(and(eq(projectMember.projectId, projectId), eq(projectMember.role, 'lead')))).map((m) => m.id);

/** Wer einen Vorgang im Eingang sieht (Leitung, Mitglieder mit „Bearbeiten“, Bereich) – nur an diese Personen */
async function intakeReaders(projectId: string, userIds: string[], areaId: string | null) {
  const out: string[] = [];
  for (const id of new Set(userIds)) {
    const [m] = await db.select({ role: projectMember.role }).from(projectMember).where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, id)));
    if (!m) continue;
    const acc = await accessFor(db, projectId, id, m.role);
    if (seesData(acc, 'intake') && acc.sees(areaId)) out.push(id);
  }
  return out;
}

/** Was eine Erinnerungsregel heute tun würde (Vorschau = Ergebnis); `done` = schon erledigte Laufschlüssel */
export async function remindersFor(projectId: string, recipe: 'A02' | 'A12' | 'A13', raw: unknown, today: string): Promise<Reminder[]> {
  const out: Reminder[] = [];
  // ADR 0102: Werktage nach dem Feiertagskalender der Arbeitsgruppe
  const { isHoliday } = await calendarOfProject(projectId);
  const addWorkdays = (day: string, n: number) => addWorkdaysIn(day, n, isHoliday);
  if (recipe === 'A12') {
    const parsed = recipeParams.A12.safeParse(raw);
    if (!parsed.success) return out;
    const p = parsed.data;
    const project = await getProject(db, projectId);
    if (!project?.settings?.tools?.includes('intake')) return out;
    // In Klärung und die letzte Nachricht nach außen war unsere: wir warten auf Antwort
    const rows = await db.execute<{ id: string; subject: string; area_id: string | null; assignee_id: string | null; receipt: string; last_id: string; last_at: Date }>(sql`
      select i.id, i.subject, i.area_id, i.assignee_id, i.receipt, m.id as last_id, m.created_at as last_at
      from ${schema.intakeItem} i
      join lateral (select x.id, x.direction, x.created_at from ${schema.intakeMessage} x where x.item_id = i.id and x.direction <> 'internal' order by x.created_at desc, x.id desc limit 1) m on true
      where i.project_id = ${projectId} and i.state = 'clarify' and m.direction = 'out'
      limit 500`);
    for (const it of rows) {
      const since = dayOf(new Date(it.last_at));
      if (addWorkdays(since, p.workdays) > today) continue;
      let to: string[] = [];
      if (it.assignee_id) to = await intakeReaders(projectId, [it.assignee_id], it.area_id);
      if (!to.length && p.fallback.kind !== 'none') {
        const id = p.fallback.kind === 'person' ? p.fallback.userId : p.fallback.kind === 'role' ? (project.settings?.roles?.find((r) => r.key === (p.fallback as { roleKey: string }).roleKey)?.userId ?? null) : null;
        if (id) to = await intakeReaders(projectId, [id], it.area_id);
      }
      if (!to.length) to = await intakeReaders(projectId, await leadsOf(projectId), it.area_id);
      if (!to.length) continue;
      out.push({
        key: `w:${it.id}:${it.last_id}`,
        target: { kind: 'intake', id: it.id, title: it.subject },
        text: `Nachfragen bei ${to.length === 1 ? await userName(to[0]!) : `${to.length} Personen`}: wartet seit ${formatDayDe(since)} auf Antwort von außen (Entwurf als Notiz)`,
        notices: [{ taskId: null, intakeId: it.id, title: `Wartet seit ${formatDayDe(since)} auf Antwort von außen: „${it.subject}“ – nachfassen?`, excerpt: 'Ein Entwurf für die Nachfrage liegt als interne Notiz im Vorgang.', userIds: to }],
        draft: { itemId: it.id, body: `Entwurf für eine Nachfrage (nicht gesendet):\n\n${fill(p.draft, { subject: it.subject, receipt: it.receipt })}` },
      });
    }
    return out;
  }
  if (recipe === 'A02') {
    const parsed = recipeParams.A02.safeParse(raw);
    if (!parsed.success) return out;
    const p = parsed.data;
    const project = await getProject(db, projectId);
    if (!project?.settings?.tools?.includes('intake')) return out;
    const items = await db
      .select({ id: schema.intakeItem.id, subject: schema.intakeItem.subject, areaId: schema.intakeItem.areaId, assigneeId: schema.intakeItem.assigneeId, receivedAt: schema.intakeItem.receivedAt })
      .from(schema.intakeItem)
      .where(and(eq(schema.intakeItem.projectId, projectId), eq(schema.intakeItem.state, 'new')))
      .limit(500);
    for (const it of items) {
      const since = dayOf(it.receivedAt);
      if (addWorkdays(since, p.workdays) > today) continue;
      let to: string[] = [];
      if (it.assigneeId) to = await intakeReaders(projectId, [it.assigneeId], it.areaId);
      if (!to.length && p.fallback.kind !== 'none') {
        const id = p.fallback.kind === 'person' ? p.fallback.userId : p.fallback.kind === 'role' ? (project.settings?.roles?.find((r) => r.key === (p.fallback as { roleKey: string }).roleKey)?.userId ?? null) : null;
        if (id) to = await intakeReaders(projectId, [id], it.areaId);
      }
      if (!to.length) to = await intakeReaders(projectId, await leadsOf(projectId), it.areaId);
      if (!to.length) continue;
      out.push({
        key: `i:${it.id}`,
        target: { kind: 'intake', id: it.id, title: it.subject },
        text: `Erinnerung an ${to.length === 1 ? await userName(to[0]!) : `${to.length} Personen`}: unbearbeitet seit ${formatDayDe(since)}`,
        notices: [{ taskId: null, intakeId: it.id, title: `Wartet auf eine erste Reaktion (seit ${formatDayDe(since)}): „${it.subject}“`, excerpt: null, userIds: to }],
      });
    }
    return out;
  }
  const parsed = recipeParams.A13.safeParse(raw);
  if (!parsed.success) return out;
  const p = parsed.data;
  const escalate = async (requester: string | null) => (p.escalateTo === 'leads' ? await leadsOf(projectId) : requester ? [requester] : await leadsOf(projectId));
  if (p.kinds.includes('approval')) {
    const rows = await db
      .select()
      .from(schema.approval)
      .where(and(eq(schema.approval.projectId, projectId), eq(schema.approval.state, 'pending'), sql`${schema.approval.dueDate} < ${today}::date`))
      .limit(500);
    for (const a of rows) {
      if (!a.approverId || !a.dueDate) continue;
      const refs = { taskId: a.targetKind === 'task' ? a.targetId : null, pageId: a.targetKind === 'page' ? a.targetId : null, fileId: a.targetKind === 'file' ? a.targetId : null };
      const target = { kind: 'approval', id: a.id, title: a.title };
      out.push({ key: `a:${a.id}:${a.dueDate}:r`, target, text: `Erinnerung an ${await userName(a.approverId)}: Abnahme seit ${formatDayDe(a.dueDate)} fällig`, notices: [{ ...refs, title: `Frist überschritten (${formatDayDe(a.dueDate)}): Abnahme „${a.title}“`, excerpt: null, userIds: [a.approverId] }] });
      if (p.escalateAfter !== null && addWorkdays(a.dueDate, p.escalateAfter) <= today) {
        const to = (await escalate(a.requestedBy)).filter((u) => u !== a.approverId);
        if (to.length)
          out.push({ key: `a:${a.id}:${a.dueDate}:e`, target, text: `Hinweis an ${to.length === 1 ? await userName(to[0]!) : `${to.length} Personen`}: Abnahme weiter offen`, notices: [{ ...refs, title: `Abnahme „${a.title}“ seit ${formatDayDe(a.dueDate)} offen – bei ${await userName(a.approverId)}`, excerpt: null, userIds: to }] });
      }
    }
  }
  if (p.kinds.includes('decision')) {
    const rows = await db
      .select()
      .from(schema.decisionRequest)
      .where(and(eq(schema.decisionRequest.projectId, projectId), eq(schema.decisionRequest.state, 'open'), sql`${schema.decisionRequest.dueDate} < ${today}::date`))
      .limit(500);
    for (const d of rows) {
      if (!d.responsibleId || !d.dueDate) continue;
      const target = { kind: 'decision', id: d.id, title: d.question };
      out.push({ key: `d:${d.id}:${d.dueDate}:r`, target, text: `Erinnerung an ${await userName(d.responsibleId)}: Entscheidung seit ${formatDayDe(d.dueDate)} fällig`, notices: [{ taskId: null, decisionId: d.id, title: `Frist überschritten (${formatDayDe(d.dueDate)}): „${d.question}“`, excerpt: null, userIds: [d.responsibleId] }] });
      if (p.escalateAfter !== null && addWorkdays(d.dueDate, p.escalateAfter) <= today) {
        const to = (await escalate(d.createdBy)).filter((u) => u !== d.responsibleId);
        if (to.length)
          out.push({ key: `d:${d.id}:${d.dueDate}:e`, target, text: `Hinweis an ${to.length === 1 ? await userName(to[0]!) : `${to.length} Personen`}: Entscheidung weiter offen`, notices: [{ taskId: null, decisionId: d.id, title: `„${d.question}“ seit ${formatDayDe(d.dueDate)} offen – bei ${await userName(d.responsibleId)}`, excerpt: null, userIds: to }] });
      }
    }
  }
  return out;
}

/** Jede Erinnerung genau einmal (Laufschlüssel je Inhalt, Frist und Stufe); Rechte prüft `notify` beim Zustellen */
async function sweepReminders(rule: Rule, today: string) {
  const project = await getProject(db, rule.projectId);
  if (!project || project.archivedAt || projectSettings(project).template) return;
  const list = await remindersFor(rule.projectId, rule.recipe as 'A02' | 'A12' | 'A13', rule.params, today);
  for (const r of list) {
    const runKey = `${rule.id}:${r.key}`;
    const inserted = await db.insert(automationRun).values({ workspaceId: rule.workspaceId, projectId: rule.projectId, ruleId: rule.id, ruleVersion: rule.version, runKey, state: 'running', targetKind: r.target.kind }).onConflictDoNothing().returning({ id: automationRun.id });
    if (!inserted.length) continue;
    if (!(await executor(rule))) {
      await db.update(automationRule).set({ state: 'error', problem: 'Die Person, in deren Namen die Regel handelt, ist nicht mehr Projektleitung.', updatedAt: new Date() }).where(eq(automationRule.id, rule.id));
      await record(rule, runKey, 0, 'failed', 'Nicht mehr berechtigt.', { ...r.target, title: null }, []);
      return;
    }
    let sent = 0;
    await automationScope.run({ depth: 1, chain: [rule.id], ruleName: rule.name }, () =>
      db.transaction(async (tx) => {
        for (const n of r.notices) sent += (await notify(tx, { workspaceId: rule.workspaceId, projectId: rule.projectId, kind: 'automation', actorId: null, ...n })).length;
        // A12: Entwurf als interne, automatisch erzeugte Notiz – nie gesendet
        if (sent && r.draft) {
          await tx.insert(schema.intakeMessage).values({ id: randomUUID(), workspaceId: rule.workspaceId, projectId: rule.projectId, itemId: r.draft.itemId, direction: 'internal', body: r.draft.body, auto: true, fromName: rule.name });
          const [it] = await tx.select({ areaId: schema.intakeItem.areaId }).from(schema.intakeItem).where(eq(schema.intakeItem.id, r.draft.itemId));
          await emitEvent(tx, { scope: { type: 'project', id: rule.projectId }, workspaceId: rule.workspaceId, type: 'intake.changed', actorId: null, opId: null, entityId: r.draft.itemId, payload: { id: r.draft.itemId }, area: it?.areaId ?? null });
        }
      }),
    );
    // Protokoll ohne Titel: wer Regeln sieht, sieht nicht zwingend den Inhalt
    await record(rule, runKey, 0, sent ? 'done' : 'skipped', sent ? 'Ausgeführt.' : 'Niemand, der den Inhalt sieht.', { ...r.target, title: null }, sent ? [r.text] : []);
  }
}

export { randomUUID };
