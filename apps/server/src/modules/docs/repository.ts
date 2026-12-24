import { areaCondition, type Access } from '../access/service.js';
import { and, asc, desc, eq, gt, isNotNull, isNull, sql } from 'drizzle-orm';
import type { PageCommentDto, PageDetailDto, PageDto, PageVersionDto, TaskLinkDto } from '@werft/contracts';
import { db, schema, type Tx } from '../../platform/db/index.js';

type Q = Tx | typeof db;
const { docPage, docContributor, docComment, docVersion } = schema;

export function toPageDto(r: typeof docPage.$inferSelect): PageDto {
  return {
    id: r.id,
    projectId: r.projectId,
    parentId: r.parentId,
    title: r.title,
    noteDate: r.noteDate,
    tags: r.tags,
    position: r.position,
    createdBy: r.createdBy,
    createdAt: r.createdAt.toISOString(),
    updatedBy: r.updatedBy,
    updatedByLink: r.updatedByLink,
    updatedAt: r.updatedAt.toISOString(),
    archivedAt: r.archivedAt?.toISOString() ?? null,
    areaId: r.areaId,
    version: r.version,
    reviewOwnerId: r.reviewOwnerId,
    reviewedOn: r.reviewedOn,
    reviewDue: r.reviewDue,
    icon: r.icon ?? null,
    color: r.color ?? null,
  };
}

export async function getPage(q: Q, projectId: string, id: string, forUpdate = false) {
  const query = q.select().from(docPage).where(and(eq(docPage.projectId, projectId), eq(docPage.id, id)));
  const [row] = forUpdate ? await query.for('update') : await query;
  return row ?? null;
}

/** Alle Seiten eines Projekts (aktive) – der Baum entsteht im Browser */
export async function pages(q: Q, projectId: string, access?: Access): Promise<PageDto[]> {
  const rows = await q
    .select()
    .from(docPage)
    .where(and(eq(docPage.projectId, projectId), isNull(docPage.archivedAt), access ? areaCondition(access, docPage.areaId) : undefined))
    .orderBy(asc(docPage.position), asc(docPage.id));
  return rows.map(toPageDto);
}

/** Papierkorb: nur die oberste gelöschte Seite eines Teilbaums (Unterseiten kommen mit) */
export async function trashed(q: Q, projectId: string, access?: Access): Promise<PageDto[]> {
  const rows = await q
    .select()
    .from(docPage)
    .where(
      and(
        eq(docPage.projectId, projectId),
        access ? areaCondition(access, docPage.areaId) : undefined,
        isNotNull(docPage.archivedAt),
        sql`not exists (select 1 from ${docPage} p where p.id = ${docPage.parentId} and p.archived_at is not null)`,
      ),
    )
    .orderBy(desc(docPage.archivedAt));
  return rows.map(toPageDto);
}

export async function pageDetail(q: Q, projectId: string, id: string): Promise<PageDetailDto | null> {
  const row = await getPage(q, projectId, id);
  if (!row) return null;
  const contributors = (await q.select({ userId: docContributor.userId }).from(docContributor).where(eq(docContributor.pageId, id)).orderBy(desc(docContributor.lastAt))).map((r) => r.userId);
  // P22: wer über einen Freigabelink mitgeschrieben hat – als „~Name“ (die Oberfläche zeigt „Name (über Link)“)
  for (const r of await q.select({ name: schema.docLinkContributor.name }).from(schema.docLinkContributor).where(eq(schema.docLinkContributor.pageId, id)).orderBy(desc(schema.docLinkContributor.lastAt))) {
    contributors.push(`~${r.name}`);
  }
  const [c] = await q
    .select({ n: sql<number>`count(distinct ${docComment.threadId})::int` })
    .from(docComment)
    .where(and(eq(docComment.pageId, id), isNull(docComment.deletedAt), isNull(docComment.resolvedAt), sql`${docComment.id} = ${docComment.threadId}`));
  return { ...toPageDto(row), contributors, openComments: Number(c?.n ?? 0) };
}

/** IDs eines Teilbaums (die Seite selbst und alle Unterseiten), auch gelöschte */
export async function subtree(q: Q, projectId: string, rootId: string): Promise<string[]> {
  const rows = await q.execute<{ id: string }>(sql`
    with recursive t(id) as (
      select id from doc_page where project_id = ${projectId} and id = ${rootId}
      union all
      select p.id from doc_page p join t on p.parent_id = t.id where p.project_id = ${projectId}
    ) select id from t`);
  return (rows as unknown as { id: string }[]).map((r) => r.id);
}

export const toVersionDto = (v: typeof docVersion.$inferSelect): PageVersionDto => ({
  id: v.id,
  number: v.number,
  kind: v.kind,
  label: v.label,
  authors: v.authors,
  createdBy: v.createdBy,
  createdAt: v.createdAt.toISOString(),
});

export async function versions(q: Q, pageId: string): Promise<PageVersionDto[]> {
  const rows = await q.select().from(docVersion).where(eq(docVersion.pageId, pageId)).orderBy(desc(docVersion.number)).limit(200);
  return rows.map(toVersionDto);
}

export async function lastVersion(q: Q, pageId: string) {
  const [v] = await q.select().from(docVersion).where(eq(docVersion.pageId, pageId)).orderBy(desc(docVersion.number)).limit(1);
  return v ?? null;
}

/** Mitschreibende seit einem Zeitpunkt (für die Autorenangabe einer Version) */
export async function contributorsSince(q: Q, pageId: string, since: Date | null): Promise<string[]> {
  const rows = await q
    .select({ userId: docContributor.userId })
    .from(docContributor)
    .where(and(eq(docContributor.pageId, pageId), since ? gt(docContributor.lastAt, since) : undefined));
  const links = await q
    .select({ name: schema.docLinkContributor.name })
    .from(schema.docLinkContributor)
    .where(and(eq(schema.docLinkContributor.pageId, pageId), since ? gt(schema.docLinkContributor.lastAt, since) : undefined));
  return [...rows.map((r) => r.userId), ...links.map((r) => `~${r.name}`)];
}

export const toCommentDto = (c: typeof docComment.$inferSelect): PageCommentDto => ({
  id: c.id,
  pageId: c.pageId,
  threadId: c.threadId,
  authorId: c.authorId,
  body: c.body,
  bodyDoc: c.bodyDoc ?? null,
  quote: c.quote,
  resolvedAt: c.resolvedAt?.toISOString() ?? null,
  resolvedBy: c.resolvedBy,
  createdAt: c.createdAt.toISOString(),
  editedAt: c.editedAt?.toISOString() ?? null,
  version: c.version,
});

export async function comments(q: Q, pageId: string): Promise<PageCommentDto[]> {
  const rows = await q.select().from(docComment).where(and(eq(docComment.pageId, pageId), isNull(docComment.deletedAt))).orderBy(asc(docComment.createdAt), asc(docComment.id));
  return rows.map(toCommentDto);
}

/**
 * Audit F10: Seiten, die auf eine Aufgabe verlinken (Aufgaben-Link im Editor: `/p/<projekt>?aufgabe=<id>`). Nur
 * Sichtbares, nicht im Papierkorb.
 */
export async function pagesLinkingTask(q: Q, projectId: string, taskId: string, access?: Access): Promise<TaskLinkDto[]> {
  const rows = await q
    .select({ id: docPage.id, title: docPage.title })
    .from(docPage)
    .innerJoin(schema.docContent, eq(schema.docContent.pageId, docPage.id))
    .where(and(eq(docPage.projectId, projectId), isNull(docPage.archivedAt), sql`${schema.docContent.html} like ${`%aufgabe=${taskId}%`}`, access ? areaCondition(access, docPage.areaId) : undefined))
    .orderBy(desc(docPage.updatedAt))
    .limit(20);
  return rows.map((r) => ({ kind: 'page' as const, id: r.id, topicId: null, title: r.title }));
}

