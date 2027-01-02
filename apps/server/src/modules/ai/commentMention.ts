/*
 * ADR 0324: ‘@AI’ in task comments. Someone mentions the assistant in a comment; it answers with its own
 * comment, marked as AI, in the same thread. Everyone who can see the task reads the answer, so the assistant
 * only uses what ALL of them may see: it searches only the task's project, and every hit (and every subtask it
 * names) is checked against each reader's rights – guests with access to the task included. The task itself,
 * its checklist and the latest comments go to the AI endpoint as context. Read only (suggestions with buttons
 * follow in ADR 0325). Switched on in the instance administration (also in comments), only for people who may
 * use the assistant at all.
 */
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { AI_ACTION_TYPES, fullSearchQuery, LINK_KINDS, type AiActionDto, type AiActionType, type AssistantSourceDto, type SearchContentHit } from '@werft/contracts';
import type { AiTool } from './client.js';
import type { SessionUser } from '../../app/context.js';
import { audit } from '../../platform/audit.js';
import { db, schema as s } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { hit } from '../../platform/ratelimit.js';
import { notify } from '../notifications/service.js';
import { policyAllows } from '../policies/rules.js';
import { contentRows } from '../search/repository.js';
import { searchContext, type SearchContext } from '../search/policy.js';
import { areaOfTask } from '../tasks/service.js';
import { commentsAvailableFor, engine, scope } from './assistant.js';
import { MENTION } from './chatMention.js';
import { aiConn } from './client.js';
import { hostOf } from './service.js';
import { taskContext } from './related.js';

/** „@KI“ as text or as a mention picked from the suggestions (`<@ki>`) */
export const mentionsKi = (body: string) => body.includes('<@ki>') || MENTION.test(body);
/** projects with more readers are answered from the task alone */
export const MAX_READERS = 60;
const THREAD = 15;

export const pendingCommentAnswers = new Set<Promise<void>>();

export function afterComment(actor: SessionUser, projectId: string, commentId: string, body: string) {
  if (!mentionsKi(body)) return;
  const p: Promise<void> = answer(actor, projectId, commentId)
    .catch((e) => console.error('[ki-kommentar]', (e as Error).message))
    .finally(() => pendingCommentAnswers.delete(p));
  pendingCommentAnswers.add(p);
}

const clip = (t: string | null | undefined, n: number) => (t ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

async function post(c: { workspaceId: string; projectId: string; taskId: string; title: string }, questionId: string, askedBy: string, body: string, sources: AssistantSourceDto[] = [], actions: AiActionDto[] = []) {
  const { emitTaskCounts, dtoOfComment } = await import('../comments/service.js');
  await db.transaction(async (tx) => {
    const [row] = await tx.insert(s.comment).values({ workspaceId: c.workspaceId, projectId: c.projectId, taskId: c.taskId, authorId: null, body: body.slice(0, 10000), mentions: [], bot: 'assistant', sources, askedBy, questionId, actions }).returning({ id: s.comment.id });
    const dto = await dtoOfComment(tx, row!.id);
    await emitEvent(tx, { scope: { type: 'project', id: c.projectId }, workspaceId: c.workspaceId, type: 'comment.changed', actorId: null, opId: `ki-${row!.id}`, entityId: row!.id, payload: dto, area: await areaOfTask(tx, c.taskId), task: c.taskId });
    await emitTaskCounts(tx, { projectId: c.projectId, workspaceId: c.workspaceId, actor: { id: askedBy } }, `ki-${row!.id}`, c.taskId);
    await notify(tx, { workspaceId: c.workspaceId, projectId: c.projectId, taskId: c.taskId, actorId: null, kind: 'comment', title: c.title, excerpt: `KI-Assistent: ${clip(body, 130)}`, userIds: [askedBy] });
  });
}

async function answer(actor: SessionUser, projectId: string, questionId: string) {
  if (!(await commentsAvailableFor(actor))) return;
  const c = aiConn('assistant');
  if (!c) return;
  const [q] = await db.select().from(s.comment).where(and(eq(s.comment.projectId, projectId), eq(s.comment.id, questionId), isNull(s.comment.deletedAt)));
  if (!q || q.authorId !== actor.id || q.bot) return;
  const [done] = await db.select({ id: s.comment.id }).from(s.comment).where(and(eq(s.comment.taskId, q.taskId), eq(s.comment.questionId, questionId)));
  if (done) return;
  const [task] = await db
    .select({ id: s.task.id, title: s.task.title, number: s.task.number, description: s.task.description, due: s.task.dueDate, start: s.task.startDate, done: s.task.completedAt, priority: s.task.priority, status: s.taskStatus.name, list: s.taskList.name, prefix: s.project.key, projectName: s.project.name })
    .from(s.task)
    .innerJoin(s.taskStatus, eq(s.taskStatus.id, s.task.statusId))
    .leftJoin(s.taskList, eq(s.taskList.id, s.task.listId))
    .innerJoin(s.project, eq(s.project.id, s.task.projectId))
    .where(eq(s.task.id, q.taskId));
  if (!task) return;
  const where = { workspaceId: q.workspaceId, projectId, taskId: q.taskId, title: task.title };
  const reply = (text: string, sources: AssistantSourceDto[] = [], actions: AiActionDto[] = []) => post(where, questionId, actor.id, text, sources, actions);

  if (!(await policyAllows(q.workspaceId, 'ai'))) return reply('In dieser Arbeitsgruppe ist die KI abgeschaltet – ich kann hier nicht antworten.');
  const own = await scope(actor);
  // only people who may use the assistant here (no guests, AI allowed in the workspace)
  if (!own.ctx.projects.some((p) => p.project.id === projectId)) return;
  try {
    await hit(`ai:${actor.id}`, 20, 10 * 60_000);
  } catch {
    return reply('Gerade kamen sehr viele Fragen – bitte versuch es in ein paar Minuten noch einmal.');
  }

  // readers: every project member who can see this task (guests included), each with their own search context
  const members = await db.select({ id: s.user.id, name: s.user.name, email: s.user.email }).from(s.projectMember).innerJoin(s.user, eq(s.user.id, s.projectMember.userId)).where(eq(s.projectMember.projectId, projectId));
  const readers: SearchContext[] = [];
  const allQ = fullSearchQuery.parse({ mode: 'contents', limit: 100 });
  for (const m of members) {
    if (m.id === actor.id) continue;
    let ctx: SearchContext;
    try {
      ctx = await searchContext({ id: m.id, name: m.name, email: m.email, isInstanceAdmin: false }, fullSearchQuery.parse({ project: projectId }));
    } catch {
      continue;
    }
    if ((await contentRows(ctx, allQ, undefined, [q.taskId])).some((h) => h.kind === 'task' && h.id === q.taskId)) readers.push(ctx);
  }
  async function currentReaders() {
    return Promise.all(readers.map(ctx => {
      const m = members.find(person => person.id === ctx.actorId)!;
      return searchContext({ id: m.id, name: m.name, email: m.email, isInstanceAdmin: false }, fullSearchQuery.parse({ project: projectId }));
    }));
  }
  const tooMany = readers.length > MAX_READERS;
  const seenByAll = async (ids: string[], audience = readers): Promise<Set<string> | null> => {
    if (!readers.length) return null;
    const sets = await Promise.all(audience.map(async (ctx) => new Set<string>((await contentRows(ctx, allQ, undefined, ids)).map((h) => `${h.kind}:${h.id}`))));
    return new Set<string>([...sets[0]!].filter((k) => sets.every((x) => x.has(k))));
  };
  const keep = async (hits: SearchContentHit[]) => {
    if (tooMany) return [];
    const ids = [...new Set(hits.map((h) => h.id))];
    if (!ids.length) return hits;
    const ok = await seenByAll(ids, hits.some(h => h.kind === 'file') ? await currentReaders() : readers);
    return ok ? hits.filter((h) => ok.has(`${h.kind}:${h.id}`)) : hits;
  };

  // the task as context (everyone here sees it); subtasks only if all may see them
  const names = new Map(members.map((m) => [m.id, m.name]));
  const plain = (body: string) => body.replace(/<@([^>]{1,100})>/g, (_, id: string) => (id === 'ki' ? '@KI' : `@${names.get(id) ?? '?'}`));
  const [assignees, checklist, subRows, thread] = await Promise.all([
    db.select({ name: s.user.name }).from(s.taskAssignee).innerJoin(s.user, eq(s.user.id, s.taskAssignee.userId)).where(eq(s.taskAssignee.taskId, q.taskId)),
    db.select({ text: s.checklistItem.text, done: s.checklistItem.done }).from(s.checklistItem).where(eq(s.checklistItem.taskId, q.taskId)).orderBy(asc(s.checklistItem.position)),
    db.select({ id: s.task.id, title: s.task.title, done: s.task.completedAt }).from(s.task).where(and(eq(s.task.parentId, q.taskId), isNull(s.task.archivedAt))).limit(40),
    db.select().from(s.comment).where(and(eq(s.comment.taskId, q.taskId), isNull(s.comment.deletedAt))).orderBy(desc(s.comment.createdAt)).limit(THREAD),
  ]);
  const subOk = subRows.length && !tooMany ? await seenByAll(subRows.map((x) => x.id)) : null;
  const subtasks = tooMany ? [] : subRows.filter((x) => !subOk || subOk.has(`task:${x.id}`));
  const key = task.prefix ? `${task.prefix}-${task.number}` : '';
  const facts = [
    `Aufgabe${key ? ` ${key}` : ''}: „${clip(task.title, 300)}“ im Projekt „${task.projectName}“`,
    `Status: ${task.status}${task.done ? ' (erledigt)' : ''}${task.list ? ` · Liste: ${task.list}` : ''}`,
    task.start ? `Start: ${task.start}` : '',
    task.due ? `Fällig: ${task.due}` : '',
    `Zuständig: ${assignees.map((a) => a.name).join(', ') || 'niemand'}`,
    task.description ? `Beschreibung: ${clip(task.description, 3000)}` : '',
    checklist.length ? `Checkliste: ${checklist.map((i) => `${i.done ? '[x]' : '[ ]'} ${clip(i.text, 200)}`).join('; ')}` : '',
    subtasks.length ? `Unteraufgaben: ${subtasks.map((x) => `${x.done ? '[x]' : '[ ]'} ${clip(x.title, 160)}`).join('; ')}` : '',
  ].filter(Boolean);
  const history = thread
    .reverse()
    .filter((m) => m.id !== questionId)
    .map((m) => `${m.bot ? 'KI-Assistent' : (names.get(m.authorId ?? '') ?? 'Jemand')} (${m.createdAt.toISOString().slice(0, 10)}): ${clip(plain(m.body), 800)}`);
  // ADR 0329: what hangs on the task – linked notes and files with their text, dates, topics, attachments, parent task
  const related = tooMany ? '' : await taskContext(projectId, q.taskId, seenByAll).catch(() => '');
  const hereText = [
    `Du antwortest mit einem Kommentar an einer Aufgabe. Gefragt hat ${actor.name}. Alle, die diese Aufgabe sehen, lesen deine Antwort.`,
    related ? 'Unten stehen auch die mit der Aufgabe verknüpften Inhalte (Notizen und Dateien mit Text, Termine, Themen, Anhänge) und welche anderen Aufgaben an denselben Notizen oder Dateien hängen – beziehe sie ein, wenn die Frage sie betrifft.' : '',
    tooMany ? 'Das Projekt hat sehr viele Beteiligte: Antworte nur aus der Aufgabe und ihren Kommentaren, die Werkzeuge liefern nichts.' : 'Die Werkzeuge suchen nur in diesem Projekt und liefern nur, was alle Lesenden sehen dürfen – nenne nichts anderes.',
    'Halte die Antwort kurz und sachlich, wie eine kundige Kollegin. Nutze die Werkzeuge nur, wenn die Frage über diese Aufgabe hinausgeht.',
    `\nDie Aufgabe:\n${facts.join('\n')}`,
    history.length ? `\nBisherige Kommentare (alt → neu):\n${history.join('\n')}` : '',
    related ? `\nZusammenhang der Aufgabe:\n${related}` : '',
  ].filter(Boolean).join('\n');
  const ctx: SearchContext = { ...own.ctx, projects: own.ctx.projects.filter((p) => p.project.id === projectId) };
  const question = clip(plain(q.body).replace(/@KI\b[:,]?/i, ''), 2000) || 'Bitte hilf bei dieser Aufgabe.';
  try {
    const proposals = await proposer(projectId, { kind: 'task', id: q.taskId });
    const r = await engine({ asker: actor, c, ctx, workspaceNames: own.workspaceNames, here: { projectId }, hereText: `${hereText}\n\n${PROPOSE_HINT}`, lang: actor.language === 'en' ? 'en' : 'de', question, turns: [{ role: 'user', text: question }], keep, extraTools: [proposals.tool] });
    await reply(r.text || (proposals.actions.length ? 'Hier sind meine Vorschläge:' : 'Dazu habe ich nichts gefunden.'), r.sources, proposals.actions);
    await audit(db, { action: 'ai.assistant', actorId: actor.id, workspaceId: q.workspaceId, projectId, detail: { host: hostOf(c), model: c.model, comment: true, readers: readers.length + 1, actions: proposals.actions.length, mode: r.mode, calls: r.calls, searches: r.searches, opened: r.opened, sources: r.sources.length } });
  } catch (e) {
    await reply(`Ich konnte gerade nicht antworten (${clip((e as Error).message, 200)}). Bitte versuch es später noch einmal.`);
  }
}


export const PROPOSE_HINT = 'Wird um Anlegen, Planen, Aufteilen, Terminieren, Zuweisen oder Verknüpfen gebeten (oder hilft es klar), rufe propose auf: Die Vorschläge erscheinen unter deiner Antwort als Knöpfe, ein Mensch übernimmt sie. Du selbst änderst nichts – schreib nicht, dass etwas angelegt wurde. Erwähne die Vorschläge in der Antwort nur kurz.';
const MAX_ACTIONS = 8;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const validDay = (d: unknown): d is string => typeof d === 'string' && DAY.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d);
const text = (v: unknown, n: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');

/**
 * ADR 0325: the „propose“ tool – checks every suggestion against the project (enabled tools, members who are not guests,
 * valid dates, found items that can be linked) and keeps the valid ones; the model learns what was dropped and why.
 */
/** ADR 0328: what the suggestions hang on – a task (all kinds), a topic (task, event, note, link) or the chat (no links) */
export type ProposalAnchor = { kind: 'task' | 'topic' | 'chat'; id: string | null };
const ANCHOR_TYPES: Record<ProposalAnchor['kind'], readonly AiActionType[]> = { task: AI_ACTION_TYPES, topic: ['task', 'event', 'note', 'link'], chat: ['task', 'event', 'note'] };

export async function proposer(projectId: string, anchor: ProposalAnchor) {
  const taskId = anchor.kind === 'task' ? anchor.id : null;
  const [p] = await db.select({ settings: s.project.settings }).from(s.project).where(eq(s.project.id, projectId));
  const tools = new Set<string>(p?.settings?.tools ?? []);
  const people = await db.select({ id: s.user.id, name: s.user.name }).from(s.projectMember).innerJoin(s.user, eq(s.user.id, s.projectMember.userId)).where(and(eq(s.projectMember.projectId, projectId), sql`${s.projectMember.role} <> 'guest'`));
  const types = ANCHOR_TYPES[anchor.kind].filter((t) => (t !== 'event' || tools.has('events')) && (t !== 'note' || tools.has('docs')));
  const here = anchor.kind === 'task' ? 'dieser Aufgabe' : anchor.kind === 'topic' ? 'diesem Thema' : '';
  const linked = here ? `, mit ${here} verknüpft` : '';
  const actions: AiActionDto[] = [];
  const person = (v: unknown) => {
    const n = text(v, 120).toLowerCase();
    if (!n) return null;
    return people.find((x) => x.name.toLowerCase() === n) ?? people.find((x) => x.name.toLowerCase().split(/\s+/)[0] === n) ?? undefined;
  };
  const tool: AiTool = {
    name: 'propose',
    description: `Schlägt Änderungen vor, die ein Mensch mit einem Knopf übernimmt (du änderst nichts). Arten: ${[
      types.includes('subtask') ? 'subtask = Unteraufgabe dieser Aufgabe (title, optional due, assignee)' : '',
      `task = neue Aufgabe im Projekt${linked} (title, optional due, assignee)`,
      types.includes('checklist') ? 'checklist = Punkte für die Checkliste dieser Aufgabe (items)' : '',
      types.includes('event') ? `event = Termin${linked} (title, day, optional time HH:MM und minutes)` : '',
      types.includes('note') ? `note = Notiz mit Text${linked} (title, text; Absätze, Zeilen mit „- “ als Liste)` : '',
      types.includes('link') ? `link = einen gefundenen Treffer [n] mit ${here} verknüpfen (ref)` : '',
      types.includes('due') ? 'due = Fälligkeit dieser Aufgabe setzen (due)' : '',
      types.includes('assign') ? 'assign = Person dieser Aufgabe zuweisen (assignee)' : '',
    ].filter(Boolean).join('; ')}. Datum als JJJJ-MM-TT, Personen mit vollem Namen aus dem Projekt. Höchstens ${MAX_ACTIONS} Vorschläge insgesamt.`,
    parameters: {
      type: 'object',
      properties: {
        actions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              type: { type: 'string', enum: types },
              title: { type: 'string' },
              due: { type: 'string', description: 'JJJJ-MM-TT' },
              assignee: { type: 'string', description: 'Name eines Projektmitglieds' },
              items: { type: 'array', items: { type: 'string' } },
              day: { type: 'string', description: 'JJJJ-MM-TT' },
              time: { type: 'string', description: 'HH:MM, leer = ganztägig' },
              minutes: { type: 'integer', description: 'Dauer in Minuten (Vorgabe 60)' },
              text: { type: 'string' },
              ref: { type: 'integer', description: 'Nummer eines Treffers' },
            },
            required: ['type'],
          },
        },
      },
      required: ['actions'],
    },
  };
  const run = async (args: Record<string, unknown>, refs: AssistantSourceDto[]) => {
    const list = Array.isArray(args.actions) ? (args.actions as Record<string, unknown>[]) : [];
    const kept: string[] = [];
    const dropped: string[] = [];
    for (const a of list) {
      if (actions.length >= MAX_ACTIONS) { dropped.push('zu viele Vorschläge'); break; }
      const type = a?.type as AiActionType;
      if (!types.includes(type)) { dropped.push(`${String(a?.type)}: hier nicht möglich`); continue; }
      const base = { id: randomUUID(), type, state: 'open' as const };
      const who = person(a.assignee);
      if (who === undefined) { dropped.push(`${type}: „${text(a.assignee, 60)}“ ist kein Projektmitglied`); continue; }
      const due = a.due ? (validDay(a.due) ? a.due : undefined) : null;
      if (due === undefined) { dropped.push(`${type}: Datum „${text(a.due, 20)}“ ungültig`); continue; }
      const title = text(a.title, 200);
      let action: AiActionDto | null = null;
      if (type === 'subtask' || type === 'task') action = title ? { ...base, title, due, assigneeId: who?.id ?? null, assigneeName: who?.name ?? null } : null;
      else if (type === 'checklist') {
        const items = (Array.isArray(a.items) ? a.items : []).map((i) => text(i, 300)).filter(Boolean).slice(0, 20);
        action = items.length ? { ...base, items } : null;
      } else if (type === 'event') {
        const time = text(a.time, 5);
        if (!validDay(a.day) || (time && !TIME.test(time))) { dropped.push('event: Tag oder Uhrzeit ungültig'); continue; }
        const minutes = Math.min(24 * 60, Math.max(15, Math.round(Number(a.minutes)) || 60));
        action = title ? { ...base, title, day: a.day, time: time || null, minutes: time ? minutes : null } : null;
      } else if (type === 'note') {
        const body = typeof a.text === 'string' ? a.text.trim().slice(0, 8000) : '';
        action = title && body ? { ...base, title, text: body } : null;
      } else if (type === 'link') {
        const ref = refs.find((r) => r.n === Number(a.ref));
        if (!ref || !(LINK_KINDS as readonly string[]).includes(ref.hit.kind) || (ref.hit.kind === anchor.kind && ref.hit.id === anchor.id) || (taskId !== null && ref.hit.kind === 'comment' && ref.hit.containerId === taskId)) { dropped.push('link: unbekannter oder nicht verknüpfbarer Treffer'); continue; }
        action = { ...base, ref };
      } else if (type === 'due') action = due ? { ...base, due } : null;
      else if (type === 'assign') action = who ? { ...base, assigneeId: who.id, assigneeName: who.name } : null;
      if (!action) { dropped.push(`${type}: Angaben fehlen`); continue; }
      actions.push(action);
      kept.push(`${type}${action.title ? ` „${action.title}“` : ''}`);
    }
    return `Gespeichert als Vorschläge mit Knopf: ${kept.join(', ') || 'keine'}.${dropped.length ? ` Nicht übernommen: ${dropped.join('; ')}.` : ''}`;
  };
  return { tool: { tool, run }, actions };
}
