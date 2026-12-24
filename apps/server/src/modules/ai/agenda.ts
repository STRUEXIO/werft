/*
 * ADR 0329: “Agenda with AI” at an event – a proposed order of business from what is open in the project:
 * topics that need a decision or moved recently, open decision requests, overdue and soon due tasks and
 * milestones, and what is linked to the event. Only what the person sees; nothing is changed – the person adds
 * the points to the agenda.
 */
import { and, desc, eq, gte, isNull, or } from 'drizzle-orm';
import type { AiAgendaDto } from '@werft/contracts';
import { addDays } from '@werft/domain';
import { forbidden, notFound, unprocessable } from '../../app/errors.js';
import { audit } from '../../platform/audit.js';
import { db, schema as s } from '../../platform/db/index.js';
import { ctxSees, seesTask, seesTool, stageOf, type Access } from '../access/service.js';
import { detail as eventDetail } from '../schedule/service.js';
import { complete } from './client.js';
import { gate, hostOf, type AiCtx } from './service.js';

export function parseAgenda(raw: string, refs: AiAgendaDto['items'][number]['ref'][]): AiAgendaDto['items'] {
  const m = raw.match(/\[[\s\S]*\]/);
  if (!m) return [];
  try {
    const xs = JSON.parse(m[0]) as unknown[];
    return xs
      .map((x) => {
        if (!x || typeof x !== 'object') return null;
        const o = x as Record<string, unknown>;
        const title = String(o.title ?? '').replace(/\*\*/g, '').trim().slice(0, 200);
        if (!title) return null;
        const minutes = Math.round(Number(o.minutes));
        const ref = typeof o.ref === 'number' ? (refs[o.ref - 1] ?? null) : null;
        return { title, note: typeof o.note === 'string' && o.note.trim() ? o.note.trim().slice(0, 300) : null, minutes: minutes >= 5 && minutes <= 240 ? minutes : null, ref };
      })
      .filter((x): x is AiAgendaDto['items'][number] => !!x)
      .slice(0, 15);
  } catch {
    return [];
  }
}

export async function agendaFor(ctx: AiCtx & { access: Access }, eventId: string, input: { hint?: string }, lang: 'de' | 'en'): Promise<AiAgendaDto> {
  if (!seesTool(ctx.access, 'events')) throw notFound();
  if (stageOf(ctx.access) !== 'edit') throw forbidden('Den Ablauf ändert, wer bearbeiten darf.');
  const c = await gate(ctx, 'planning');
  const e = await eventDetail(ctx, eventId);
  const today = new Date().toISOString().slice(0, 10);
  const since = new Date(Date.now() - 21 * 86_400_000);
  const refs: AiAgendaDto['items'][number]['ref'][] = [];
  const lines: string[] = [];
  const add = (ref: NonNullable<AiAgendaDto['items'][number]['ref']>, text: string) => {
    refs.push(ref);
    lines.push(`[${refs.length}] ${text}`);
  };
  if (seesTool(ctx.access, 'talk')) {
    const topics = await db
      .select({ id: s.talkTopic.id, title: s.talkTopic.title, areaId: s.talkTopic.areaId, decisionNeeded: s.talkTopic.decisionNeeded, replies: s.talkTopic.replyCount, last: s.talkTopic.lastActivityAt })
      .from(s.talkTopic)
      .where(and(eq(s.talkTopic.projectId, ctx.projectId), isNull(s.talkTopic.deletedAt), isNull(s.talkTopic.resolvedAt), or(eq(s.talkTopic.decisionNeeded, true), gte(s.talkTopic.lastActivityAt, since))))
      .orderBy(desc(s.talkTopic.decisionNeeded), desc(s.talkTopic.lastActivityAt))
      .limit(15);
    for (const t of topics.filter((x) => ctxSees(ctx, x.areaId))) add({ kind: 'topic', id: t.id, title: t.title }, `Thema „${t.title}“${t.decisionNeeded ? ' – Entscheidung nötig' : ''} (${t.replies} Antworten, zuletzt ${t.last.toISOString().slice(0, 10)})`);
  }
  if (seesTool(ctx.access, 'approvals')) {
    const decs = await db.select({ id: s.decisionRequest.id, q: s.decisionRequest.question, due: s.decisionRequest.dueDate, areaId: s.decisionRequest.areaId }).from(s.decisionRequest).where(and(eq(s.decisionRequest.projectId, ctx.projectId), eq(s.decisionRequest.state, 'open'))).limit(10);
    for (const d of decs.filter((x) => ctxSees(ctx, x.areaId))) add({ kind: 'decision', id: d.id, title: d.q }, `Offene Entscheidung „${d.q}“${d.due ? ` (Frist ${d.due}${d.due < today ? ', überfällig' : ''})` : ''}`);
  }
  const until = addDays(e.startDay ?? today, 14);
  const due = (
    await db
      .select({ id: s.task.id, title: s.task.title, due: s.task.dueDate, milestone: s.task.milestone, areaId: s.task.areaId })
      .from(s.task)
      .where(and(eq(s.task.projectId, ctx.projectId), isNull(s.task.completedAt), isNull(s.task.archivedAt)))
      .orderBy(s.task.dueDate)
      .limit(400)
  ).filter((t) => t.due && t.due <= until && seesTask(ctx.access, { id: t.id, areaId: t.areaId }));
  for (const t of due.filter((x) => x.due! < today).slice(0, 8)) add({ kind: 'task', id: t.id, title: t.title }, `Überfällige Aufgabe „${t.title}“ (fällig ${t.due})`);
  for (const t of due.filter((x) => x.due! >= today && x.milestone).slice(0, 5)) add({ kind: 'task', id: t.id, title: t.title }, `Meilenstein „${t.title}“ am ${t.due}`);
  for (const t of due.filter((x) => x.due! >= today && !x.milestone).slice(0, 8)) add({ kind: 'task', id: t.id, title: t.title }, `Bald fällig: „${t.title}“ (${t.due})`);
  if (!lines.length && !e.agenda.length) throw unprocessable('Im Projekt ist gerade nichts offen, woraus sich eine Tagesordnung ergibt.');
  const de = lang === 'de';
  const system = de
    ? 'Du schlägst die Tagesordnung für eine Besprechung vor. Antworte nur mit JSON [{"title": "…", "note": "…" oder null, "minutes": Zahl oder null, "ref": Nummer oder null}]. Fasse Zusammengehöriges zusammen, Wichtiges (Entscheidungen, Überfälliges, Meilensteine) zuerst, am Anfang kurz „Rückblick“, am Ende „Nächste Schritte und Verschiedenes“. ref = Nummer des Punktes aus der Liste, auf den sich der Tagesordnungspunkt vor allem bezieht. Höchstens 10 Punkte, kurze Titel. Nichts erfinden. Deutsch.'
    : 'You propose the agenda for a meeting. Answer only with JSON [{"title": "…", "note": "…" or null, "minutes": number or null, "ref": number or null}]. Group what belongs together, important items (decisions, overdue, milestones) first, start with a short review, end with "Next steps and any other business". ref = number of the item from the list the point is mainly about. At most 10 points, short titles. Invent nothing. English.';
  const head = `${de ? 'Termin' : 'Event'}: ${e.title}${e.startDay ? ` (${e.startDay}${e.startTime ? ` ${e.startTime}` : ''})` : ''}${e.agenda.length ? `\n${de ? 'Schon im Ablauf' : 'Already on the agenda'}: ${e.agenda.map((a) => a.title).join(' · ')}` : ''}${input.hint ? `\n${de ? 'Hinweis' : 'Note'}: ${input.hint}` : ''}`;
  const items = parseAgenda(await complete(system, `${head}\n\n${lines.join('\n')}`, 1500, c), refs);
  if (!items.length) throw unprocessable('Die KI hat keine verwertbare Tagesordnung geliefert. Bitte noch einmal versuchen.');
  await audit(db, { action: 'ai.agenda', actorId: ctx.actor.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, detail: { host: hostOf(c), model: c.model, event: e.id, items: items.length, sources: lines.length } });
  return { items, model: c.model, host: hostOf(c) };
}
