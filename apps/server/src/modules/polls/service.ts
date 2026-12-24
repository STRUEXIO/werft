import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { POLL_LINK_VOTES_MAX, type EventWhen, type PollAnswer, type PollDto, type PollKind, type PollOptionInput, type PollsDto, type PollState, type PublicPollDto, type PublicPollMineDto, type PublicPollVoteResultDto } from '@werft/contracts';
import { todayIn } from '@werft/domain';
import { config } from '../../app/config.js';
import { AppError, forbidden, idTaken, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { publicBrand } from '../administration/publicBrand.js';
import { policyAllows, requirePolicy } from '../policies/rules.js';
import { getProject, projectSettings } from '../projects/repository.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { areaCondition, areaOf, ctxSees, seesIntake, seesTool, type Access } from '../access/service.js';
import { touchActivity } from '../projects/repository.js';
import { insertEventTx } from '../schedule/service.js';
import type { ProjectCtx } from '../tasks/service.js';
import { calendarOf } from '../workspaces/calendar.js';

/**
 * Abstimmungen und Terminfindung (ADR 0307). Sehen und abstimmen: alle, die das Werkzeug und den Bereich sehen (Gäste
 * nach Freigabe des Werkzeugs). Anlegen: Leitung und Mitglieder mit „Bearbeiten“. Ändern, schließen, wieder öffnen,
 * löschen: anlegende Person und Leitung. `hideVotes`: Antworten und Zähler anderer erst nach dem Schließen – außer für
 * die, die verwalten. Nach Ablauf der Frist oder nach dem Schließen nimmt die Abstimmung keine Antworten mehr an.
 */
export type PollsCtx = ProjectCtx & { role: string; access: Access };
type Q = Tx | typeof db;
const { poll, pollOption, pollVote, pollLinkVote } = schema;
type Poll = typeof poll.$inferSelect;

const manages = (ctx: PollsCtx, p: Pick<Poll, 'createdBy'>) => ctx.role === 'lead' || (!ctx.access?.guest && p.createdBy === ctx.actor.id);
function requireCreate(ctx: PollsCtx) {
  if (!seesIntake(ctx.access)) throw forbidden('Abstimmungen legen Leitung und Mitglieder mit „Bearbeiten“ an.');
}

async function checkArea(tx: Tx, ctx: PollsCtx, areaId: string | null | undefined) {
  if (!areaId) return null;
  const at = await areaOf(tx, 'area', areaId);
  if (!at || at.projectId !== ctx.projectId || !ctxSees(ctx, areaId)) throw unprocessable('Diesen Bereich gibt es nicht mehr.', { areaId: ['unbekannt'] });
  return areaId;
}

/** Vorschläge passend zur Art; Termine ohne Serie, Texte gekürzt */
function cleanOptions(kind: PollKind, options: PollOptionInput[]) {
  return options.map((o, i) => {
    if (kind === 'dates') {
      if (!o.when) throw unprocessable('Jeder Vorschlag braucht einen Termin.', { options: ['Termin fehlt'] });
      return { id: o.id, position: i, label: o.label?.trim() || null, when: o.when as EventWhen };
    }
    if (!o.label?.trim()) throw unprocessable('Jeder Vorschlag braucht einen Text.', { options: ['Text fehlt'] });
    return { id: o.id, position: i, label: o.label.trim(), when: null };
  });
}

async function lockPoll(tx: Tx, ctx: PollsCtx, id: string) {
  const [p] = await tx.select().from(poll).where(and(eq(poll.id, id), eq(poll.projectId, ctx.projectId))).for('update');
  if (!p || !ctxSees(ctx, p.areaId)) throw notFound('Diese Abstimmung gibt es nicht mehr.');
  return p;
}

async function today(workspaceId: string) {
  return todayIn((await calendarOf(workspaceId)).zone);
}
const open = (p: Poll, day: string) => p.state === 'open' && (!p.deadline || day <= p.deadline);

async function dtos(q: Q, ctx: PollsCtx, rows: Poll[]): Promise<PollDto[]> {
  if (!rows.length) return [];
  const ids = rows.map((p) => p.id);
  const opts = await q.select().from(pollOption).where(inArray(pollOption.pollId, ids)).orderBy(asc(pollOption.position));
  const accountVotes = await q.select().from(pollVote).where(inArray(pollVote.pollId, ids)).orderBy(asc(pollVote.updatedAt));
  const linkVotes = await q.select().from(pollLinkVote).where(inArray(pollLinkVote.pollId, ids)).orderBy(asc(pollLinkVote.createdAt));
  // ADR 0308: Antworten über den Link zählen wie alle anderen; sie tragen einen frei gewählten Namen statt eines Kontos
  const votes = [
    ...accountVotes.map((v) => ({ pollId: v.pollId, userId: v.userId as string | null, key: v.userId, name: undefined as string | undefined, answers: v.answers, comment: v.comment, updatedAt: v.updatedAt })),
    ...linkVotes.map((v) => ({ pollId: v.pollId, userId: null as string | null, key: `link:${v.id}`, name: v.name, answers: v.answers, comment: v.comment, updatedAt: v.updatedAt })),
  ];
  const day = await today(ctx.workspaceId);
  return rows.map((p) => {
    const mineRow = votes.find((v) => v.pollId === p.id && v.userId === ctx.actor.id);
    const all = votes.filter((v) => v.pollId === p.id);
    const manage = manages(ctx, p);
    const visible = !p.hideVotes || p.state === 'closed' || manage;
    const voteDto = (v: (typeof votes)[number]) => ({ userId: v.userId, key: v.key, ...(v.name ? { name: v.name } : {}), answers: v.answers, comment: v.comment, updatedAt: v.updatedAt.toISOString() });
    const count = (optionId: string, a: PollAnswer) => (visible ? all.filter((v) => v.answers[optionId] === a).length : null);
    return {
      id: p.id,
      projectId: p.projectId,
      areaId: p.areaId,
      kind: p.kind as PollKind,
      title: p.title,
      description: p.description,
      multiple: p.multiple,
      allowMaybe: p.allowMaybe,
      hideVotes: p.hideVotes,
      deadline: p.deadline,
      state: p.state as PollState,
      resultOptionId: p.resultOptionId,
      eventId: p.eventId,
      createdBy: p.createdBy,
      createdAt: p.createdAt.toISOString(),
      closedAt: p.closedAt?.toISOString() ?? null,
      version: p.version,
      options: opts.filter((o) => o.pollId === p.id).map((o) => ({ id: o.id, label: o.label, when: o.when ?? null, yes: count(o.id, 'yes'), maybe: count(o.id, 'maybe'), no: count(o.id, 'no') })),
      votes: visible ? all.map(voteDto) : [],
      mine: mineRow ? voteDto(mineRow) : null,
      voters: all.length,
      manage,
      canVote: open(p, day) && seesTool(ctx.access, 'polls'),
      link: manage && p.linkToken ? `/abstimmung/${p.linkToken}` : null,
    };
  });
}

async function emit(tx: Tx, ctx: PollsCtx, opId: string, p: Pick<Poll, 'id' | 'areaId' | 'title'>, action?: 'poll-created' | 'poll-closed' | 'poll-reopened', excerpt?: string) {
  await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'poll.changed', actorId: ctx.actor.id, opId, entityId: p.id, payload: { id: p.id }, area: p.areaId, meta: action ? { action, title: p.title, ...(excerpt ? { excerpt } : {}) } : undefined });
  await touchActivity(tx, ctx.projectId);
}

export async function list(ctx: PollsCtx): Promise<PollsDto> {
  const rows = await db
    .select()
    .from(poll)
    .where(and(eq(poll.projectId, ctx.projectId), areaCondition(ctx.access, poll.areaId)))
    .orderBy(sql`case when ${poll.state} = 'open' then 0 else 1 end`, desc(poll.createdAt));
  return { items: await dtos(db, ctx, rows), canCreate: seesIntake(ctx.access) };
}

export async function detail(ctx: PollsCtx, id: string): Promise<PollDto> {
  const [p] = await db.select().from(poll).where(and(eq(poll.id, id), eq(poll.projectId, ctx.projectId)));
  if (!p || !ctxSees(ctx, p.areaId)) throw notFound('Diese Abstimmung gibt es nicht mehr.');
  return (await dtos(db, ctx, [p]))[0]!;
}

export async function create(ctx: PollsCtx, input: { opId: string; id: string; kind: PollKind; areaId?: string | null; title: string; description?: string | null; multiple: boolean; allowMaybe: boolean; hideVotes: boolean; deadline?: string | null; options: PollOptionInput[] }) {
  const { opId, ...request } = input;
  return runOperation<PollDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'poll.create', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    requireCreate(ctx);
    const areaId = await checkArea(tx, ctx, input.areaId);
    const [dup] = await tx.select({ id: poll.id }).from(poll).where(eq(poll.id, input.id));
    if (dup) throw idTaken();
    const options = cleanOptions(input.kind, input.options);
    const taken = await tx.select({ id: pollOption.id }).from(pollOption).where(inArray(pollOption.id, options.map((o) => o.id)));
    if (taken.length) throw idTaken();
    const [p] = await tx
      .insert(poll)
      .values({ id: input.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, areaId, kind: input.kind, title: input.title, description: input.description ?? null, multiple: input.kind === 'dates' ? true : input.multiple, allowMaybe: input.kind === 'dates' && input.allowMaybe, hideVotes: input.hideVotes, deadline: input.deadline ?? null, createdBy: ctx.actor.id })
      .returning();
    await tx.insert(pollOption).values(options.map((o) => ({ ...o, pollId: p!.id })));
    await emit(tx, ctx, opId, p!, 'poll-created');
    return (await dtos(tx, ctx, [p!]))[0]!;
  });
}

export async function update(ctx: PollsCtx, id: string, input: { opId: string; expectedVersion: number; patch: Partial<{ title: string; description: string | null; multiple: boolean; allowMaybe: boolean; hideVotes: boolean; deadline: string | null; options: PollOptionInput[] }> }) {
  const { opId, ...request } = input;
  return runOperation<PollDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'poll.update', request: { id, ...request } }, 200, async (tx) => {
    const p = await lockPoll(tx, ctx, id);
    if (!manages(ctx, p)) throw forbidden('Ändern dürfen die anlegende Person und die Projektleitung.');
    if (p.version !== input.expectedVersion) throw versionConflict((await dtos(tx, ctx, [p]))[0]);
    const { options: nextOptions, ...patch } = input.patch;
    if (p.kind === 'dates') {
      delete patch.multiple;
    } else delete patch.allowMaybe;
    if (nextOptions) {
      const options = cleanOptions(p.kind as PollKind, nextOptions);
      const current = await tx.select({ id: pollOption.id }).from(pollOption).where(eq(pollOption.pollId, p.id));
      const keep = new Set(current.map((o) => o.id));
      const fresh = options.filter((o) => !keep.has(o.id));
      if (fresh.length && (await tx.select({ id: pollOption.id }).from(pollOption).where(inArray(pollOption.id, fresh.map((o) => o.id)))).length) throw idTaken();
      const gone = current.map((o) => o.id).filter((x) => !options.some((o) => o.id === x));
      if (gone.length) {
        await tx.delete(pollOption).where(inArray(pollOption.id, gone));
        // Antworten auf entfallene Vorschläge entfernen
        for (const g of gone) await tx.update(pollVote).set({ answers: sql`${pollVote.answers} - ${g}::text` }).where(eq(pollVote.pollId, p.id));
      }
      for (const o of options)
        if (keep.has(o.id)) await tx.update(pollOption).set({ position: o.position, label: o.label, when: o.when }).where(eq(pollOption.id, o.id));
      if (fresh.length) await tx.insert(pollOption).values(fresh.map((o) => ({ ...o, pollId: p.id })));
    }
    // 0.308: a new deadline gets its own reminder
    const remind = patch.deadline !== undefined && patch.deadline !== p.deadline ? { remindedAt: null } : {};
    const [u] = await tx.update(poll).set({ ...patch, ...remind, version: p.version + 1, updatedAt: new Date() }).where(eq(poll.id, p.id)).returning();
    await emit(tx, ctx, opId, u!);
    return (await dtos(tx, ctx, [u!]))[0]!;
  });
}

/** Eigene Antwort setzen (ersetzt die vorige); leere Antwort = Antwort zurückziehen */
export async function vote(ctx: PollsCtx, id: string, input: { opId: string; answers: Record<string, PollAnswer>; comment?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<PollDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'poll.vote', request: { id, ...request } }, 200, async (tx) => {
    const p = await lockPoll(tx, ctx, id);
    if (!open(p, await today(ctx.workspaceId))) throw unprocessable(p.state === 'closed' ? 'Diese Abstimmung ist abgeschlossen.' : 'Die Frist für diese Abstimmung ist abgelaufen.');
    const answers = await cleanAnswers(tx, p, input.answers);
    const comment = input.comment?.trim() || null;
    if (!Object.keys(answers).length && !comment) await tx.delete(pollVote).where(and(eq(pollVote.pollId, p.id), eq(pollVote.userId, ctx.actor.id)));
    else
      await tx
        .insert(pollVote)
        .values({ pollId: p.id, userId: ctx.actor.id, answers, comment })
        .onConflictDoUpdate({ target: [pollVote.pollId, pollVote.userId], set: { answers, comment, updatedAt: new Date() } });
    await emit(tx, ctx, opId, p);
    return (await dtos(tx, ctx, [p]))[0]!;
  });
}

export async function close(ctx: PollsCtx, id: string, input: { opId: string; expectedVersion: number; resultOptionId: string | null; createEvent?: { id: string; title: string } | null }) {
  const { opId, ...request } = input;
  return runOperation<PollDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'poll.close', request: { id, ...request } }, 200, async (tx) => {
    const p = await lockPoll(tx, ctx, id);
    if (!manages(ctx, p)) throw forbidden('Schließen dürfen die anlegende Person und die Projektleitung.');
    if (p.version !== input.expectedVersion) throw versionConflict((await dtos(tx, ctx, [p]))[0]);
    if (p.state === 'closed') throw unprocessable('Diese Abstimmung ist schon abgeschlossen.');
    let result: typeof pollOption.$inferSelect | undefined;
    if (input.resultOptionId) {
      [result] = await tx.select().from(pollOption).where(and(eq(pollOption.id, input.resultOptionId), eq(pollOption.pollId, p.id)));
      if (!result) throw unprocessable('Diesen Vorschlag gibt es nicht mehr.', { resultOptionId: ['unbekannt'] });
    }
    let eventId: string | null = null;
    if (input.createEvent) {
      if (p.kind !== 'dates' || !result?.when) throw unprocessable('Einen Termin gibt es nur aus einem gewählten Terminvorschlag.');
      const [proj] = await tx.select({ settings: schema.project.settings }).from(schema.project).where(eq(schema.project.id, ctx.projectId));
      if (!(proj?.settings?.tools ?? []).includes('events') || !seesTool(ctx.access, 'events')) throw unprocessable('Das Werkzeug „Termine“ ist in diesem Projekt nicht zugeschaltet.');
      const [dup] = await tx.select({ id: schema.projectEvent.id }).from(schema.projectEvent).where(eq(schema.projectEvent.id, input.createEvent.id));
      if (dup) throw idTaken();
      const ev = await insertEventTx(tx, ctx, opId, { id: input.createEvent.id, title: input.createEvent.title, when: result.when, notes: p.description }, p.areaId);
      eventId = ev.id;
    }
    const [u] = await tx.update(poll).set({ state: 'closed', resultOptionId: result?.id ?? null, eventId, closedAt: new Date(), version: p.version + 1, updatedAt: new Date() }).where(eq(poll.id, p.id)).returning();
    await emit(tx, ctx, opId, u!, 'poll-closed', result ? (result.label ?? undefined) : undefined);
    return (await dtos(tx, ctx, [u!]))[0]!;
  });
}

/** Wieder öffnen: Ergebnis entfällt; ein angelegter Termin bleibt bestehen (eigener Inhalt) */
export async function reopen(ctx: PollsCtx, id: string, input: { opId: string; expectedVersion: number }) {
  const { opId, ...request } = input;
  return runOperation<PollDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'poll.reopen', request: { id, ...request } }, 200, async (tx) => {
    const p = await lockPoll(tx, ctx, id);
    if (!manages(ctx, p)) throw forbidden('Wieder öffnen dürfen die anlegende Person und die Projektleitung.');
    if (p.version !== input.expectedVersion) throw versionConflict((await dtos(tx, ctx, [p]))[0]);
    const [u] = await tx.update(poll).set({ state: 'open', resultOptionId: null, eventId: null, closedAt: null, version: p.version + 1, updatedAt: new Date() }).where(eq(poll.id, p.id)).returning();
    await emit(tx, ctx, opId, u!, 'poll-reopened');
    return (await dtos(tx, ctx, [u!]))[0]!;
  });
}

export async function remove(ctx: PollsCtx, id: string, opId: string) {
  return runOperation<{ id: string }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'poll.delete', request: { id } }, 200, async (tx) => {
    const p = await lockPoll(tx, ctx, id);
    if (!manages(ctx, p)) throw forbidden('Löschen dürfen die anlegende Person und die Projektleitung.');
    await tx.delete(poll).where(eq(poll.id, p.id));
    await emit(tx, ctx, opId, p);
    return { id: p.id };
  });
}

/** Antworten prüfen – gleich für Konten und den Link (ADR 0308) */
async function cleanAnswers(tx: Q, p: Poll, input: Record<string, PollAnswer>) {
  const optionIds = new Set((await tx.select({ id: pollOption.id }).from(pollOption).where(eq(pollOption.pollId, p.id))).map((o) => o.id));
  const answers: Record<string, PollAnswer> = {};
  for (const [k, v] of Object.entries(input)) {
    if (!optionIds.has(k)) throw unprocessable('Diesen Vorschlag gibt es nicht mehr – bitte neu laden.', { answers: ['unbekannt'] });
    if (v === 'maybe' && !p.allowMaybe) throw unprocessable('„Vielleicht“ ist bei dieser Abstimmung nicht vorgesehen.');
    if (p.kind === 'choice' && v !== 'yes') continue;
    answers[k] = v;
  }
  if (p.kind === 'choice' && !p.multiple && Object.keys(answers).length > 1) throw unprocessable('Bei dieser Abstimmung ist nur eine Antwort möglich.');
  return answers;
}

/* ---------- 0.301 (ADR 0308): abstimmen ohne Konto über einen Link ---------- */

const newToken = () => randomBytes(18).toString('base64url');
const hash = (secret: string) => createHash('sha256').update(secret).digest('hex');
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Link an/aus/neu – nur wer verwaltet, und nur wenn Freigabelinks erlaubt sind (Richtlinie `shareLinks`) */
export async function setLink(ctx: PollsCtx, id: string, input: { opId: string; expectedVersion: number; on: boolean; renew?: boolean }) {
  const { opId, ...request } = input;
  return runOperation<PollDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'poll.link', request: { id, ...request } }, 200, async (tx) => {
    const p = await lockPoll(tx, ctx, id);
    if (!manages(ctx, p)) throw forbidden('Den Abstimmungslink verwalten die anlegende Person und die Projektleitung.');
    if (p.version !== input.expectedVersion) throw versionConflict((await dtos(tx, ctx, [p]))[0]);
    if (input.on) await requirePolicy(ctx.workspaceId, 'shareLinks', tx);
    const linkToken = input.on ? (input.renew || !p.linkToken ? newToken() : p.linkToken) : null;
    const [u] = await tx.update(poll).set({ linkToken, version: p.version + 1, updatedAt: new Date() }).where(eq(poll.id, p.id)).returning();
    await emit(tx, ctx, opId, u!);
    return (await dtos(tx, ctx, [u!]))[0]!;
  });
}

/** Abstimmung hinter dem Link – sonst „nicht gefunden“ (auch wenn Link aus, Projekt archiviert/Vorlage/gesperrt oder Richtlinie aus) */
async function byLink(q: Q, token: string, lock = false) {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) throw notFound('Diese Abstimmung gibt es nicht (mehr).');
  const base = q.select().from(poll).where(eq(poll.linkToken, token));
  const [p] = lock ? await base.for('update') : await base;
  if (!p) throw notFound('Diese Abstimmung gibt es nicht (mehr).');
  const proj = await getProject(q, p.projectId);
  if (!proj || proj.archivedAt || projectSettings(proj).template || proj.settings?.externalLock || !(await policyAllows(p.workspaceId, 'shareLinks', q))) throw notFound('Diese Abstimmung gibt es nicht (mehr).');
  return p;
}

async function publicDto(q: Q, p: Poll): Promise<PublicPollDto> {
  const opts = await q.select().from(pollOption).where(eq(pollOption.pollId, p.id)).orderBy(asc(pollOption.position));
  const a = await q.select({ answers: pollVote.answers }).from(pollVote).where(eq(pollVote.pollId, p.id));
  const b = await q.select({ answers: pollLinkVote.answers }).from(pollLinkVote).where(eq(pollLinkVote.pollId, p.id));
  const all = [...a, ...b];
  const visible = !p.hideVotes || p.state === 'closed';
  const count = (o: string, x: PollAnswer) => (visible ? all.filter((v) => v.answers[o] === x).length : null);
  return {
    title: p.title,
    description: p.description,
    kind: p.kind as PollKind,
    multiple: p.multiple,
    allowMaybe: p.allowMaybe,
    deadline: p.deadline,
    state: p.state as PollState,
    resultOptionId: p.resultOptionId,
    options: opts.map((o) => ({ id: o.id, label: o.label, when: o.when ?? null, yes: count(o.id, 'yes'), maybe: count(o.id, 'maybe'), no: count(o.id, 'no') })),
    voters: all.length,
    canVote: open(p, await today(p.workspaceId)),
    instanceName: config.instanceName,
    brand: await publicBrand(p.projectId),
  };
}

export async function publicPoll(token: string) {
  return publicDto(db, await byLink(db, token));
}

async function ownVote(q: Q, p: Poll, voteId: string, secret: string) {
  const [v] = await q.select().from(pollLinkVote).where(and(eq(pollLinkVote.id, voteId), eq(pollLinkVote.pollId, p.id)));
  return v && same(v.secretHash, hash(secret)) ? v : null;
}
const mineOf = (v: typeof pollLinkVote.$inferSelect): PublicPollMineDto => ({ voteId: v.id, name: v.name, answers: v.answers, comment: v.comment });

/** Eigene Antwort wiederfinden (der Browser kennt id und Geheimnis) */
export async function publicMine(token: string, input: { voteId: string; secret: string }) {
  const p = await byLink(db, token);
  const v = await ownVote(db, p, input.voteId, input.secret);
  if (!v) throw notFound('Diese Antwort gibt es nicht mehr.');
  return mineOf(v);
}

/**
 * Antworten über den Link: neu (mit neuem Geheimnis) oder – mit id und Geheimnis – ändern; leere Antwort ohne
 * Kommentar zieht sie zurück. Höchstens POLL_LINK_VOTES_MAX Antworten je Abstimmung; Honigtopf wird still verworfen.
 */
export async function publicVote(token: string, input: { name: string; answers: Record<string, PollAnswer>; comment?: string | null; voteId?: string; secret?: string; website?: string }): Promise<PublicPollVoteResultDto> {
  return db.transaction(async (tx) => {
    const p = await byLink(tx, token, true);
    if (input.website) return { poll: await publicDto(tx, p), mine: null };
    if (!open(p, await today(p.workspaceId))) throw unprocessable(p.state === 'closed' ? 'Diese Abstimmung ist abgeschlossen.' : 'Die Frist für diese Abstimmung ist abgelaufen.');
    const answers = await cleanAnswers(tx, p, input.answers);
    const comment = input.comment?.trim() || null;
    const name = input.name.trim().replace(/\s+/g, ' ');
    let mine: PublicPollMineDto | null = null;
    let secret: string | undefined;
    const existing = input.voteId && input.secret ? await ownVote(tx, p, input.voteId, input.secret) : null;
    if (input.voteId && !existing) throw forbidden('Diese Antwort lässt sich nur aus dem Browser ändern, in dem sie abgegeben wurde.');
    if (existing) {
      if (!Object.keys(answers).length && !comment) await tx.delete(pollLinkVote).where(eq(pollLinkVote.id, existing.id));
      else {
        const [u] = await tx.update(pollLinkVote).set({ name, answers, comment, updatedAt: new Date() }).where(eq(pollLinkVote.id, existing.id)).returning();
        mine = mineOf(u!);
      }
    } else {
      if (!Object.keys(answers).length && !comment) throw unprocessable('Bitte mindestens eine Antwort wählen.');
      const [{ n } = { n: 0 }] = await tx.select({ n: sql<number>`count(*)::int` }).from(pollLinkVote).where(eq(pollLinkVote.pollId, p.id));
      if (n >= POLL_LINK_VOTES_MAX) throw new AppError(429, 'rate_limited', 'Diese Abstimmung nimmt keine weiteren Antworten über den Link an.');
      secret = randomBytes(24).toString('base64url');
      const [v] = await tx.insert(pollLinkVote).values({ id: randomUUID(), pollId: p.id, name, secretHash: hash(secret), answers, comment }).returning();
      mine = mineOf(v!);
    }
    await emitEvent(tx, { scope: { type: 'project', id: p.projectId }, workspaceId: p.workspaceId, type: 'poll.changed', actorId: null, opId: null, entityId: p.id, payload: { id: p.id }, area: p.areaId });
    return { poll: await publicDto(tx, p), mine, ...(secret ? { secret } : {}) };
  });
}

/** Bereich eines Projekts wird aufgelöst: Abstimmungen wandern mit (wie andere Inhalte) */
export async function reassignArea(tx: Tx, projectId: string, from: string, to: string | null) {
  await tx.update(poll).set({ areaId: to, version: sql`${poll.version} + 1`, updatedAt: new Date() }).where(and(eq(poll.projectId, projectId), eq(poll.areaId, from)));
}
