import { and, asc, eq, inArray, isNotNull, isNull, lte } from 'drizzle-orm';
import { addDays, toolVisible, type ProjectTool } from '@werft/domain';
import { OVERVIEW_CARD_TOOL, OVERVIEW_CARDS, type OverviewCard, type ProjectSignalsDto, type SignalCardDto, type SignalItemDto, type SignalReason } from '@werft/contracts';
import { AppError } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';
import { areaCondition, taskCondition, type Access, toolAccess } from '../access/service.js';
import { seesPeople } from '../people/service.js';
import type { AreaScope } from '../areas/service.js';
import { overview as budgetOverview, seesBudget, type BudgetCtx } from '../budget/service.js';
import { register as goalRegister, type GoalsCtx } from '../goals/service.js';
import { projectSettings, toolViewer } from '../projects/repository.js';
import { overview as resourcesOverview, type ResourcesCtx } from '../resources/service.js';
import { list as eventList } from '../schedule/service.js';
import { openCosts } from '../time/costs.js';
import type { TimeCtx } from '../time/service.js';
import type { ProjectCtx } from '../tasks/service.js';

/**
 * 0.155 (ADR 0157): Signale der Werkzeuge für die Projektübersicht. Nur Lesen. Jede Quelle nutzt den Leseweg ihres
 * Werkzeugs (gleiche Rechte, gleiche Bereichsprüfung) – keine eigene Sichtrechnung. Kein Signal aus einem Werkzeug, das
 * nicht zugeschaltet ist oder das die Person nicht sieht; beim Wiedereinschalten zählt der heutige Stand.
 */
export type SignalsCtx = ProjectCtx & { role: string; access: Access };

const MAX_ITEMS = 50;
/** ADR 0168: Handlung am Signal (kein Verlaufs-`meta.action` – daher als Helfer, nicht als Literal) */
const act = (a: NonNullable<SignalItemDto['action']>) => ({ action: a });
/** Risiko „relevant“: Wahrscheinlichkeit × Schwere ab 6 (Stufen 1–3, also mindestens hoch × mittel) */
const RISK_RELEVANT = 6;

class Bucket {
  private map = new Map<string, SignalItemDto>();
  add(x: Omit<SignalItemDto, 'reasons'>, reason: SignalReason, n?: number) {
    const k = `${x.kind}:${x.id}`;
    const cur = this.map.get(k) ?? { ...x, reasons: [] };
    if (!cur.reasons.some((r) => r.reason === reason)) cur.reasons.push(n === undefined ? { reason } : { reason, n });
    if (!cur.day && x.day) cur.day = x.day;
    this.map.set(k, cur);
  }
  /** G156-01: Seiten zu je 50 – `offset` holt den nächsten Teil desselben Bestands */
  card(card: OverviewCard, offset = 0): SignalCardDto | null {
    const items = [...this.map.values()].sort((a, b) => (a.day ?? '9999').localeCompare(b.day ?? '9999') || (a.time ?? '').localeCompare(b.time ?? '') || a.title.localeCompare(b.title, 'de') || a.id.localeCompare(b.id));
    return items.length ? { card, items: items.slice(offset, offset + MAX_ITEMS), total: items.length, offset } : null;
  }
}

const inScope = (scope: AreaScope | undefined, areaId: string | null) => scope === undefined || (scope === null ? areaId === null : !!areaId && scope.includes(areaId));
/** Ohne Bereichszuordnung (Nachweise, Rollen) nur in der ganzen Projektsicht */
const wholeOnly = (scope: AreaScope | undefined) => scope === undefined;

/** 403/404 eines Werkzeug-Lesewegs heißt: dieses Signal gibt es für die Person nicht – nie ein „1 verborgen“ */
async function quiet<T>(f: () => Promise<T>): Promise<T | null> {
  try {
    return await f();
  } catch (e) {
    if (e instanceof AppError && (e.status === 403 || e.status === 404)) return null;
    throw e;
  }
}

/**
 * R156-05: „Termine und Einsätze“ gibt es, sobald eines der beiden Werkzeuge an und sichtbar ist. Inhalte eines
 * abgeschalteten Werkzeugs entfallen; Termintitel an Einsätzen nur, wenn das Terminwerkzeug an ist und ich den Termin sehe.
 */
async function scheduleCard(ctx: SignalsCtx, today: string, scope: AreaScope | undefined, withEvents: boolean, withShifts: boolean) {
  const b = new Bucket();
  const tomorrow = addDays(today, 1);
  const all = withEvents ? await eventList(ctx.projectId, ctx.access) : [];
  const seenEvents = new Set(all.map((e) => e.id));
  const events = all.filter((e) => e.state === 'scheduled' && !!e.startDay && e.startDay <= tomorrow && (e.endDay ?? e.startDay) >= today && inScope(scope, e.areaId));
  for (const e of events) b.add({ kind: 'event', id: e.id, title: e.title, day: e.startDay! < today ? today : e.startDay, time: e.allDay ? null : e.startTime }, e.startDay! <= today ? 'today' : 'tomorrow');
  if (withShifts) {
    const r = await quiet(() => resourcesOverview(ctx as ResourcesCtx, { from: today, to: addDays(today, 7) }));
    if (r?.planner) {
      const open = r.shifts.filter((s) => (s.state === 'open' || s.state === 'declined' || !s.userId) && !s.eventCancelled && s.startDay >= today && inScope(scope, s.areaId));
      const perEvent = new Map<string, number>();
      for (const s of open) {
        // Einsätze zu einem Termin, der heute/morgen stattfindet, gehören an den Termin („zwei Plätze unbesetzt“)
        if (s.eventId && events.some((e) => e.id === s.eventId)) perEvent.set(s.eventId, (perEvent.get(s.eventId) ?? 0) + 1);
        // nur Planende sehen offene Einsätze – sie bekommen auch die Zuordnung (ADR 0168)
        else b.add({ kind: 'shift', id: s.id, title: s.eventTitle && s.eventId && seenEvents.has(s.eventId) ? `${s.title} · ${s.eventTitle}` : s.title, day: s.startDay, time: s.startTime, ...act('assign') }, 'openShift');
      }
      for (const e of events) if (perEvent.has(e.id)) b.add({ kind: 'event', id: e.id, title: e.title, day: null, time: null }, 'openShifts', perEvent.get(e.id));
    }
  }
  return b;
}

async function budgetCard(ctx: SignalsCtx, scope: AreaScope | undefined) {
  if (!seesBudget(ctx)) return null;
  const o = await quiet(() => budgetOverview(ctx as BudgetCtx));
  if (!o) return null;
  const b = new Bucket();
  for (const l of o.lines) {
    if (!inScope(scope, l.areaId)) continue;
    const open = l.commitments.filter((c) => !c.cancelled && c.openCents > 0).length;
    if (open) b.add({ kind: 'line', id: l.id, title: l.title, day: null, time: null }, 'openCommitments', open);
    if (l.planCents > 0 && l.sums.availableCents < 0) b.add({ kind: 'line', id: l.id, title: l.title, day: null, time: null }, 'overPlan');
  }
  return b;
}

async function timeCard(ctx: SignalsCtx, scope: AreaScope | undefined) {
  if (ctx.role !== 'lead' || !wholeOnly(scope)) return null;
  const o = await quiet(() => openCosts(ctx as TimeCtx));
  if (!o) return null;
  const b = new Bucket();
  for (const r of o.items) {
    const x = { kind: 'report' as const, id: r.reportId, title: `#${r.reportNumber}`, day: null, time: null };
    // ADR 0168: Kostenübernahme bzw. fehlende Sätze nur für die Leitung (timeCard ist Leitung) – über die bestehende Vorschau
    if (r.missingRates) b.add({ ...x, ...act('rates') }, 'missingRates', r.missingRates);
    else b.add({ ...x, ...act('costs') }, 'costOpen');
  }
  return b;
}

async function docsCard(ctx: SignalsCtx, today: string, scope: AreaScope | undefined) {
  const p = schema.docPage;
  const rows = await db
    .select({ id: p.id, title: p.title, due: p.reviewDue, areaId: p.areaId })
    .from(p)
    .where(and(eq(p.projectId, ctx.projectId), isNull(p.archivedAt), isNotNull(p.reviewDue), lte(p.reviewDue, today), areaCondition(ctx.access, p.areaId)))
    .orderBy(asc(p.reviewDue))
    .limit(200);
  const b = new Bucket();
  for (const r of rows) if (inScope(scope, r.areaId)) b.add({ kind: 'page', id: r.id, title: r.title || 'Ohne Titel', day: r.due, time: null }, 'reviewDue');
  return b;
}

async function goalsCard(ctx: SignalsCtx, today: string, scope: AreaScope | undefined) {
  const o = await quiet(() => goalRegister(ctx as GoalsCtx));
  if (!o) return null;
  const b = new Bucket();
  for (const g of o.goals) if (g.state === 'open' && g.dueDate && g.dueDate <= today && inScope(scope, g.areaId)) b.add({ kind: 'goal', id: g.id, title: g.title, day: g.dueDate, time: null }, 'goalDue');
  for (const r of o.risks) {
    if (r.state === 'closed' || !inScope(scope, r.areaId)) continue;
    const x = { kind: 'risk' as const, id: r.id, title: r.title, day: r.nextReview, time: null };
    if (r.reviewDue) b.add(x, 'riskReview');
    if (r.state === 'open' && r.probability * r.severity >= RISK_RELEVANT && r.measures.total - r.measures.done === 0) b.add(x, 'riskNoMeasure');
  }
  return b;
}

/**
 * Personen/Rollen: nur ausdrücklich als benötigt angelegte Kontextrollen (ADR 0135: Rolle ohne Person) an sichtbaren
 * Aufgaben und Terminen; nur mit Personendaten-Recht. Fachrollen der Vorlage stehen schon in der Einrichtung (keine
 * Doppelhinweise).
 */
async function peopleCard(ctx: SignalsCtx, today: string, scope: AreaScope | undefined) {
  if (!(await seesPeople(db, ctx))) return null;
  const { linkRole, task, projectEvent } = schema;
  const rows = await db
    .select({ id: linkRole.id, role: linkRole.role, kind: linkRole.targetKind, targetId: linkRole.targetId })
    .from(linkRole)
    .where(and(eq(linkRole.projectId, ctx.projectId), isNull(linkRole.contactId), inArray(linkRole.targetKind, ['task', 'event'])))
    .limit(500);
  if (!rows.length) return null;
  const taskIds = rows.filter((r) => r.kind === 'task').map((r) => r.targetId);
  const eventIds = rows.filter((r) => r.kind === 'event').map((r) => r.targetId);
  const tasks = taskIds.length
    ? await db
        .select({ id: task.id, title: task.title, areaId: task.areaId, due: task.dueDate })
        .from(task)
        .where(and(eq(task.projectId, ctx.projectId), inArray(task.id, taskIds), isNull(task.archivedAt), isNull(task.completedAt), taskCondition(ctx.access)))
    : [];
  const events = eventIds.length
    ? await db
        .select({ id: projectEvent.id, title: projectEvent.title, areaId: projectEvent.areaId, day: projectEvent.startDay, cancelledAt: projectEvent.cancelledAt, completedAt: projectEvent.completedAt })
        .from(projectEvent)
        .where(and(eq(projectEvent.projectId, ctx.projectId), inArray(projectEvent.id, eventIds), areaCondition(toolAccess(ctx.access, 'events'), projectEvent.areaId)))
    : [];
  const b = new Bucket();
  for (const r of rows) {
    const t = r.kind === 'task' ? tasks.find((x) => x.id === r.targetId) : undefined;
    const e = r.kind === 'event' ? events.find((x) => x.id === r.targetId && !x.cancelledAt && !x.completedAt && !!x.day && x.day >= today) : undefined;
    const tg = t ?? e;
    if (!tg || !inScope(scope, tg.areaId)) continue;
    b.add({ kind: 'role', id: r.id, title: r.role, day: t ? t.due : (e?.day ?? null), time: null, target: { kind: t ? 'task' : 'event', id: tg.id, title: tg.title }, ...act('fillRole') }, 'roleOpen');
  }
  return b;
}

export async function projectSignals(ctx: SignalsCtx, today: string, scope: AreaScope | undefined, page?: { card: OverviewCard; offset: number }): Promise<ProjectSignalsDto> {
  const [row] = await db.select().from(schema.project).where(eq(schema.project.id, ctx.projectId));
  if (!row) return { cards: [], available: [], configured: false, signals: [] };
  const s = projectSettings(row);
  const viewer = toolViewer(ctx.role, ctx.access);
  const on = (tool: string) => (s.tools as string[]).includes(tool) && toolVisible(tool as ProjectTool, viewer);
  const available = OVERVIEW_CARDS.filter((c) => (c === 'schedule' ? on('events') || on('resources') : on(OVERVIEW_CARD_TOOL[c])));
  const set = row.settings?.overviewCards;
  const cards = (set ? (set.filter((c) => (OVERVIEW_CARDS as readonly string[]).includes(c)) as OverviewCard[]) : [...OVERVIEW_CARDS]).filter((c) => available.includes(c));
  const signals: SignalCardDto[] = [];
  for (const c of page ? cards.filter((x) => x === page.card) : cards) {
    const bucket =
      c === 'schedule'
        ? await scheduleCard(ctx, today, scope, on('events'), on('resources'))
        : c === 'budget'
          ? await budgetCard(ctx, scope)
          : c === 'time'
            ? await timeCard(ctx, scope)
            : c === 'docs'
              ? await docsCard(ctx, today, scope)
              : c === 'goals'
                ? await goalsCard(ctx, today, scope)
                : await peopleCard(ctx, today, scope);
    const card = bucket?.card(c, page?.offset ?? 0);
    if (card) signals.push(card);
  }
  return { cards, available, configured: !!set, signals };
}
