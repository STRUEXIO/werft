import { and, desc, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import type { RecentItemDto, RecentKind } from '@werft/contracts';
import type { SessionUser } from '../../app/context.js';
import { notFound } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { runOperation } from '../../platform/ops.js';
import { areaOf, seesTask, seesTool, toolOfKind } from '../access/service.js';
import { projectAccess } from '../projects/policy.js';
import { apiOpenWorkspace } from '../policies/rules.js';

const { userRecent, task, docPage, file, talkTopic, project } = schema;
type Q = Tx | typeof db;
const KEEP = 30;

/** Darf die Person den Inhalt (noch) sehen? null = nein/gelöscht */
async function visible(q: Q, userId: string, kind: RecentKind, id: string) {
  const at = await areaOf(q, kind, id);
  if (!at) return null;
  const access = await projectAccess(userId, at.projectId);
  if (!access) return null;
  // ADR 0235: Inhalte verborgener Werkzeuge
  const tool = toolOfKind(kind);
  if (tool && !seesTool(access, tool)) return null;
  const ok = kind === 'task' ? seesTask(access, { id, areaId: at.areaId }) : access.sees(at.areaId);
  return ok ? at : null;
}

/** Benutzung merken (ausdrückliches Öffnen) – Sichtbarkeit wird geprüft, sonst 404 */
export async function touch(actor: SessionUser, input: { opId: string; kind: RecentKind; id: string; context?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<{ ok: true }>({ scope: 'instance', actorId: actor.id, opId, kind: 'recent.touch', request }, 200, async (tx) => {
    const at = await visible(tx, actor.id, input.kind, input.id);
    if (!at) throw notFound();
    await tx
      .insert(userRecent)
      .values({ userId: actor.id, kind: input.kind, targetId: input.id, projectId: at.projectId, context: input.context ?? null })
      .onConflictDoUpdate({ target: [userRecent.userId, userRecent.kind, userRecent.targetId], set: { usedAt: new Date(), context: input.context ?? null, projectId: at.projectId } });
    // nur die letzten 30 behalten
    const keep = tx.select({ id: userRecent.targetId }).from(userRecent).where(eq(userRecent.userId, actor.id)).orderBy(desc(userRecent.usedAt)).limit(KEEP);
    await tx.delete(userRecent).where(and(eq(userRecent.userId, actor.id), notInArray(userRecent.targetId, keep)));
    return { ok: true };
  });
}

/**
 * Weiterarbeiten: die zuletzt genutzten, noch zugänglichen Inhalte eines Workspaces. Was gelöscht, archiviert oder nicht
 * mehr erlaubt ist, fällt heraus und wird aus der Liste entfernt.
 */
export async function recent(userId: string, workspaceId: string, limit = 6): Promise<RecentItemDto[]> {
  const rows = await db
    .select({ kind: userRecent.kind, id: userRecent.targetId, projectId: userRecent.projectId, context: userRecent.context, usedAt: userRecent.usedAt, projectName: project.name })
    .from(userRecent)
    .innerJoin(project, eq(project.id, userRecent.projectId))
    .where(and(eq(userRecent.userId, userId), eq(project.workspaceId, workspaceId), isNull(project.archivedAt), apiOpenWorkspace(project.workspaceId)))
    .orderBy(desc(userRecent.usedAt))
    .limit(KEEP);
  const titles = async (kind: RecentKind, ids: string[]): Promise<Map<string, string>> => {
    if (!ids.length) return new Map();
    const q =
      kind === 'task'
        ? db.select({ id: task.id, title: task.title }).from(task).where(and(inArray(task.id, ids), isNull(task.archivedAt)))
        : kind === 'page'
          ? db.select({ id: docPage.id, title: docPage.title }).from(docPage).where(and(inArray(docPage.id, ids), isNull(docPage.archivedAt)))
          : kind === 'file'
            ? db.select({ id: file.id, title: file.name }).from(file).where(and(inArray(file.id, ids), isNull(file.deletedAt)))
            : db.select({ id: talkTopic.id, title: talkTopic.title }).from(talkTopic).where(and(inArray(talkTopic.id, ids), isNull(talkTopic.deletedAt)));
    return new Map((await q).map((r) => [r.id, r.title]));
  };
  const byKind = new Map<RecentKind, Map<string, string>>();
  for (const k of ['task', 'page', 'file', 'topic'] as const) byKind.set(k, await titles(k, rows.filter((r) => r.kind === k).map((r) => r.id)));
  const out: RecentItemDto[] = [];
  const gone: { kind: RecentKind; id: string }[] = [];
  for (const r of rows) {
    if (out.length >= limit) break;
    const title = byKind.get(r.kind)!.get(r.id);
    if (title === undefined || !(await visible(db, userId, r.kind, r.id))) {
      gone.push({ kind: r.kind, id: r.id });
      continue;
    }
    out.push({ kind: r.kind, id: r.id, projectId: r.projectId, projectName: r.projectName, title, context: r.context, usedAt: r.usedAt.toISOString() });
  }
  if (gone.length)
    await db.delete(userRecent).where(and(eq(userRecent.userId, userId), sql`(${userRecent.kind}, ${userRecent.targetId}) in (${sql.join(gone.map((g) => sql`(${g.kind}, ${g.id}::uuid)`), sql`, `)})`));
  return out;
}

/** Auf Wunsch löschen (Profil) */
export async function clear(actor: SessionUser, opId: string) {
  return runOperation<{ ok: true }>({ scope: 'instance', actorId: actor.id, opId, kind: 'recent.clear', request: {} }, 200, async (tx) => {
    await tx.delete(userRecent).where(eq(userRecent.userId, actor.id));
    return { ok: true };
  });
}
