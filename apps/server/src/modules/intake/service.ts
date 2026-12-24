import { and, asc, desc, eq, inArray, lt, or, sql, type SQL } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import type { IntakeDetailDto, IntakeItemDto, IntakeTasksResult, IntakeMessageDto, IntakePageDto, IntakeRetentionDto, IntakeState, TaskDto } from '@werft/contracts';
import { INTAKE_STATES } from '@werft/contracts';
import { config } from '../../app/config.js';
import { statusToken } from './status.js';
import { AppError, alreadyDerived, forbidden, idTaken, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import * as files from '../../platform/files.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { enqueueJob, kickJobWorker, registerJob } from '../../platform/jobs.js';
import { deliverLogged, logMail, mailEnabled, type Mail } from '../../platform/mail.js';
import { runOperation } from '../../platform/ops.js';
import { accessFor, areaCondition, areaOf, ctxSees, emitAccessChanged, retagEvents, intakeCondition, seesIntake, seesIntakeItem, seesTask, stageOf, taskCondition, type Access, seesData } from '../access/service.js';
import { addLinkTx } from '../links/service.js';
import { scopeCondition, type AreaScope } from '../areas/service.js';
import { notify } from '../notifications/service.js';
import { assignableIn, insertTask, setFieldValuesTx, type ProjectCtx } from '../tasks/service.js';
import { fields as customFieldsOf } from '../fields/repository.js';
import { DAY_PATTERN, isPlausibleDay, type Priority } from '@werft/domain';
import type { FormAnswer, FormField } from '@werft/contracts';

/**
 * Projekteingang (ADR 0064, Entwicklerbericht G03/G04, Ergänzungsbericht „Eingang“): EINE Engine für alle Quellen.
 * Ein Vorgang ist keine Aufgabe – Arbeit entsteht ausdrücklich daraus (Herkunft „Entstanden aus“) oder wird
 * zugeordnet. Sichtbar für Leitung und Mitglieder mit „Bearbeiten“ (nie Gäste), innerhalb ihrer Bereiche.
 */

type Q = Tx | typeof db;
export type IntakeCtx = ProjectCtx & { role: string; access: Access };
const { intakeItem, intakeMessage, intakeForm, contentLink, task, talkTopic, projectMember } = schema;
const scopeOf = (projectId: string) => ({ type: 'project' as const, id: projectId });

/** Quittungsnummer: 10 Zeichen ohne verwechselbare Zeichen, zufällig */
export function newReceipt(): string {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const b = randomBytes(10);
  let s = '';
  for (let i = 0; i < 10; i++) s += abc[b[i]! % abc.length];
  return `${s.slice(0, 5)}-${s.slice(5)}`;
}

/** Zugang zum Eingang (sonst 404 – wie unbekannt) */
export function requireIntake(ctx: { role: string; access?: Access }) {
  if (!seesData(ctx.access, 'intake')) throw notFound();
}

/**
 * ADR 0250: Zähler am Reiter „Eingang“ – was auf mich wartet: neue, noch nicht verteilte Vorgänge (für alle mit
 * Eingangsrecht) und offene Vorgänge, die mir zugewiesen sind. Gleiche Sichtbarkeit wie die Liste.
 */
export async function waitingCount(ctx: { projectId: string; actor: { id: string }; access?: Access; role: string }): Promise<number> {
  if (!ctx.access || !seesData(ctx.access, 'intake')) return 0;
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(intakeItem)
    .where(
      and(
        eq(intakeItem.projectId, ctx.projectId),
        intakeCondition(ctx.access, intakeItem.areaId, intakeItem.assigneeId),
        sql`(${intakeItem.state} = 'new' or (${intakeItem.state} in ('clarify', 'assigned') and ${intakeItem.assigneeId} = ${ctx.actor.id}))`,
      ),
    );
  return r?.n ?? 0;
}

/** Sichtbare, verknüpfte Inhalte eines Vorgangs zählen (Aufgaben Aufgaben-genau, Themen nach Bereich) */
function relationCount(access: Access): SQL<number> {
  const other = (kind: string) => sql`(l.a_kind = ${kind} or l.b_kind = ${kind})`;
  const mine = sql`((l.a_kind = 'intake' and l.a_id = ${intakeItem.id}) or (l.b_kind = 'intake' and l.b_id = ${intakeItem.id}))`;
  const tc = taskCondition(access) ?? sql`true`;
  const ac = areaCondition(access, talkTopic.areaId) ?? sql`true`;
  return sql<number>`(
    (select count(*)::int from ${contentLink} l join ${task} on ${task.id} = case when l.a_kind = 'intake' then l.b_id else l.a_id end
      where ${mine} and ${other('task')} and ${task.archivedAt} is null and ${tc})
    + (select count(*)::int from ${contentLink} l join ${talkTopic} on ${talkTopic.id} = case when l.a_kind = 'intake' then l.b_id else l.a_id end
      where ${mine} and ${other('topic')} and ${talkTopic.deletedAt} is null and ${ac}))`;
}

const itemColumns = (access: Access) => ({
  i: intakeItem,
  formTitle: intakeForm.title,
  relations: relationCount(access),
  messages: sql<number>`(select count(*)::int from ${intakeMessage} m where m.item_id = ${intakeItem.id})`,
});

function toDto(r: { i: typeof intakeItem.$inferSelect; formTitle: string | null; relations: number; messages: number }): IntakeItemDto {
  const i = r.i;
  return {
    id: i.id,
    projectId: i.projectId,
    areaId: i.areaId,
    source: i.source,
    subject: i.subject,
    state: i.state,
    assigneeId: i.assigneeId,
    needsReply: i.needsReply,
    senderName: i.senderName,
    senderEmail: i.senderEmail,
    formId: i.formId,
    formTitle: r.formTitle,
    result: i.result,
    receipt: i.receipt,
    receivedAt: i.receivedAt.toISOString(),
    updatedAt: i.updatedAt.toISOString(),
    version: i.version,
    relations: r.relations,
    messages: r.messages,
    redactedAt: i.redactedAt?.toISOString() ?? null,
    ...(i.waitlisted ? { waitlisted: true } : {}),
  };
}

function toMessage(m: typeof intakeMessage.$inferSelect): IntakeMessageDto {
  return {
    id: m.id,
    itemId: m.itemId,
    direction: m.direction,
    body: m.body,
    authorId: m.authorId,
    fromName: m.fromName,
    fromEmail: m.fromEmail,
    toEmail: m.toEmail,
    delivery: m.delivery ?? null,
    auto: m.auto,
    createdAt: m.createdAt.toISOString(),
  };
}

export async function itemDto(q: Q, ctx: IntakeCtx, id: string): Promise<IntakeItemDto | null> {
  const [r] = await q
    .select(itemColumns(ctx.access))
    .from(intakeItem)
    .leftJoin(intakeForm, eq(intakeForm.id, intakeItem.formId))
    .where(and(eq(intakeItem.id, id), eq(intakeItem.projectId, ctx.projectId), intakeCondition(ctx.access, intakeItem.areaId, intakeItem.assigneeId)));
  return r ? toDto(r) : null;
}

/** Liste mit Zählern je Zustand; Cursor = Eingangszeit|ID (neueste zuerst) */
export async function list(ctx: IntakeCtx, opts: { state?: IntakeState; cursor?: string; limit?: number }): Promise<IntakePageDto> {
  const limit = Math.min(opts.limit ?? 50, 200);
  const visible = and(eq(intakeItem.projectId, ctx.projectId), intakeCondition(ctx.access, intakeItem.areaId, intakeItem.assigneeId));
  let after: SQL | undefined;
  if (opts.cursor) {
    const [at, id] = opts.cursor.split('|');
    const d = new Date(at ?? '');
    if (!Number.isNaN(d.getTime()) && id) after = or(lt(intakeItem.receivedAt, d), and(eq(intakeItem.receivedAt, d), lt(intakeItem.id, id)));
  }
  const rows = await db
    .select(itemColumns(ctx.access))
    .from(intakeItem)
    .leftJoin(intakeForm, eq(intakeForm.id, intakeItem.formId))
    .where(and(visible, opts.state ? eq(intakeItem.state, opts.state) : sql`${intakeItem.state} <> 'spam'`, after))
    .orderBy(desc(intakeItem.receivedAt), desc(intakeItem.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const countRows = await db.select({ state: intakeItem.state, n: sql<number>`count(*)::int` }).from(intakeItem).where(visible).groupBy(intakeItem.state);
  const counts = Object.fromEntries(INTAKE_STATES.map((s) => [s, 0])) as Record<IntakeState, number>;
  for (const r of countRows) counts[r.state] = r.n;
  const last = page.at(-1);
  return { items: page.map(toDto), counts, next: rows.length > limit && last ? `${last.i.receivedAt.toISOString()}|${last.i.id}` : null };
}

export async function detail(ctx: IntakeCtx, id: string): Promise<IntakeDetailDto> {
  const item = await itemDto(db, ctx, id);
  if (!item) throw notFound();
  const messages = await db.select().from(intakeMessage).where(eq(intakeMessage.itemId, id)).orderBy(asc(intakeMessage.createdAt), asc(intakeMessage.id));
  const files = await db.select({ id: schema.intakeAttachment.id, messageId: schema.intakeAttachment.messageId, name: schema.intakeAttachment.name, size: schema.intakeAttachment.size, mime: schema.intakeAttachment.mime }).from(schema.intakeAttachment).where(eq(schema.intakeAttachment.itemId, id)).orderBy(asc(schema.intakeAttachment.createdAt));
  const byMessage = new Map<string, { id: string; name: string; size: number; mime: string }[]>();
  for (const f of files) byMessage.set(f.messageId, [...(byMessage.get(f.messageId) ?? []), { id: f.id, name: f.name, size: f.size, mime: f.mime }]);
  // W2: Verlauf aus den Ereignissen des Vorgangs (keine eigene Protokolltabelle); keine Titel verknüpfter Inhalte
  const ev = await db
    .select({ at: schema.event.createdAt, actorId: schema.event.actorId, meta: schema.event.meta })
    .from(schema.event)
    .where(and(eq(schema.event.scopeId, ctx.projectId), eq(schema.event.type, 'intake.changed'), eq(schema.event.entityId, id), sql`${schema.event.meta} ? 'kind'`))
    .orderBy(asc(schema.event.id))
    .limit(200);
  const history = ev.map((e) => {
    const m = (e.meta ?? {}) as Record<string, unknown>;
    const pick = (k: string) => (typeof m[k] === 'string' ? (m[k] as string) : undefined);
    return { at: e.at.toISOString(), actorId: e.actorId, kind: String(m.kind).replace(/^intake\./, ''), ...(pick('from') ? { from: pick('from') } : {}), ...(pick('to') ? { to: pick('to') } : {}), ...(pick('assigneeId') ? { assigneeId: pick('assigneeId') } : {}), ...(pick('source') ? { source: pick('source') } : {}), ...(pick('toKind') ? { toKind: pick('toKind') } : {}) };
  });
  return { item, messages: messages.map((m) => ({ ...toMessage(m), ...(byMessage.has(m.id) ? { attachments: byMessage.get(m.id) } : {}) })), canReply: (!!item.senderEmail && (mailEnabled() || process.env.WERFT_MAIL_CAPTURE === '1')) || item.source === 'form', statusPage: item.source === 'form', history };
}

async function lockItem(tx: Tx, ctx: IntakeCtx, id: string) {
  const [row] = await tx
    .select()
    .from(intakeItem)
    .where(and(eq(intakeItem.id, id), eq(intakeItem.projectId, ctx.projectId)))
    .for('update');
  // ADR 0113: „nur zugewiesene Vorgänge“ – fremde Vorgänge gibt es für diese Person nicht
  if (!row || !ctxSees(ctx, row.areaId) || (ctx.access.intakeOwner && row.assigneeId !== ctx.access.intakeOwner)) throw notFound('Diesen Vorgang gibt es nicht mehr.');
  return row;
}

async function emitItem(tx: Tx, ctx: { workspaceId: string; projectId: string; actor?: { id: string } | null }, opId: string | null, row: { id: string; areaId: string | null }, meta?: Record<string, unknown>) {
  await emitEvent(tx, {
    scope: scopeOf(ctx.projectId),
    workspaceId: ctx.workspaceId,
    type: 'intake.changed',
    actorId: ctx.actor?.id ?? null,
    opId,
    entityId: row.id,
    payload: { id: row.id },
    area: row.areaId,
    ...(meta ? { meta } : {}),
  });
}

/** Bereich beim Anlegen/Ändern: muss es geben und die Person sehen */
async function checkArea(tx: Tx, ctx: IntakeCtx, areaId: string | null | undefined) {
  if (!areaId) { if (!ctxSees(ctx, null)) throw unprocessable('Diesen Bereich gibt es nicht mehr.'); return null; }
  const at = await areaOf(tx, 'area', areaId);
  if (!at || at.projectId !== ctx.projectId || !ctxSees(ctx, areaId)) throw unprocessable('Diesen Bereich gibt es nicht mehr.', { areaId: ['unbekannt'] });
  return areaId;
}

/** Manuell erfassen (Telefonnotiz, weitergeleitete Anfrage) */
export async function create(ctx: IntakeCtx, input: { opId: string; id: string; subject: string; body?: string; areaId?: string | null; senderName?: string | null; senderEmail?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<IntakeItemDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'intake.create', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    const areaId = await checkArea(tx, ctx, input.areaId);
    const [dup] = await tx.select({ id: intakeItem.id }).from(intakeItem).where(eq(intakeItem.id, input.id));
    if (dup) throw idTaken();
    // ADR 0113: wer nur zugewiesene Vorgänge sieht, wird beim Erfassen selbst zuständig (sonst verschwände der Vorgang)
    const row = { id: input.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, areaId, source: 'manual' as const, subject: input.subject, senderName: input.senderName ?? null, senderEmail: input.senderEmail ?? null, receipt: newReceipt(), createdBy: ctx.actor.id, ...(ctx.access.intakeOwner ? { assigneeId: ctx.access.intakeOwner } : {}) };
    await tx.insert(intakeItem).values(row);
    if (input.body) {
      await tx.insert(intakeMessage).values({ id: crypto.randomUUID(), workspaceId: ctx.workspaceId, projectId: ctx.projectId, itemId: input.id, direction: 'in', body: input.body, authorId: ctx.actor.id, fromName: row.senderName, fromEmail: row.senderEmail });
    }
    await emitItem(tx, ctx, opId, row, { kind: 'intake.created', title: input.subject });
    return (await itemDto(tx, ctx, input.id))!;
  });
}

/** Wer kann zuständig sein? Leitung und Mitglieder mit „Bearbeiten“, die den Bereich sehen */
export async function canTriage(tx: Q, projectId: string, userId: string, areaId: string | null) {
  const [m] = await tx.select({ role: projectMember.role }).from(projectMember).where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, userId)));
  if (!m || m.role === 'guest') return false;
  const a = await accessFor(tx, projectId, userId, m.role);
  return seesData(a, 'intake') && a.sees(areaId);
}

export async function update(
  ctx: IntakeCtx,
  id: string,
  input: { opId: string; expectedVersion: number; patch: { subject?: string; state?: IntakeState; assigneeId?: string | null; needsReply?: boolean; result?: string | null; areaId?: string | null; waitlisted?: boolean } },
) {
  const { opId, ...request } = input;
  return runOperation<IntakeItemDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'intake.update', request: { id, ...request } }, 200, async (tx) => {
    const row = await lockItem(tx, ctx, id);
    if (row.version !== input.expectedVersion) throw versionConflict(await itemDto(tx, ctx, id));
    const p = input.patch;
    const next: Partial<typeof intakeItem.$inferInsert> = { version: row.version + 1, updatedAt: new Date() };
    if (p.subject !== undefined) next.subject = p.subject;
    if (p.areaId !== undefined) next.areaId = await checkArea(tx, ctx, p.areaId);
    const areaId = next.areaId !== undefined ? next.areaId : row.areaId;
    if (p.areaId !== undefined || p.assigneeId !== undefined) {
      const assignee = p.assigneeId !== undefined ? p.assigneeId : row.assigneeId;
      if (assignee && !(await canTriage(tx, ctx.projectId, assignee, areaId))) throw unprocessable('Die zuständige Person hat im Zielbereich keinen Zugang zum Eingang. Bitte ändere die Zuständigkeit.');
    }
    if (p.assigneeId !== undefined) {
      if (p.assigneeId && !(await canTriage(tx, ctx.projectId, p.assigneeId, areaId))) throw unprocessable('Zuständig können nur Projektmitglieder sein, die den Eingang bearbeiten dürfen.', { assigneeId: ['kein Zugang'] });
      next.assigneeId = p.assigneeId;
    }
    if (p.needsReply !== undefined) next.needsReply = p.needsReply;
    // 0.311: waiting list – only form items; moving up may exceed the quota on purpose (the lead decides)
    if (p.waitlisted !== undefined && p.waitlisted !== row.waitlisted) {
      if (row.source !== 'form') throw unprocessable('Eine Warteliste gibt es nur für Formular-Einreichungen.');
      next.waitlisted = p.waitlisted;
    }
    if (p.result !== undefined) next.result = p.result;
    if (p.state !== undefined && p.state !== row.state) {
      next.state = p.state;
      // Abschluss erledigt keine verknüpfte Aufgabe; Rückfragebedarf ist danach beantwortet
      if (p.state === 'closed' && p.needsReply === undefined) next.needsReply = false;
    }
    await tx.update(intakeItem).set(next).where(eq(intakeItem.id, id));
    const reopened = row.state === 'closed' && next.state && next.state !== 'closed';
    // W2: Verlauf im Vorgang – Zustand, Zuständigkeit, Rückfrage, Ergebnis (nur Kennungen, kein Inhalt)
    const assigned = next.assigneeId !== undefined && next.assigneeId !== row.assigneeId;
    const meta = next.waitlisted !== undefined && !next.state
      ? { kind: 'intake.waitlist', title: row.subject, to: next.waitlisted ? 'waitlist' : 'place' }
      : next.state
      ? { kind: reopened ? 'intake.reopened' : 'intake.state', title: row.subject, from: row.state, to: next.state, ...(assigned ? { assigneeId: next.assigneeId } : {}) }
      : assigned
        ? { kind: 'intake.assigned', title: row.subject, assigneeId: next.assigneeId }
        : p.areaId !== undefined && next.areaId !== row.areaId
          ? { kind: 'intake.moved', title: row.subject }
          : undefined;
    if (areaId !== row.areaId) { await retagEvents(tx, ctx.projectId, [id], areaId, true); await emitAccessChanged(tx, ctx, opId); }
    await emitItem(tx, ctx, opId, { id, areaId: areaId ?? null }, meta);
    if (next.assigneeId && next.assigneeId !== row.assigneeId) {
      await notify(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId: null, intakeId: id, kind: 'intake_assigned', actorId: ctx.actor.id, title: next.subject ?? row.subject, userIds: [next.assigneeId] });
    }
    // ADR 0113: wer einen eigenen Vorgang abgibt, bekommt die Antwort noch einmal – danach ist er für ihn verborgen
    return (await itemDto(tx, ctx, id)) ?? (await itemDto(tx, { ...ctx, access: { ...ctx.access, intakeOwner: undefined } }, id))!;
  });
}

export const intakeMessageId = (messageId: string) => `<intake.${messageId}@${new URL(config.publicUrl).hostname}>`;

/** Interne Notiz oder ausgehende Antwort (an die Absenderadresse, über die dauerhafte Ausgangswarteschlange) */
export async function addMessage(ctx: IntakeCtx, itemId: string, input: { opId: string; id: string; direction: 'internal' | 'out'; body: string }) {
  const { opId, ...request } = input;
  return runOperation<IntakeMessageDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'intake.message', request: { itemId, ...request } }, 201, async (tx) => {
    const row = await lockItem(tx, ctx, itemId);
    const [dup] = await tx.select({ id: intakeMessage.id }).from(intakeMessage).where(eq(intakeMessage.id, input.id));
    if (dup) throw idTaken();
    const out = input.direction === 'out';
    // ADR 0099: Formular-Vorgänge haben eine Statusseite – dort erscheint die Antwort auch ohne Mailadresse
    if (out && !row.senderEmail && row.source !== 'form') throw unprocessable('Für diesen Vorgang ist keine Absenderadresse bekannt.');
    const byMail = out && !!row.senderEmail;
    const mailId = byMail ? intakeMessageId(input.id) : null;
    await tx.insert(intakeMessage).values({
      id: input.id,
      workspaceId: ctx.workspaceId,
      projectId: ctx.projectId,
      itemId,
      direction: input.direction,
      body: input.body,
      authorId: ctx.actor.id,
      fromName: ctx.actor.name,
      toEmail: byMail ? row.senderEmail : null,
      mailId,
      delivery: byMail ? 'queued' : null,
    });
    if (byMail) {
      // Thread: auf die letzte eingehende Mail antworten (falls vorhanden)
      const refs = (await tx.select({ mailId: intakeMessage.mailId }).from(intakeMessage).where(and(eq(intakeMessage.itemId, itemId), sql`${intakeMessage.mailId} is not null`)).orderBy(asc(intakeMessage.createdAt))).map((r) => r.mailId!);
      const lastIn = refs.filter((r) => r !== mailId).at(-1);
      const subject = `Re: ${row.subject} [${row.receipt}]`;
      // ADR 0300: Zeile im Versandprotokoll in derselben Transaktion
      const deliveryId = await logMail(tx, { to: row.senderEmail!, subject, lines: [], log: { kind: 'intake-reply', workspaceId: ctx.workspaceId, projectId: ctx.projectId, actorId: ctx.actor.id } });
      await enqueueJob(tx, 'intake.reply', { messageId: input.id, deliveryId, to: row.senderEmail, subject, body: input.body, mailId, inReplyTo: lastIn ?? null, references: refs.filter((r) => r !== mailId), ...(row.source === 'form' ? { status: `${config.publicUrl}/stand/${statusToken(row.id)}` } : {}) });
      queueMicrotask(kickJobWorker);
    }
    if (out) {
      await tx.update(intakeItem).set({ needsReply: false, updatedAt: new Date(), version: row.version + 1, ...(row.state === 'new' ? { state: 'clarify' as const } : {}) }).where(eq(intakeItem.id, itemId));
    } else {
      await tx.update(intakeItem).set({ updatedAt: new Date(), version: row.version + 1 }).where(eq(intakeItem.id, itemId));
    }
    await emitItem(tx, ctx, opId, row, out ? { kind: 'intake.replied', title: row.subject } : undefined);
    const [m] = await tx.select().from(intakeMessage).where(eq(intakeMessage.id, input.id));
    return toMessage(m!);
  });
}

/** Mailadresse, an die Antworten zurückkommen (Mail-Eingang, G04) – registriert vom Mailadapter */
let replyAddressOf: (projectId: string) => Promise<string | null> = async () => null;
export function setReplyAddress(fn: typeof replyAddressOf) {
  replyAddressOf = fn;
}

registerJob('intake.reply', async (payload) => {
  const p = payload as { messageId: string; to: string; subject: string; body: string; mailId: string; inReplyTo: string | null; references: string[]; status?: string; actorId?: string; deliveryId?: number };
  const [m] = await db.select({ delivery: intakeMessage.delivery, projectId: intakeMessage.projectId }).from(intakeMessage).where(eq(intakeMessage.id, p.messageId));
  if (!m || m.delivery === 'sent') return;
  const replyTo = await replyAddressOf(m.projectId);
  const mail: Mail = { to: p.to, subject: p.subject, lines: [...p.body.split(/\n{2,}/), ...(p.status ? [`Stand und Rückfragen: ${p.status}`] : [])], messageId: p.mailId, ...(p.inReplyTo ? { inReplyTo: p.inReplyTo } : {}), references: p.references, ...(replyTo ? { replyTo } : {}), log: { kind: 'intake-reply', projectId: m.projectId, ...(p.actorId ? { actorId: p.actorId } : {}) } };
  // ADR 0300: die Zeile entstand beim Einreihen (ältere Aufträge ohne Zeile bekommen jetzt eine)
  await deliverLogged({ ...mail, deliveryId: p.deliveryId ?? (await logMail(db, mail)) });
  await db.update(intakeMessage).set({ delivery: 'sent' }).where(eq(intakeMessage.id, p.messageId));
});

/** Aufgaben, die schon aus dem Vorgang entstanden sind (für die Doppelschutz-Rückfrage) */
async function derivedTasks(q: Q, ctx: IntakeCtx, itemId: string) {
  const links = await q
    .select({ aKind: contentLink.aKind, aId: contentLink.aId, bKind: contentLink.bKind, bId: contentLink.bId, origin: contentLink.origin })
    .from(contentLink)
    .where(and(eq(contentLink.projectId, ctx.projectId), or(and(eq(contentLink.aKind, 'intake'), eq(contentLink.aId, itemId)), and(eq(contentLink.bKind, 'intake'), eq(contentLink.bId, itemId)))));
  const ids = links.filter((l) => l.origin && (l.aKind === 'intake' ? l.origin === 'a' && l.bKind === 'task' : l.origin === 'b' && l.aKind === 'task')).map((l) => (l.aKind === 'task' ? l.aId : l.bId));
  if (!ids.length) return [];
  const rows = await q.select({ id: task.id, title: task.title, areaId: task.areaId }).from(task).where(and(inArray(task.id, ids), sql`${task.archivedAt} is null`));
  return rows.filter((t) => seesTask(ctx.access, t)).map((t) => ({ id: t.id, title: t.title }));
}

/**
 * 0.131 (Nachprüfung 0.130.2 R03): Wer sähe die abgeleitete Aufgabe, ist aber vom Fall bewusst ausgeschlossen?
 * Das sind Mitglieder mit Eingangszugang, deren Profil auf zugewiesene Vorgänge begrenzt ist (`intakeOwner`) und denen
 * dieser Fall nicht gehört – der Bereich allein drückt diesen kleineren Kreis nicht aus. Ohne ausdrückliche Freigabe
 * entsteht die Aufgabe dann nicht (409 `wider_audience` mit den Namen).
 */
async function excludedReaders(tx: Tx, projectId: string, item: { areaId: string | null; assigneeId: string | null }, t: { id: string; areaId: string | null }) {
  const members = await tx.select({ userId: schema.projectMember.userId, role: schema.projectMember.role, name: schema.user.name }).from(schema.projectMember).innerJoin(schema.user, eq(schema.user.id, schema.projectMember.userId)).where(eq(schema.projectMember.projectId, projectId));
  const out: { userId: string; name: string }[] = [];
  for (const m of members) {
    if (m.role === 'guest') continue;
    const a = await accessFor(tx, projectId, m.userId, m.role);
    if (!a.intakeOwner || !seesData(a, 'intake') || seesIntakeItem(a, item)) continue;
    if (seesTask(a, t)) out.push({ userId: m.userId, name: m.name });
  }
  return out;
}

export async function guardCaseAudience(tx: Tx, projectId: string, item: { areaId: string | null; assigneeId: string | null }, t: { id: string; areaId: string | null }, allowWider: boolean) {
  const extra = await excludedReaders(tx, projectId, item, t);
  if (extra.length && !allowWider)
    throw new AppError(409, 'wider_audience', `Die Aufgabe wäre für ${extra.length === 1 ? 'eine Person' : `${extra.length} Personen`} sichtbar, die diesen Vorgang nicht sehen. Wähle eine Liste in einem Bereich nur für Beteiligte – oder gib sie ausdrücklich frei.`, { current: { people: extra.map((x) => x.name) } });
}

/** Aufgabe ableiten: Aufgabe + Herkunft atomar; ein zweites Ableiten fragt nach (409 mit der vorhandenen Arbeit) */
export async function toTask(ctx: IntakeCtx, itemId: string, input: { opId: string; title: string; description?: string | null; listId?: string; again?: boolean; safeList?: boolean; allowWider?: boolean; carry?: boolean }) {
  const { opId, ...request } = input;
  return runOperation<TaskDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'intake.task', request: { itemId, ...request } }, 201, async (tx) => {
    const row = await lockItem(tx, ctx, itemId);
    if (!input.again) {
      const existing = await derivedTasks(tx, ctx, itemId);
      if (existing.length) throw alreadyDerived(existing);
    }
    // ADR 0305: answers of fields mapped to task fields come along (anything that does not fit is left out)
    const carried = input.carry === false ? null : await carriedFromForm(tx, ctx, row);
    let t = await insertTask(tx, ctx, opId, { origin: 'intake', title: input.title, ...(input.listId ? { listId: input.listId } : {}), description: input.description ?? null, ...(carried?.base ?? {}) }, { areaId: row.areaId, createList: !!input.safeList });
    if (carried) {
      const set = await customValues(tx, ctx, carried.custom, t.listId);
      if (Object.keys(set).length) t = await setFieldValuesTx(tx, ctx, opId, t.id, set);
    }
    const [ta] = await tx.select({ areaId: task.areaId }).from(task).where(eq(task.id, t.id));
    await guardCaseAudience(tx, ctx.projectId, row, { id: t.id, areaId: ta?.areaId ?? null }, !!input.allowWider);
    await addLinkTx(tx, ctx, opId, { kind: 'intake', id: itemId }, { kind: 'task', id: t.id }, [row.areaId, ta?.areaId ?? null], true);
    const state = row.state === 'new' || row.state === 'clarify' ? 'assigned' : row.state;
    await tx.update(intakeItem).set({ state, updatedAt: new Date(), version: row.version + 1 }).where(eq(intakeItem.id, itemId));
    await emitItem(tx, ctx, opId, row, { kind: 'intake.task', title: row.subject, taskId: t.id, taskTitle: t.title });
    return t;
  });
}

/**
 * ADR 0315: several tasks from one item in one operation (AI suggestions after preview) – like `toTask`: in the item's
 * area, linked as derived work, „Neu/In Klärung“ → „Zugeordnet“, one history entry per task, audience guard (R03).
 * Suggested people who do not see the area are left out (counted), never an error; form answers are not carried.
 */
export async function toTasks(ctx: IntakeCtx, itemId: string, input: { opId: string; tasks: { title: string; description?: string | null; dueDate?: string | null; assigneeIds?: string[] }[]; safeList?: boolean; allowWider?: boolean }) {
  const { opId, ...request } = input;
  return runOperation<IntakeTasksResult>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'intake.tasks', request: { itemId, ...request } }, 201, async (tx) => {
    const row = await lockItem(tx, ctx, itemId);
    const items: TaskDto[] = [];
    let unassigned = 0;
    for (const x of input.tasks) {
      const wanted = [...new Set(x.assigneeIds ?? [])];
      const ok = await assignableIn(tx, ctx.projectId, wanted, row.areaId);
      unassigned += wanted.length - ok.length;
      const t = await insertTask(tx, ctx, opId, { origin: 'intake', title: x.title, description: x.description ?? null, ...(x.dueDate ? { dueDate: x.dueDate } : {}), ...(ok.length ? { assigneeIds: ok } : {}) }, { areaId: row.areaId, createList: !!input.safeList });
      const [ta] = await tx.select({ areaId: task.areaId }).from(task).where(eq(task.id, t.id));
      await guardCaseAudience(tx, ctx.projectId, row, { id: t.id, areaId: ta?.areaId ?? null }, !!input.allowWider);
      await addLinkTx(tx, ctx, opId, { kind: 'intake', id: itemId }, { kind: 'task', id: t.id }, [row.areaId, ta?.areaId ?? null], true);
      await emitItem(tx, ctx, opId, row, { kind: 'intake.task', title: row.subject, taskId: t.id, taskTitle: t.title });
      items.push(t);
    }
    const state = row.state === 'new' || row.state === 'clarify' ? 'assigned' : row.state;
    await tx.update(intakeItem).set({ state, updatedAt: new Date(), version: row.version + 1 }).where(eq(intakeItem.id, itemId));
    return { items, unassigned };
  });
}

/** Bestehender Arbeit zuordnen oder lösen – „Zugeordnet“, kein Duplikat */
export async function setRelation(ctx: IntakeCtx, itemId: string, input: { opId: string; to: { kind: 'task' | 'topic'; id: string }; on: boolean }) {
  const { opId, ...request } = input;
  return runOperation<{ on: boolean }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'intake.relation', request: { itemId, ...request } }, 200, async (tx) => {
    const row = await lockItem(tx, ctx, itemId);
    const at = await areaOf(tx, input.to.kind, input.to.id);
    const visible = at && at.projectId === ctx.projectId && (input.to.kind === 'task' ? seesTask(ctx.access, { id: input.to.id, areaId: at.areaId }) : ctxSees(ctx, at.areaId));
    if (!visible) throw notFound();
    const from = { kind: 'intake' as const, id: itemId };
    if (input.on) {
      await addLinkTx(tx, ctx, opId, from, input.to, [row.areaId, at.areaId]);
      if (row.state === 'new' || row.state === 'clarify') await tx.update(intakeItem).set({ state: 'assigned', updatedAt: new Date(), version: row.version + 1 }).where(eq(intakeItem.id, itemId));
    } else {
      const [a, b] = keyOrder(from, input.to);
      await tx
        .delete(contentLink)
        .where(and(eq(contentLink.projectId, ctx.projectId), eq(contentLink.aKind, a.kind), eq(contentLink.aId, a.id), eq(contentLink.bKind, b.kind), eq(contentLink.bId, b.id)));
      await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'link.changed', actorId: ctx.actor.id, opId, entityId: input.to.id, payload: { kind: input.to.kind, id: input.to.id }, area: at.areaId, task: input.to.kind === 'task' ? input.to.id : null });
    }
    await emitItem(tx, ctx, opId, row, { kind: input.on ? 'intake.related' : 'intake.unrelated', title: row.subject, toKind: input.to.kind });
    return { on: input.on };
  });
}

/**
 * ADR 0080: Anmeldung aus einem Vorgang – in der Operation der Teilnahme: Absender lesen, Vorgang ↔ Termin verknüpfen,
 * „Neu“/„In Klärung“ → „Zugeordnet“, Verlauf „zugeordnet: Termin“.
 */
/** ADR 0100 (A09): Aufgabe aus einer Regel mit dem Vorgang verbinden – Herkunft, Zustand „Zugeordnet“, Verlauf */
export async function linkDerivedTaskTx(tx: Tx, ctx: IntakeCtx, opId: string, itemId: string, t: { id: string; title: string; areaId: string | null }) {
  const row = await lockItem(tx, ctx, itemId);
  // R03: Regeln geben nie still frei – ohne passenden Kreis bricht der Lauf mit Grund ab
  await guardCaseAudience(tx, ctx.projectId, row, t, false);
  await addLinkTx(tx, ctx, opId, { kind: 'intake', id: itemId }, { kind: 'task', id: t.id }, [row.areaId, t.areaId], true);
  if (row.state === 'new' || row.state === 'clarify') await tx.update(intakeItem).set({ state: 'assigned', updatedAt: new Date(), version: row.version + 1 }).where(eq(intakeItem.id, itemId));
  await emitItem(tx, ctx, opId, row, { kind: 'intake.task', title: row.subject, taskId: t.id, taskTitle: t.title });
}

export async function takeoverTx(tx: Tx, ctx: IntakeCtx, opId: string, itemId: string, event: { id: string; areaId: string | null }) {
  const row = await lockItem(tx, ctx, itemId);
  await addLinkTx(tx, ctx, opId, { kind: 'intake', id: itemId }, { kind: 'event', id: event.id }, [row.areaId, event.areaId]);
  if (row.state === 'new' || row.state === 'clarify') await tx.update(intakeItem).set({ state: 'assigned', updatedAt: new Date(), version: row.version + 1 }).where(eq(intakeItem.id, itemId));
  await emitItem(tx, ctx, opId, row, { kind: 'intake.related', title: row.subject, toKind: 'event' });
  return { senderName: row.senderName, senderEmail: row.senderEmail, subject: row.subject, areaId: row.areaId };
}

function keyOrder<A extends { kind: string; id: string }, B extends { kind: string; id: string }>(x: A, y: B): [A | B, A | B] {
  return `${x.kind}:${x.id}` < `${y.kind}:${y.id}` ? [x, y] : [y, x];
}

/** Übersicht: neue Vorgänge (sichtbar, im gewählten Bereich) – die Summe führt in den Filter „Neu“ */
export async function intakeAttention(projectId: string, access: Access, scope: AreaScope | undefined): Promise<number> {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(intakeItem)
    .where(and(eq(intakeItem.projectId, projectId), intakeCondition(access, intakeItem.areaId, intakeItem.assigneeId), scope !== undefined ? scopeCondition(scope, intakeItem.areaId) : undefined, eq(intakeItem.state, 'new')));
  return r?.n ?? 0;
}

/** Bereich aufgelöst: Vorgänge und Formulare eine Ebene nach oben (in der Operation des Bereichs) */
export async function reassignArea(tx: Tx, projectId: string, from: string, to: string | null) {
  await tx.update(intakeItem).set({ areaId: to, version: sql`${intakeItem.version} + 1` }).where(and(eq(intakeItem.projectId, projectId), eq(intakeItem.areaId, from)));
  await tx.update(intakeForm).set({ areaId: to, version: sql`${intakeForm.version} + 1` }).where(and(eq(intakeForm.projectId, projectId), eq(intakeForm.areaId, from)));
}

/** Leitung und Mitglieder mit „Bearbeiten“, die einen neuen Vorgang sehen – für den Hinweis „Neuer Vorgang“ */
export async function intakeLeads(tx: Tx, projectId: string): Promise<string[]> {
  return (await tx.select({ id: projectMember.userId }).from(projectMember).where(and(eq(projectMember.projectId, projectId), eq(projectMember.role, 'lead')))).map((r) => r.id);
}

export { stageOf };

/* ---------- Aufbewahrung (E5, ADR 0090) ---------- */

export async function retentionInfo(ctx: IntakeCtx): Promise<IntakeRetentionDto> {
  const [p] = await db.select({ settings: schema.project.settings }).from(schema.project).where(eq(schema.project.id, ctx.projectId));
  return { days: p?.settings?.intakeRetentionDays ?? null, canEdit: ctx.role === 'lead' };
}

/** Frist setzen – nur die Projektleitung */
export async function setRetention(ctx: IntakeCtx, input: { opId: string; days: number | null }) {
  return runOperation<IntakeRetentionDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'intake.retention', request: { projectId: ctx.projectId, days: input.days } }, 200, async (tx) => {
    if (ctx.role !== 'lead') throw forbidden('Die Aufbewahrung legt die Projektleitung fest.');
    const [row] = await tx.select().from(schema.project).where(eq(schema.project.id, ctx.projectId)).for('update');
    if (!row) throw notFound();
    await tx
      .update(schema.project)
      .set({ settings: { ...(row.settings ?? {}), intakeRetentionDays: input.days }, version: row.version + 1 })
      .where(eq(schema.project.id, row.id));
    return { days: input.days, canEdit: true };
  });
}

/**
 * Stündliches Aufräumen: abgeschlossene Vorgänge N Tage nach der letzten Änderung kürzen – Nachrichten, Anhänge (samt
 * Datei) und Absenderangaben entfernen; Betreff, Ergebnis, Quittung und Verknüpfungen bleiben (nachvollziehbar, was
 * daraus wurde). Spam wird nach derselben Frist ganz gelöscht. Offene Vorgänge bleiben unberührt.
 */
export async function purgeIntake(now = new Date()) {
  // ADR 0317: used form challenges are only needed until they expire
  await db.delete(schema.formChallengeUsed).where(lt(schema.formChallengeUsed.expiresAt, now));
  const projects = await db.select({ id: schema.project.id, workspaceId: schema.project.workspaceId, settings: schema.project.settings }).from(schema.project);
  let redacted = 0;
  let deleted = 0;
  for (const p of projects) {
    const days = p.settings?.intakeRetentionDays;
    if (!days) continue;
    const before = new Date(now.getTime() - days * 86_400_000);
    const closed = await db
      .select({ id: intakeItem.id, areaId: intakeItem.areaId })
      .from(intakeItem)
      .where(and(eq(intakeItem.projectId, p.id), eq(intakeItem.state, 'closed'), sql`${intakeItem.redactedAt} is null`, lt(intakeItem.updatedAt, before)));
    for (const it of closed) {
      const keys = (await db.select({ key: schema.intakeAttachment.storageKey }).from(schema.intakeAttachment).where(eq(schema.intakeAttachment.itemId, it.id))).map((x) => x.key);
      await db.transaction(async (tx) => {
        await tx.delete(intakeMessage).where(eq(intakeMessage.itemId, it.id)); // Anhänge per Fremdschlüssel mit
        await tx.update(intakeItem).set({ senderName: null, senderEmail: null, needsReply: false, redactedAt: now, version: sql`${intakeItem.version} + 1` }).where(eq(intakeItem.id, it.id));
        // ADR 0304: the original answers in the delivery receipt go too (the receipt row stays for duplicate detection)
        await tx.update(schema.intakeReceipt).set({ payload: null }).where(eq(schema.intakeReceipt.itemId, it.id));
        // 0.316: notification excerpts can hold the sender's name or address (mail intake)
        await tx.update(schema.notification).set({ excerpt: null }).where(eq(schema.notification.intakeId, it.id));
        await emitEvent(tx, { scope: { type: 'project', id: p.id }, workspaceId: p.workspaceId, type: 'intake.changed', actorId: null, opId: null, entityId: it.id, payload: { id: it.id, redacted: true }, area: it.areaId });
      });
      for (const k of keys) await files.remove(k).catch(() => {});
      redacted++;
    }
    const spam = await db
      .select({ id: intakeItem.id, areaId: intakeItem.areaId })
      .from(intakeItem)
      .where(and(eq(intakeItem.projectId, p.id), eq(intakeItem.state, 'spam'), lt(intakeItem.updatedAt, before)));
    for (const it of spam) {
      const keys = (await db.select({ key: schema.intakeAttachment.storageKey }).from(schema.intakeAttachment).where(eq(schema.intakeAttachment.itemId, it.id))).map((x) => x.key);
      await db.transaction(async (tx) => {
        await tx.delete(contentLink).where(and(eq(contentLink.projectId, p.id), sql`(${contentLink.aKind} = 'intake' and ${contentLink.aId} = ${it.id}) or (${contentLink.bKind} = 'intake' and ${contentLink.bId} = ${it.id})`));
        await tx.delete(intakeItem).where(eq(intakeItem.id, it.id));
        await emitEvent(tx, { scope: { type: 'project', id: p.id }, workspaceId: p.workspaceId, type: 'intake.changed', actorId: null, opId: null, entityId: it.id, payload: { id: it.id, removed: true }, area: it.areaId });
      });
      for (const k of keys) await files.remove(k).catch(() => {});
      deleted++;
    }
  }
  return { redacted, deleted };
}

export async function moveArea(ctx: IntakeCtx, id: string, input: { opId: string; expectedVersion: number; sourceAreaId: string | null; areaId: string | null; assigneeId?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<import('@werft/contracts').BusinessAreaMoveResult>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'intake.area-move', request: { id, ...request } }, 200, async tx => {
    const row = await lockItem(tx, ctx, id);
    if (row.version !== input.expectedVersion) throw versionConflict(await itemDto(tx, ctx, id));
    if (row.areaId !== input.sourceAreaId) throw unprocessable('Das Verschiebeziel hat sich geändert. Bitte wähle es erneut.');
    const areaId = await checkArea(tx, ctx, input.areaId);
    if (!ctxSees(ctx, areaId)) throw unprocessable('Diesen Bereich gibt es nicht mehr.');
    const assigneeId = input.assigneeId !== undefined ? input.assigneeId : row.assigneeId;
    if (assigneeId && !(await canTriage(tx, ctx.projectId, assigneeId, areaId))) throw unprocessable('Die zuständige Person hat im Zielbereich keinen Zugang zum Eingang. Bitte ändere die Zuständigkeit.');
    const [updated] = await tx.update(intakeItem).set({ areaId, assigneeId, version: row.version + 1, updatedAt: new Date() }).where(eq(intakeItem.id, id)).returning();
    const messages = await tx.select({ id: intakeMessage.id }).from(intakeMessage).where(and(eq(intakeMessage.projectId, ctx.projectId), eq(intakeMessage.itemId, id)));
    await retagEvents(tx, ctx.projectId, [id, ...messages.map(m => m.id)], areaId, true);
    await emitItem(tx, ctx, opId, { id, areaId }, { kind: 'intake.moved', title: row.subject });
    await emitAccessChanged(tx, ctx, opId);
    if (assigneeId && assigneeId !== row.assigneeId) await notify(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId: null, intakeId: id, kind: 'intake_assigned', actorId: ctx.actor.id, title: row.subject, userIds: [assigneeId] });
    return { items: [{ id, areaId, version: updated!.version }] };
  });
}

/* ---------- ADR 0305: form answers into task fields ---------- */

const PRIORITY_NAMES: Record<string, Priority> = { '1': 1, dringend: 1, urgent: 1, '2': 2, hoch: 2, high: 2, '3': 3, mittel: 3, medium: 3, normal: 3, '4': 4, niedrig: 4, low: 4 };

type Carried = { base: { dueDate?: string; priority?: Priority; labelIds?: string[] }; custom: { fieldId: string; kind: FormField['kind']; value: FormAnswer }[] };

/**
 * Values for the new task from the item's original form answers: mappings of the form as it is now (by field key),
 * falling back to the fields stored with the submission. Unknown labels, unknown priority words and implausible days
 * are skipped – carrying over never blocks creating the task.
 */
export async function carriedFromForm(tx: Tx, ctx: Pick<IntakeCtx, 'projectId'>, row: { id: string; formId: string | null }): Promise<Carried | null> {
  if (!row.formId) return null;
  const [rc] = await tx
    .select({ payload: schema.intakeReceipt.payload })
    .from(schema.intakeReceipt)
    .where(and(eq(schema.intakeReceipt.itemId, row.id), sql`${schema.intakeReceipt.externalId} like 's:%'`))
    .limit(1);
  const saved = rc?.payload as { fields?: FormField[]; answers?: Record<string, FormAnswer> } | null | undefined;
  if (!saved?.answers) return null;
  const [form] = await tx.select({ fields: intakeForm.fields }).from(intakeForm).where(eq(intakeForm.id, row.formId));
  const fields = ((form?.fields as FormField[] | undefined) ?? saved.fields ?? []).filter((f) => f.task);
  const out: Carried = { base: {}, custom: [] };
  for (const f of fields) {
    const v = saved.answers[f.key];
    if (v === undefined || v === '' || (Array.isArray(v) && !v.length)) continue;
    if (f.task === 'due' && typeof v === 'string' && DAY_PATTERN.test(v) && isPlausibleDay(v)) out.base.dueDate = v;
    else if (f.task === 'priority' && typeof v === 'string') {
      const p = PRIORITY_NAMES[v.trim().toLowerCase()];
      if (p) out.base.priority = p;
    } else if (f.task === 'labels') {
      const names = (Array.isArray(v) ? v : typeof v === 'string' ? [v] : []).map((x) => x.trim().toLowerCase());
      if (!names.length) continue;
      const known = await tx.select({ id: schema.label.id, name: schema.label.name }).from(schema.label).where(eq(schema.label.projectId, ctx.projectId));
      const ids = known.filter((l) => names.includes(l.name.trim().toLowerCase())).map((l) => l.id);
      if (ids.length) out.base.labelIds = [...new Set(ids)].slice(0, 20);
    } else if (f.task?.startsWith('field:')) out.custom.push({ fieldId: f.task.slice(6), kind: f.kind, value: v });
  }
  return out;
}

/** Custom field values that fit the field's kind and the task's list; everything else is left out */
export async function customValues(tx: Tx, ctx: Pick<IntakeCtx, 'projectId'>, wanted: Carried['custom'], listId: string) {
  if (!wanted.length) return {};
  const defs = new Map((await customFieldsOf(tx, ctx.projectId)).map((f) => [f.id, f]));
  const set: Record<string, string | number | boolean> = {};
  for (const w of wanted) {
    const f = defs.get(w.fieldId);
    if (!f || (f.listIds && !f.listIds.includes(listId))) continue;
    const v = w.value;
    if (f.kind === 'text' && typeof v === 'string' && v.trim()) set[f.id] = v.trim().slice(0, 2000);
    else if (f.kind === 'number' && typeof v === 'string' && Number.isFinite(Number(v)) && Math.abs(Number(v)) < 1e12) set[f.id] = Number(v);
    else if (f.kind === 'date' && typeof v === 'string' && DAY_PATTERN.test(v) && isPlausibleDay(v)) set[f.id] = v;
    else if (f.kind === 'select' && typeof v === 'string') {
      const o = f.options.find((x) => x.name.trim().toLowerCase() === v.trim().toLowerCase());
      if (o) set[f.id] = o.id;
    } else if (f.kind === 'checkbox' && v === true) set[f.id] = true;
  }
  return set;
}
