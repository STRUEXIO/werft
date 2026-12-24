/*
 * F15 (ADR 0296): more AI help –
 * - weekly status report draft by mail: each person subscribes for themselves per project; the draft is made with
 *   their own view at the moment of sending and goes only to them (nothing is sent to others automatically);
 * - task summary: one task with description, checklist, comments and history, when the person asks for it.
 */
import { and, asc, desc, eq, isNull, lt, or } from 'drizzle-orm';
import type { AiSummaryDto } from '@werft/contracts';
import { utcToZoned, weekdayIndex } from '@werft/domain';
import { config } from '../../app/config.js';
import type { SessionUser } from '../../app/context.js';
import { badRequest, notFound } from '../../app/errors.js';
import { audit } from '../../platform/audit.js';
import { singleton } from '../../platform/cluster.js';
import { db, schema } from '../../platform/db/index.js';
import { tr } from '../../platform/i18n/index.js';
import { enqueueMail, mailEnabled } from '../../platform/mail.js';
import { accessFor, seesTask } from '../access/service.js';
import { policyAllows } from '../policies/rules.js';
import { calendarOf } from '../workspaces/calendar.js';
import { aiConn, complete } from './client.js';
import { draftReport, status, type AiCtx } from './service.js';

const { aiWeekly, projectMember, project, user, task, taskStatus, taskAssignee, comment, checklistItem, event } = schema;

/* ---------- weekly draft by mail ---------- */

export async function weeklyOf(ctx: AiCtx): Promise<{ weekday: number | null; mail: boolean }> {
  const [r] = await db.select({ weekday: aiWeekly.weekday }).from(aiWeekly).where(and(eq(aiWeekly.projectId, ctx.projectId), eq(aiWeekly.userId, ctx.actor.id)));
  return { weekday: r?.weekday ?? null, mail: mailEnabled() };
}

export async function setWeekly(ctx: AiCtx, weekday: number | null) {
  if (weekday !== null) {
    if (!(await status(ctx)).enabled) throw notFound();
    if (!mailEnabled()) throw badRequest('Für den Versand per E-Mail ist kein Mailserver eingerichtet.');
    await db.insert(aiWeekly).values({ projectId: ctx.projectId, userId: ctx.actor.id, weekday }).onConflictDoUpdate({ target: [aiWeekly.projectId, aiWeekly.userId], set: { weekday } });
  } else await db.delete(aiWeekly).where(and(eq(aiWeekly.projectId, ctx.projectId), eq(aiWeekly.userId, ctx.actor.id)));
  return weeklyOf(ctx);
}

const SEND_HOUR = 7;

/** Every 15 minutes: subscriptions due today (workspace time zone, from 7 o'clock), at most once a day */
export async function runWeekly(now = new Date()): Promise<number> {
  if (!aiConn() || !mailEnabled()) return 0;
  let sent = 0;
  await singleton('ai-weekly', async () => {
    const dayStart = new Date(now.getTime() - 20 * 3_600_000);
    const rows = await db
      .select({ projectId: aiWeekly.projectId, userId: aiWeekly.userId, weekday: aiWeekly.weekday, workspaceId: project.workspaceId, projectName: project.name, archived: project.archivedAt })
      .from(aiWeekly)
      .innerJoin(project, eq(project.id, aiWeekly.projectId))
      .where(or(isNull(aiWeekly.lastSentAt), lt(aiWeekly.lastSentAt, dayStart)));
    for (const r of rows) {
      const zone = (await calendarOf(r.workspaceId)).zone;
      const local = utcToZoned(now, zone);
      if (weekdayIndex(local.day) + 1 !== r.weekday || Number(local.time.slice(0, 2)) < SEND_HOUR || r.archived) continue;
      await db.update(aiWeekly).set({ lastSentAt: now }).where(and(eq(aiWeekly.projectId, r.projectId), eq(aiWeekly.userId, r.userId)));
      const [m] = await db.select({ role: projectMember.role }).from(projectMember).where(and(eq(projectMember.projectId, r.projectId), eq(projectMember.userId, r.userId)));
      const [u] = await db.select({ id: user.id, name: user.name, email: user.email, language: user.language }).from(user).where(eq(user.id, r.userId));
      // no longer a member (or a guest): the subscription ends
      if (!m || m.role === 'guest' || !u) {
        await db.delete(aiWeekly).where(and(eq(aiWeekly.projectId, r.projectId), eq(aiWeekly.userId, r.userId)));
        continue;
      }
      if (!(await policyAllows(r.workspaceId, 'ai'))) continue;
      const lang = u.language ?? config.defaultLanguage;
      const ctx: AiCtx = { actor: { id: u.id } as SessionUser, workspaceId: r.workspaceId, projectId: r.projectId, role: m.role, access: await accessFor(db, r.projectId, u.id, m.role) };
      try {
        const d = await draftReport(ctx, lang, { skipRateLimit: true });
        await enqueueMail(db, {
          to: u.email,
          log: { kind: 'ai-weekly', workspaceId: r.workspaceId, projectId: r.projectId, actorId: u.id, trigger: 'rule' },
          lang,
          subject: tr(lang, 'Entwurf Statusbericht: {project}', { project: r.projectName }),
          brand: { projectId: r.projectId },
          lines: [tr(lang, 'Hallo {name},', { name: u.name }), tr(lang, 'hier ist der Entwurf des Wochenberichts für „{project}“. Bitte prüfen und anpassen, bevor du ihn weitergibst.', { project: r.projectName })],
          ...(d.health ? { facts: [[tr(lang, 'Vorgeschlagener Projektstatus'), `${tr(lang, d.health === 'on_track' ? 'im Plan' : d.health === 'at_risk' ? 'gefährdet' : 'kritisch')}${d.note ? ` – ${d.note}` : ''}`]] as [string, string][] } : {}),
          quote: d.text,
          button: { label: tr(lang, 'Projekt öffnen'), url: `${config.publicUrl}/p/${r.projectId}` },
          note: tr(lang, 'Erstellt von {model}. Abbestellen im Projekt unter Projektmenü › KI-Assistent › Statusbericht.', { model: d.model }),
        });
        sent++;
      } catch (e) {
        console.error('KI-Wochenbericht', r.projectId, e instanceof Error ? e.message : e);
      }
    }
  });
  return sent;
}

/* ---------- task summary ---------- */

export async function taskSummary(ctx: AiCtx, taskId: string, lang: 'de' | 'en'): Promise<AiSummaryDto> {
  const [t] = await db
    .select({ id: task.id, areaId: task.areaId, title: task.title, description: task.description, due: task.dueDate, start: task.startDate, completedAt: task.completedAt, status: taskStatus.name })
    .from(task)
    .innerJoin(taskStatus, eq(taskStatus.id, task.statusId))
    .where(and(eq(task.id, taskId), eq(task.projectId, ctx.projectId), isNull(task.archivedAt)));
  if (!t || !seesTask(ctx.access, { id: t.id, areaId: t.areaId })) throw notFound();
  const { gate } = await import('./service.js');
  const c = await gate(ctx, 'reading');
  const people = await db.select({ name: user.name }).from(taskAssignee).innerJoin(user, eq(user.id, taskAssignee.userId)).where(eq(taskAssignee.taskId, taskId));
  const items = await db.select({ text: checklistItem.text, done: checklistItem.done }).from(checklistItem).where(eq(checklistItem.taskId, taskId)).orderBy(asc(checklistItem.position)).limit(100);
  const comments = await db
    .select({ body: comment.body, at: comment.createdAt, author: user.name })
    .from(comment)
    .leftJoin(user, eq(user.id, comment.authorId))
    .where(and(eq(comment.taskId, taskId), isNull(comment.deletedAt)))
    .orderBy(desc(comment.createdAt))
    .limit(50);
  const history = await db
    .select({ meta: event.meta, at: event.createdAt, actor: user.name })
    .from(event)
    .leftJoin(user, eq(user.id, event.actorId))
    .where(and(eq(event.scopeType, 'project'), eq(event.scopeId, ctx.projectId), eq(event.taskId, taskId)))
    .orderBy(desc(event.id))
    .limit(60);
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const facts = [
    `Aufgabe: ${t.title}`,
    `Status: ${t.status}${t.completedAt ? ` (erledigt ${day(t.completedAt)})` : ''}`,
    t.start || t.due ? `Termine: ${t.start ?? '–'} bis ${t.due ?? '–'}` : '',
    people.length ? `Zuständig: ${people.map((p) => p.name).join(', ')}` : 'Zuständig: niemand',
    t.description ? `Beschreibung:\n${t.description.slice(0, 6000)}` : '',
    items.length ? `Checkliste:\n${items.map((i) => `- [${i.done ? 'x' : ' '}] ${i.text}`).join('\n')}` : '',
    comments.length ? `Kommentare (neueste zuerst):\n${comments.map((x) => `- ${day(x.at)} ${x.author ?? '?'}: ${x.body.replace(/\s+/g, ' ').slice(0, 600)}`).join('\n')}` : '',
    history.length
      ? `Verlauf (neueste zuerst):\n${history
          .filter((h) => (h.meta as { action?: string } | null)?.action)
          .map((h) => `- ${day(h.at)} ${h.actor ?? '?'}: ${(h.meta as { action: string }).action}`)
          .join('\n')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n')
    .slice(0, 25_000);
  const system =
    lang === 'de'
      ? 'Du fasst eine Aufgabe für jemanden zusammen, der neu dazukommt. Höchstens 150 Wörter, Deutsch, sachlich: worum es geht, was entschieden oder erledigt ist, was offen ist und wer dran ist. Nur was in den Daten steht.'
      : 'You summarise a task for someone joining it. At most 150 words, English, factual: what it is about, what has been decided or done, what is open and who is on it. Only what is in the data.';
  const text = await complete(system, facts, 600, c);
  await audit(db, { action: 'ai.task', actorId: ctx.actor.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, target: taskId, detail: { host: new URL(c.baseUrl).host, model: c.model, chars: facts.length } });
  return { text, model: c.model, host: new URL(c.baseUrl).host };
}
