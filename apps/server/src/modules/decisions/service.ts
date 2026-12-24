import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { DecisionOption, DecisionRecordDto, DecisionRequestDto, RegisterItemDto, TaskDto } from '@werft/contracts';
import { isLinkGuestEmail } from '@werft/domain';
import { forbidden, idTaken, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { accessFor, areaOf, ctxSees, type Access } from '../access/service.js';
import type { AreaScope } from '../areas/service.js';
import { addLinkTx } from '../links/service.js';
import { notify } from '../notifications/service.js';
import { touchActivity } from '../projects/repository.js';
import { insertTask, type ProjectCtx } from '../tasks/service.js';

/**
 * Entscheidungsanfragen (G11 Stufe 1, ADR 0077). Anfordern dürfen Leitung und Mitglieder, entscheiden nur die
 * verantwortliche Person (identifiziert, sieht den Bereich). Eine festgehaltene Entscheidung wird nie geändert: eine
 * neue ersetzt sie mit Bezug, die bisherige bleibt lesbar. Folgearbeit entsteht als Aufgabe mit Herkunft; die
 * Entscheidung bleibt abgeschlossen, auch wenn die Aufgabe offen ist. Kein Abstimmungssystem.
 */
type Q = Tx | typeof db;
export type DecisionCtx = ProjectCtx & { role: string; access: Access };
type Row = typeof schema.decisionRequest.$inferSelect;
type RecordRow = typeof schema.decisionRecord.$inferSelect;
const { decisionRequest, decisionRecord, projectMember, task } = schema;
const scopeOf = (projectId: string) => ({ type: 'project' as const, id: projectId });

const recordDto = (r: RecordRow): DecisionRecordDto => ({
  id: r.id,
  optionId: r.optionId,
  text: r.text,
  rationale: r.rationale,
  decidedBy: r.decidedBy,
  decidedAt: r.decidedAt.toISOString(),
  supersedesId: r.supersedesId,
});

function toDto(r: Row, records: RecordRow[]): DecisionRequestDto {
  const sorted = [...records].sort((a, b) => b.decidedAt.getTime() - a.decidedAt.getTime());
  return {
    id: r.id,
    projectId: r.projectId,
    areaId: r.areaId,
    question: r.question,
    context: r.context,
    options: r.options ?? [],
    responsibleId: r.responsibleId,
    dueDate: r.dueDate,
    state: r.state,
    topicId: r.topicId,
    createdBy: r.createdBy,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    withdrawnAt: r.withdrawnAt?.toISOString() ?? null,
    withdrawReason: r.withdrawReason,
    version: r.version,
    record: sorted[0] ? recordDto(sorted[0]) : null,
    history: sorted.slice(1).map(recordDto),
  };
}

async function recordsOf(q: Q, ids: string[]) {
  const m = new Map<string, RecordRow[]>();
  if (!ids.length) return m;
  for (const r of await q.select().from(decisionRecord).where(inArray(decisionRecord.requestId, ids))) m.set(r.requestId, [...(m.get(r.requestId) ?? []), r]);
  return m;
}

/** Sichtbar: Bereich wie andere Inhalte; Entwürfe nur für die Person, die sie angelegt hat */
export const visibleTo = (r: Pick<Row, 'areaId' | 'state' | 'createdBy'>, access: Access | undefined, viewerId: string) => ctxSees({ access }, r.areaId) && (r.state !== 'draft' || r.createdBy === viewerId);

async function dtoOf(q: Q, r: Row) {
  return toDto(r, (await recordsOf(q, [r.id])).get(r.id) ?? []);
}

export async function list(ctx: DecisionCtx): Promise<DecisionRequestDto[]> {
  const rows = (await db.select().from(decisionRequest).where(eq(decisionRequest.projectId, ctx.projectId)).orderBy(desc(decisionRequest.createdAt)).limit(500)).filter((r) => visibleTo(r, ctx.access, ctx.actor.id));
  const recs = await recordsOf(
    db,
    rows.map((r) => r.id),
  );
  return rows.map((r) => toDto(r, recs.get(r.id) ?? []));
}

export async function detail(ctx: DecisionCtx, id: string): Promise<DecisionRequestDto> {
  const [row] = await db.select().from(decisionRequest).where(and(eq(decisionRequest.id, id), eq(decisionRequest.projectId, ctx.projectId)));
  if (!row || !visibleTo(row, ctx.access, ctx.actor.id)) throw notFound('Diese Entscheidung gibt es nicht (mehr).');
  return dtoOf(db, row);
}

async function lock(tx: Tx, ctx: DecisionCtx, id: string) {
  const [row] = await tx.select().from(decisionRequest).where(and(eq(decisionRequest.id, id), eq(decisionRequest.projectId, ctx.projectId))).for('update');
  if (!row || !visibleTo(row, ctx.access, ctx.actor.id)) throw notFound('Diese Entscheidung gibt es nicht (mehr).');
  return row;
}

async function checkArea(tx: Tx, ctx: DecisionCtx, areaId: string | null | undefined) {
  if (!areaId) return null;
  const at = await areaOf(tx, 'area', areaId);
  if (!at || at.projectId !== ctx.projectId || !ctxSees(ctx, areaId)) throw unprocessable('Diesen Bereich gibt es nicht mehr.', { areaId: ['unbekannt'] });
  return areaId;
}

/** Verantwortlich: Person im Projekt, identifiziert (kein Linkgast), sieht den Bereich der Frage */
async function checkResponsible(tx: Tx, projectId: string, userId: string, areaId: string | null) {
  const [m] = await tx.select({ role: projectMember.role }).from(projectMember).where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, userId)));
  if (!m) throw unprocessable('Diese Person ist nicht im Projekt.', { responsibleId: ['kein Mitglied'] });
  const [who] = await tx.select({ email: schema.user.email }).from(schema.user).where(eq(schema.user.id, userId));
  if (isLinkGuestEmail(who?.email)) throw unprocessable('Über einen Projektlink Beigetretene können nicht verbindlich entscheiden – lade die Person als Gast ein.', { responsibleId: ['Linkgast'] });
  const theirs = await accessFor(tx, projectId, userId, m.role);
  if (!theirs.sees(areaId)) throw unprocessable('Diese Person sieht den Bereich der Frage nicht.', { responsibleId: ['sieht den Bereich nicht'] });
}

function checkOptions(options: DecisionOption[] | undefined) {
  if (options && new Set(options.map((o) => o.id)).size !== options.length) throw unprocessable('Möglichkeiten doppelt.', { options: ['doppelt'] });
}

type Action = 'decision-drafted' | 'decision-requested' | 'decision-updated' | 'decision-recorded' | 'decision-superseded' | 'decision-withdrawn';

/** Entwürfe: nur Kennung im Live-Abgleich, kein Verlaufseintrag (niemand außer der anlegenden Person sieht sie) */
async function emitChanged(tx: Tx, ctx: DecisionCtx, opId: string, row: Row, action?: Action) {
  const dto = await dtoOf(tx, row);
  const draft = row.state === 'draft';
  await emitEvent(tx, {
    scope: scopeOf(ctx.projectId),
    workspaceId: ctx.workspaceId,
    type: 'decision.changed',
    actorId: ctx.actor.id,
    opId,
    entityId: row.id,
    payload: draft ? { id: row.id, state: 'draft' } : dto,
    area: row.areaId,
    ...(action && !draft ? { meta: { action, name: row.question } } : {}),
  });
  if (!draft) await touchActivity(tx, ctx.projectId);
  return dto;
}

async function ask(tx: Tx, ctx: DecisionCtx, row: Row) {
  if (row.responsibleId)
    await notify(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId: null, decisionId: row.id, kind: 'decision', actorId: ctx.actor.id, title: row.question, excerpt: null, detail: row.context ? { text: row.context } : null, userIds: [row.responsibleId] });
}

export async function create(
  ctx: DecisionCtx,
  input: { opId: string; id: string; question: string; context?: string | null; options?: DecisionOption[]; responsibleId: string; dueDate?: string | null; areaId?: string | null; topicId?: string | null; open: boolean },
) {
  const { opId, ...request } = input;
  return runOperation<DecisionRequestDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'decision.create', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    const [dup] = await tx.select({ id: decisionRequest.id }).from(decisionRequest).where(eq(decisionRequest.id, input.id));
    if (dup) throw idTaken();
    checkOptions(input.options);
    let areaId = await checkArea(tx, ctx, input.areaId);
    let topicId: string | null = null;
    if (input.topicId) {
      // Ursprung Gespräch: das Thema muss sichtbar sein; ohne eigene Angabe gilt sein Bereich
      const at = await areaOf(tx, 'topic', input.topicId);
      if (!at || at.projectId !== ctx.projectId || !ctxSees(ctx, at.areaId)) throw unprocessable('Dieses Gesprächsthema gibt es nicht (mehr).', { topicId: ['unbekannt'] });
      topicId = input.topicId;
      if (input.areaId === undefined) areaId = at.areaId;
    }
    await checkResponsible(tx, ctx.projectId, input.responsibleId, areaId);
    const [row] = await tx
      .insert(decisionRequest)
      .values({
        id: input.id,
        workspaceId: ctx.workspaceId,
        projectId: ctx.projectId,
        areaId,
        question: input.question,
        context: input.context ?? null,
        options: input.options ?? [],
        responsibleId: input.responsibleId,
        dueDate: input.dueDate ?? null,
        state: input.open ? 'open' : 'draft',
        topicId,
        createdBy: ctx.actor.id,
      })
      .returning();
    if (topicId) await addLinkTx(tx, ctx, opId, { kind: 'topic', id: topicId }, { kind: 'decision', id: row!.id }, [areaId, areaId], true);
    if (input.open) await ask(tx, ctx, row!);
    return emitChanged(tx, ctx, opId, row!, input.open ? 'decision-requested' : 'decision-drafted');
  });
}

/** Frage, Möglichkeiten, Frist und Verantwortliche ändern – solange offen; Verantwortliche auch später (Leitung) */
export async function update(ctx: DecisionCtx, id: string, input: { opId: string; expectedVersion: number; patch: { question?: string; context?: string | null; options?: DecisionOption[]; responsibleId?: string; dueDate?: string | null } }) {
  const { opId, ...request } = input;
  return runOperation<DecisionRequestDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'decision.update', request: { id, ...request } }, 200, async (tx) => {
    const row = await lock(tx, ctx, id);
    if (row.version !== input.expectedVersion) throw versionConflict(await dtoOf(tx, row));
    if (row.createdBy !== ctx.actor.id && ctx.role !== 'lead') throw forbidden('Ändern kann, wer gefragt hat, oder die Projektleitung.');
    const p = input.patch;
    const onlyResponsible = Object.keys(p).every((k) => k === 'responsibleId');
    if (row.state === 'withdrawn') throw unprocessable('Diese Anfrage wurde zurückgezogen.');
    if (row.state === 'decided' && !(onlyResponsible && ctx.role === 'lead')) throw unprocessable('Eine getroffene Entscheidung wird nicht geändert – die verantwortliche Person kann neu entscheiden.');
    if (p.options) {
      checkOptions(p.options);
      const used = new Set((await tx.select({ o: decisionRecord.optionId }).from(decisionRecord).where(eq(decisionRecord.requestId, id))).map((x) => x.o));
      if ([...used].some((o) => o && !p.options!.some((x) => x.id === o))) throw unprocessable('Eine gewählte Möglichkeit lässt sich nicht mehr entfernen.', { options: ['gewählt'] });
    }
    if (p.responsibleId !== undefined) await checkResponsible(tx, ctx.projectId, p.responsibleId, row.areaId);
    const next: Partial<typeof decisionRequest.$inferInsert> = { version: row.version + 1, updatedAt: new Date() };
    if (p.question !== undefined) next.question = p.question;
    if (p.context !== undefined) next.context = p.context;
    if (p.options !== undefined) next.options = p.options;
    if (p.dueDate !== undefined) next.dueDate = p.dueDate;
    if (p.responsibleId !== undefined) next.responsibleId = p.responsibleId;
    const [u] = await tx.update(decisionRequest).set(next).where(eq(decisionRequest.id, id)).returning();
    if (u!.state === 'open' && p.responsibleId !== undefined && p.responsibleId !== row.responsibleId) await ask(tx, ctx, u!);
    return emitChanged(tx, ctx, opId, u!, 'decision-updated');
  });
}

/** Entwurf öffnen: erst jetzt wird die verantwortliche Person gefragt */
export async function open(ctx: DecisionCtx, id: string, input: { opId: string; expectedVersion: number }) {
  return runOperation<DecisionRequestDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'decision.open', request: { id, expectedVersion: input.expectedVersion } }, 200, async (tx) => {
    const row = await lock(tx, ctx, id);
    if (row.version !== input.expectedVersion) throw versionConflict(await dtoOf(tx, row));
    if (row.state !== 'draft') throw unprocessable('Diese Anfrage ist schon offen.');
    if (row.responsibleId) await checkResponsible(tx, ctx.projectId, row.responsibleId, row.areaId);
    else throw unprocessable('Bitte zuerst eine verantwortliche Person wählen.', { responsibleId: ['fehlt'] });
    const [u] = await tx.update(decisionRequest).set({ state: 'open', version: row.version + 1, updatedAt: new Date() }).where(eq(decisionRequest.id, id)).returning();
    await ask(tx, ctx, u!);
    return emitChanged(tx, ctx, input.opId, u!, 'decision-requested');
  });
}

/** Zurückziehen (offen oder Entwurf) – wer gefragt hat oder die Projektleitung. Bleibt mit Grund sichtbar. */
export async function withdraw(ctx: DecisionCtx, id: string, input: { opId: string; reason?: string | null }) {
  return runOperation<DecisionRequestDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'decision.withdraw', request: { id, reason: input.reason ?? null } }, 200, async (tx) => {
    const row = await lock(tx, ctx, id);
    if (row.createdBy !== ctx.actor.id && ctx.role !== 'lead') throw forbidden('Zurückziehen kann, wer gefragt hat, oder die Projektleitung.');
    if (row.state === 'decided') throw unprocessable('Diese Frage ist schon entschieden.');
    if (row.state === 'withdrawn') return dtoOf(tx, row);
    if (row.state === 'draft') {
      // Entwurf: einfach entfernen – niemand wurde gefragt
      await tx.delete(schema.contentLink).where(and(eq(schema.contentLink.projectId, ctx.projectId), sql`(${schema.contentLink.aKind} = 'decision' and ${schema.contentLink.aId} = ${id}) or (${schema.contentLink.bKind} = 'decision' and ${schema.contentLink.bId} = ${id})`));
      await tx.delete(decisionRequest).where(eq(decisionRequest.id, id));
      await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'decision.changed', actorId: ctx.actor.id, opId: input.opId, entityId: id, payload: { id, state: 'draft', removed: true }, area: row.areaId });
      return { ...toDto(row, []), state: 'withdrawn' };
    }
    const [u] = await tx.update(decisionRequest).set({ state: 'withdrawn', withdrawnAt: new Date(), withdrawReason: input.reason ?? null, version: row.version + 1, updatedAt: new Date() }).where(eq(decisionRequest.id, id)).returning();
    return emitChanged(tx, ctx, input.opId, u!, 'decision-withdrawn');
  });
}

/**
 * Entscheiden – nur die verantwortliche Person, mit der Fassung der Anfrage (zweiter Klick oder parallele Entscheidung
 * → dieselbe Antwort bzw. verständlicher Konflikt). Ist schon entschieden, ersetzt die neue Entscheidung die bisherige.
 */
export async function decide(ctx: DecisionCtx, id: string, input: { opId: string; expectedVersion: number; optionId?: string | null; text: string; rationale?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<DecisionRequestDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'decision.decide', request: { id, ...request } }, 200, async (tx) => {
    const row = await lock(tx, ctx, id);
    if (row.responsibleId !== ctx.actor.id) throw forbidden('Entscheiden kann nur die verantwortliche Person.');
    if (row.state === 'draft') throw unprocessable('Diese Anfrage ist noch ein Entwurf.');
    if (row.state === 'withdrawn') throw unprocessable('Diese Anfrage wurde zurückgezogen.');
    if (row.version !== input.expectedVersion) throw versionConflict(await dtoOf(tx, row));
    if (input.optionId && !row.options.some((o) => o.id === input.optionId)) throw unprocessable('Diese Möglichkeit gibt es nicht.', { optionId: ['unbekannt'] });
    const [current] = await tx.select({ id: decisionRecord.id }).from(decisionRecord).where(eq(decisionRecord.requestId, id)).orderBy(desc(decisionRecord.decidedAt)).limit(1);
    await tx.insert(decisionRecord).values({ id: randomUUID(), requestId: id, projectId: ctx.projectId, optionId: input.optionId ?? null, text: input.text, rationale: input.rationale ?? null, decidedBy: ctx.actor.id, supersedesId: current?.id ?? null });
    const [u] = await tx.update(decisionRequest).set({ state: 'decided', version: row.version + 1, updatedAt: new Date() }).where(eq(decisionRequest.id, id)).returning();
    if (row.createdBy)
      await notify(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId: null, decisionId: id, kind: 'decided', actorId: ctx.actor.id, title: row.question, excerpt: input.text, userIds: [row.createdBy] });
    return emitChanged(tx, ctx, opId, u!, current ? 'decision-superseded' : 'decision-recorded');
  });
}

/** Folgearbeit: Aufgabe mit Herkunft „Entstanden aus“ der Entscheidung (die Entscheidung bleibt abgeschlossen) */
export async function toTask(ctx: DecisionCtx, id: string, input: { opId: string; title: string; listId?: string; safeList?: boolean }) {
  const { opId, ...request } = input;
  return runOperation<TaskDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'decision.task', request: { id, ...request } }, 201, async (tx) => {
    const row = await lock(tx, ctx, id);
    if (row.state === 'draft' || row.state === 'withdrawn') throw unprocessable('Aufgaben entstehen aus offenen oder entschiedenen Fragen.');
    const t = await insertTask(tx, ctx, opId, { origin: 'content', title: input.title, ...(input.listId ? { listId: input.listId } : {}) }, { areaId: row.areaId, createList: !!input.safeList });
    const [ta] = await tx.select({ areaId: task.areaId }).from(task).where(eq(task.id, t.id));
    await addLinkTx(tx, ctx, opId, { kind: 'decision', id }, { kind: 'task', id: t.id }, [row.areaId, ta?.areaId ?? null], true);
    return t;
  });
}

/** Bereich aufgelöst: Anfragen eine Ebene nach oben (in der Operation des Bereichs) */
export async function reassignArea(tx: Tx, projectId: string, from: string, to: string | null) {
  await tx
    .update(decisionRequest)
    .set({ areaId: to, version: sql`${decisionRequest.version} + 1` })
    .where(and(eq(decisionRequest.projectId, projectId), eq(decisionRequest.areaId, from)));
}

/** Freigaben-Register (ADR 0071): Anfragen als Zeilen vom Typ „Entscheidung“ */
export async function registerItems(projectId: string, viewerId: string, access: Access | undefined, scope: AreaScope | undefined): Promise<RegisterItemDto[]> {
  const inScope = (areaId: string | null) => scope === undefined || (scope === null ? areaId === null : !!areaId && scope.includes(areaId));
  const rows = (await db.select().from(decisionRequest).where(eq(decisionRequest.projectId, projectId)).orderBy(desc(decisionRequest.createdAt)).limit(500)).filter(
    (r) => visibleTo(r, access, viewerId) && inScope(r.areaId),
  );
  const recs = await recordsOf(
    db,
    rows.map((r) => r.id),
  );
  return rows.map((r) => {
    const list = (recs.get(r.id) ?? []).sort((a, b) => b.decidedAt.getTime() - a.decidedAt.getTime());
    const cur = list[0];
    return {
      key: `d:${r.id}`,
      type: 'decision',
      id: r.id,
      state: r.state === 'draft' ? 'draft' : r.state === 'decided' ? 'decided' : r.state === 'withdrawn' ? 'withdrawn' : 'open',
      title: r.question,
      target: { kind: 'decision', id: r.id, folderId: null, gone: false },
      versionNumber: null,
      changedSince: false,
      responsibleId: r.responsibleId,
      requestedBy: r.createdBy,
      dueDate: r.dueDate,
      text: cur?.text ?? (r.state === 'withdrawn' ? r.withdrawReason : null),
      earlier: Math.max(0, list.length - 1),
      at: (cur?.decidedAt ?? r.withdrawnAt ?? r.createdAt).toISOString(),
    } satisfies RegisterItemDto;
  });
}

/** „Jetzt wichtig“: offene Fragen, die ich entscheiden soll */
export async function waitingFor(q: Q, projectId: string, viewerId: string, access: Access | undefined) {
  const rows = await q
    .select({ id: decisionRequest.id, question: decisionRequest.question, areaId: decisionRequest.areaId, dueDate: decisionRequest.dueDate, state: decisionRequest.state, createdBy: decisionRequest.createdBy })
    .from(decisionRequest)
    .where(and(eq(decisionRequest.projectId, projectId), eq(decisionRequest.state, 'open'), eq(decisionRequest.responsibleId, viewerId)))
    .orderBy(sql`${decisionRequest.dueDate} asc nulls last`)
    .limit(5);
  return rows.filter((r) => visibleTo(r, access, viewerId));
}
