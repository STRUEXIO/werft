import { and, eq } from 'drizzle-orm';
import type { z } from 'zod';
import type { CommentDto, CommentTaskDefaultsDto, TaskDto, commentTaskInput } from '@werft/contracts';
import { notFound, unprocessable } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { instanceLimits } from '../../platform/limits.js';
import { runOperation } from '../../platform/ops.js';
import { addLinkTx } from '../links/service.js';
import { getProject } from '../projects/repository.js';
import * as taskRepo from '../tasks/repository.js';
import { insertTask, type ProjectCtx } from '../tasks/service.js';
import { excerptOf, insertComment } from './service.js';

/**
 * ADR 0215: Aufgabe aus einem Aufgabenkommentar. Ganzer Kommentar oder markierte Stelle; eigene Aufgabe (Standard:
 * Liste und Bereich der Aufgabe – damit sehen sie dieselben Personen) oder Unteraufgabe. Kommentar → Aufgabe wird als
 * Herkunft verknüpft; optional ein Hinweis im Verlauf, der die kommentierende Person erwähnt. Eine Operation.
 */
const { comment, project, user, workspace } = schema;
const fmtDay = (d: Date) => d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Berlin' });
/** Vergleich der Markierung mit dem Kommentartext – unabhängig von Leerraum, Satzzeichen und Erwähnungs-@ */
const loose = (s: string) => s.toLocaleLowerCase('de').replace(/[^\p{L}\p{N}]+/gu, '');

type Ctx = ProjectCtx & { role: string };
type Input = z.infer<typeof commentTaskInput>;

/** Sichtbarer Text des Kommentars (Erwähnungen als Namen) samt Protokollangaben – Quelle für Zitat und Prüfung */
async function fullText(q: Tx, projectId: string, row: typeof comment.$inferSelect): Promise<string> {
  const p = row.protocol;
  const parts = [row.body, p?.quote?.note, p?.expectation, p?.result].filter((x): x is string => !!x && !!x.trim());
  return (await excerptOf(q, projectId, parts.join('\n\n'), true)).trim();
}

export async function toTask(ctx: Ctx, commentId: string, input: Input) {
  const { opId, ...request } = input;
  return runOperation<{ task: TaskDto; reply: CommentDto | null }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'comment.task', request: { commentId, ...request } }, 201, async (tx) => {
    const [c] = await tx.select().from(comment).where(and(eq(comment.projectId, ctx.projectId), eq(comment.id, commentId))).for('update');
    if (!c || c.deletedAt) throw notFound('Diesen Kommentar gibt es nicht mehr.');
    const src = await taskRepo.getTaskRow(tx, ctx.projectId, c.taskId);
    if (!src) throw notFound('Diese Aufgabe gibt es nicht mehr.');
    const text = await fullText(tx, ctx.projectId, c);
    if (input.quote && !loose(text).includes(loose(input.quote))) throw unprocessable('Die markierte Stelle steht so nicht (mehr) im Kommentar. Bitte neu markieren.', { quote: ['passt nicht'] });
    if (input.mode === 'subtask' && src.parentId) throw unprocessable('Unteraufgaben haben keine eigenen Unteraufgaben. Lege eine eigene Aufgabe an.', { mode: ['unteraufgabe'] });
    const [author] = c.authorId ? await tx.select({ name: user.name }).from(user).where(eq(user.id, c.authorId)) : [];
    const origin = `— Aus dem Kommentar von ${author?.name ?? 'Unbekannt'}, ${fmtDay(c.createdAt)}, zu „${src.title}“`;
    const description = `${input.quote ?? text}\n\n${origin}`.slice(0, 100_000);
    const task = await insertTask(
      tx, ctx, opId,
      input.mode === 'subtask' ? { origin: 'content', title: input.title, parentId: src.id, description } : { origin: 'content', title: input.title, listId: input.listId ?? src.listId, description },
      input.mode === 'subtask' ? undefined : { areaId: src.areaId, createList: !!input.safeList },
    );
    const created = await taskRepo.getTaskRow(tx, ctx.projectId, task.id);
    await addLinkTx(tx, ctx, opId, { kind: 'comment', id: c.id }, { kind: 'task', id: task.id }, [src.areaId, created?.areaId ?? null], true);
    let reply: CommentDto | null = null;
    if (input.reply) {
      const p = await getProject(tx, ctx.projectId);
      const mention = c.authorId && c.authorId !== ctx.actor.id ? `<@${c.authorId}> ` : '';
      reply = await insertComment(tx, ctx, opId, src.id, { body: `${mention}Daraus ist eine Aufgabe entstanden: „${task.title}“ (${p?.key ?? ''}-${task.number}).` });
    }
    return { task, reply };
  });
}

/** Wirksame Vorgabe für „Im Verlauf antworten“: Projekt → Arbeitsgruppe → Instanz → aus */
export async function defaults(projectId: string): Promise<CommentTaskDefaultsDto> {
  const [row] = await db.select({ p: project.settings, w: workspace.settings }).from(project).innerJoin(workspace, eq(workspace.id, project.workspaceId)).where(eq(project.id, projectId));
  if (!row) throw notFound();
  const inst = instanceLimits().commentTaskReply;
  const ws = row.w?.commentTaskReply;
  const inherited = ws ?? inst ?? false;
  const inheritedOrigin = ws !== undefined ? 'workspace' : inst !== undefined && inst !== null ? 'instance' : 'standard';
  const own = row.p?.commentTaskReply;
  return { reply: own ?? inherited, origin: own !== undefined ? 'project' : inheritedOrigin, inherited, inheritedOrigin };
}
