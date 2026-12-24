import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import type { JSONContent } from '@tiptap/core';
import type { PageTransferPreviewDto, PageTransferResultDto } from '@werft/contracts';
import { keyBetween } from '@werft/domain';
import { AppError, forbidden, notFound, projectArchived, unprocessable } from '../../app/errors.js';
import type { SessionUser } from '../../app/context.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { newReaders, stageOf, type Access } from '../access/service.js';
import { revokeLink } from '../shares/service.js';
import * as repo from './repository.js';
import { stateToJson } from './richtext.js';

/**
 * ADR 0141 (Briefing Paket F, Teil 3): eine Seite mit Unterseiten in ein anderes Projekt derselben Arbeitsgruppe
 * verschieben. Identität bleibt (gleiche IDs, Inhalt, Bilder, Kommentare, Versionen wandern über ON UPDATE CASCADE
 * mit). Was im Ziel nicht gilt, steht in der Vorschau und wird gelöst – nie still: Verknüpfungen, Anheftungen,
 * Freigabelinks (beendet), Seitenverweise über die Grenze, Einbettungen und Links auf Inhalte des Quellprojekts.
 * Abnahmen binden eine Seite an ihr Projekt – solche Seiten werden nicht verschoben. Vorschau = Plan (`planKey`).
 */
const { docPage, docContent, docVersion, docComment, docAsset, pageRef, approval, contentLink, projectPin, shareLink, talkDecision, notification, userRecent, projectMember, area, project } = schema;
type Q = Tx | typeof db;
const MAX_PAGES = 300;

export interface PageTransferCtx {
  actor: SessionUser;
  workspaceId: string;
  projectId: string;
  role: string;
  access: Access;
}
interface Target {
  projectId: string;
  workspaceId: string;
  parentId: string | null;
  areaId: string | null;
}

function requireSource(ctx: PageTransferCtx) {
  if (ctx.role === 'guest' || stageOf(ctx.access) !== 'edit') throw forbidden('Verschieben braucht das Recht „Bearbeiten“.');
}

async function target(ctx: PageTransferCtx, input: { targetProjectId: string; targetParentId?: string | null }, q: Q): Promise<Target> {
  if (input.targetProjectId === ctx.projectId) throw unprocessable('Ziel ist dasselbe Projekt – zum Umordnen die Seite im Baum verschieben.', { targetProjectId: ['gleich'] });
  const { requireProject } = await import('../projects/policy.js');
  const r = await requireProject(ctx.actor, input.targetProjectId, 'member', q);
  if (r.project.workspaceId !== ctx.workspaceId) throw notFound();
  if (r.project.archivedAt) throw projectArchived();
  if (r.role === 'guest' || stageOf(r.access) !== 'edit') throw forbidden('Im Zielprojekt brauchst du das Recht „Bearbeiten“.');
  if (!((r.project.settings as { tools?: string[] } | null)?.tools ?? []).includes('docs')) throw unprocessable('Im Zielprojekt sind die Notizen nicht zugeschaltet.', { targetProjectId: ['ohne Notizen'] });
  if (!input.targetParentId) return { projectId: r.project.id, workspaceId: r.project.workspaceId, parentId: null, areaId: null };
  const [p] = await q.select().from(docPage).where(and(eq(docPage.id, input.targetParentId), eq(docPage.projectId, input.targetProjectId)));
  if (!p || p.archivedAt || !r.access.sees(p.areaId)) throw unprocessable('Diese Seite gibt es im Zielprojekt nicht.', { targetParentId: ['unbekannt'] });
  return { projectId: r.project.id, workspaceId: r.project.workspaceId, parentId: p.id, areaId: p.areaId };
}

const count = async (q: Q, tbl: typeof docComment | typeof docVersion, ids: string[]) => ((await q.select({ n: sql<number>`count(*)::int` }).from(tbl).where(and(inArray(tbl.pageId, ids), tbl === docComment ? isNull(docComment.deletedAt) : undefined)))[0]?.n ?? 0);

async function plan(q: Q, ctx: PageTransferCtx, t: Target, rootId: string) {
  const [root] = await q.select().from(docPage).where(and(eq(docPage.id, rootId), eq(docPage.projectId, ctx.projectId)));
  // unbekannt, unsichtbar und gelöscht sehen gleich aus
  if (!root || root.archivedAt || !ctx.access.sees(root.areaId)) throw notFound('Diese Seite gibt es hier nicht (mehr).');
  const ids = await repo.subtree(q, ctx.projectId, rootId);
  if (ids.length > MAX_PAGES) throw unprocessable(`Höchstens ${MAX_PAGES} Seiten auf einmal – bitte einen kleineren Teilbaum wählen.`);
  const rows = await q.select().from(docPage).where(inArray(docPage.id, ids));
  if (t.parentId && ids.includes(t.parentId)) throw unprocessable('Eine Seite lässt sich nicht unter sich selbst verschieben.');
  const byId = new Map(rows.map((r) => [r.id, r]));
  const depth = (id: string) => {
    let d = 0;
    let cur = byId.get(id)?.parentId ?? null;
    while (cur && cur !== root.parentId && byId.has(cur) && d < 100) (d++, (cur = byId.get(cur)!.parentId));
    return d;
  };
  // Baum in Lesereihenfolge (Position je Ebene)
  const ordered: typeof rows = [];
  const walk = (parent: string) => {
    for (const r of rows.filter((x) => x.parentId === parent).sort((a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : 0))) (ordered.push(r), walk(r.id));
  };
  ordered.push(root);
  walk(root.id);
  const blocked: PageTransferPreviewDto['blocked'] = [];
  // Unterseiten in Bereichen, die die ausführende Person nicht sieht, würden unbemerkt mitwandern
  for (const r of rows) if (r.id !== root.id && !ctx.access.sees(r.areaId)) blocked.push({ id: r.id, title: '', reason: 'hidden' });
  const appr = await q.select({ id: approval.targetId }).from(approval).where(and(eq(approval.projectId, ctx.projectId), eq(approval.targetKind, 'page'), inArray(approval.targetId, ids)));
  for (const id of new Set(appr.map((a) => a.id))) blocked.push({ id, title: byId.get(id)!.title, reason: 'approval' });
  const idSet = new Set(ids);
  // Seitenverweise über die Grenze
  const refs = await q.select().from(pageRef).where(or(inArray(pageRef.fromPageId, ids), inArray(pageRef.toPageId, ids)));
  const outIds = [...new Set(refs.filter((r) => idSet.has(r.fromPageId) && !idSet.has(r.toPageId)).map((r) => r.toPageId))];
  const outTitles = outIds.length ? (await q.select({ id: docPage.id, title: docPage.title, areaId: docPage.areaId }).from(docPage).where(inArray(docPage.id, outIds))).map((p) => (ctx.access.sees(p.areaId) ? p.title : '–')).sort() : [];
  const inCount = new Set(refs.filter((r) => !idSet.has(r.fromPageId) && idSet.has(r.toPageId)).map((r) => r.fromPageId)).size;
  // Einbettungen, Bilder und Links auf Inhalte dieses Projekts im Text
  const contents = await q.select({ pageId: docContent.pageId, state: docContent.state, html: docContent.html }).from(docContent).where(inArray(docContent.pageId, ids));
  let embeds = 0;
  let contentLinks = 0;
  const here = `/p/${ctx.projectId}`;
  for (const c of contents) {
    const visit = (n: JSONContent) => {
      if (n.type === 'werftEmbed') embeds++;
      for (const m of n.marks ?? []) if (m.type === 'link' && typeof m.attrs?.href === 'string' && m.attrs.href.includes(here)) contentLinks++;
      (n.content ?? []).forEach(visit);
    };
    visit(stateToJson(c.state));
  }
  const images = (await q.select({ n: sql<number>`count(*)::int` }).from(docAsset).where(inArray(docAsset.pageId, ids)))[0]?.n ?? 0;
  // Verknüpfungen innerhalb des Teilbaums (Seite ↔ Seite) bleiben erhalten, alle anderen werden gelöst
  const linkRows = await q.select().from(contentLink).where(and(eq(contentLink.projectId, ctx.projectId), or(and(eq(contentLink.aKind, 'page'), inArray(contentLink.aId, ids)), and(eq(contentLink.bKind, 'page'), inArray(contentLink.bId, ids)))));
  const inner = (l: (typeof linkRows)[number]) => l.aKind === 'page' && l.bKind === 'page' && idSet.has(l.aId) && idSet.has(l.bId);
  const relations = linkRows.filter((l) => !inner(l)).length;
  const pins = (await q.select({ n: sql<number>`count(*)::int` }).from(projectPin).where(and(eq(projectPin.projectId, ctx.projectId), eq(projectPin.kind, 'page'), inArray(projectPin.targetId, ids))))[0]?.n ?? 0;
  const shares = await q.select({ id: shareLink.id }).from(shareLink).where(and(eq(shareLink.projectId, ctx.projectId), eq(shareLink.kind, 'page'), inArray(shareLink.targetId, ids), isNull(shareLink.revokedAt)));
  const talkRefs = (await q.select({ n: sql<number>`count(*)::int` }).from(talkDecision).where(and(eq(talkDecision.refKind, 'page'), inArray(talkDecision.refId, ids))))[0]?.n ?? 0;
  // Wissenspflege: Verantwortliche ohne Zugang im Ziel (keine Gäste)
  const members = new Set((await q.select({ u: projectMember.userId, role: projectMember.role }).from(projectMember).where(eq(projectMember.projectId, t.projectId))).filter((m) => m.role !== 'guest').map((m) => m.u));
  const lostReviewers = [...new Set(rows.map((r) => r.reviewOwnerId).filter((u): u is string => !!u && !members.has(u)))];
  const reviewers = lostReviewers.length ? (await q.select({ name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, lostReviewers))).map((u) => u.name).sort() : [];
  // N01 (Nachprüfung 0.139.1): Leserkreis vorher/nachher je Person – Mitgliedschaften, Teams, Bereichsregeln und
  // Gastprofile über dieselbe Regel wie das Lesen (`accessFor`). „Allgemein“ heißt allgemein in DIESER Insel.
  const newReaderIds = await newReaders(q, ctx.projectId, rows.map((r) => r.areaId), t.projectId, t.areaId);
  const wider = newReaderIds.length > 0;
  const [src] = await q.select({ home: sql<string | null>`${project.settings}->>'docsHome'` }).from(project).where(eq(project.id, ctx.projectId));
  const preview: PageTransferPreviewDto = {
    pages: ordered.map((r) => ({ id: r.id, title: r.title, depth: depth(r.id) })),
    blocked,
    planKey: '',
    wider,
    carried: { pages: ids.length, images, comments: await count(q, docComment, ids), versions: await count(q, docVersion, ids) },
    lost: { pageLinksOut: outTitles, pageLinksIn: inCount, embeds, contentLinks, relations, pins, shares: shares.length, talkRefs, reviewers },
    home: !!src?.home && idSet.has(src.home),
    newReaders: newReaderIds.length,
    confirmLoss: false,
  };
  preview.confirmLoss = hasLoss(preview);
  // Rechteänderungen zwischen Vorschau und Ausführung machen den Plan ungültig (Personen-IDs nur im Schlüssel, nie in der Ausgabe)
  preview.planKey = createHash('sha256').update(JSON.stringify({ ...preview, planKey: '', readers: newReaderIds })).digest('hex').slice(0, 32);
  return { preview, root, ids, rows, shares: shares.map((s) => s.id), members };
}

/**
 * N02: die EINE Verlustdefinition – Vorschau (`confirmLoss`), Oberfläche und Ausführung nutzen sie. Jede gelöste
 * Verbindung, Anheftung, Entscheidungsreferenz, Freigabe oder Startseite verlangt die ausdrückliche Bestätigung.
 */
export const hasLoss = (p: Omit<PageTransferPreviewDto, 'confirmLoss'>) =>
  p.lost.pageLinksOut.length > 0 || p.lost.pageLinksIn > 0 || p.lost.embeds > 0 || p.lost.contentLinks > 0 || p.lost.relations > 0 || p.lost.pins > 0 || p.lost.shares > 0 || p.lost.talkRefs > 0 || p.lost.reviewers.length > 0 || p.home;



export async function previewPages(ctx: PageTransferCtx, rootId: string, input: { targetProjectId: string; targetParentId?: string | null }): Promise<PageTransferPreviewDto> {
  requireSource(ctx);
  const t = await target(ctx, input, db);
  return (await plan(db, ctx, t, rootId)).preview;
}

export async function transferPages(ctx: PageTransferCtx, rootId: string, input: { opId: string; targetProjectId: string; targetParentId?: string | null; allowWider?: boolean; allowLoss?: boolean; expectedPlan?: string }) {
  requireSource(ctx);
  const { opId, ...request } = input;
  return runOperation<PageTransferResultDto & { ids: string[] }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'page.transfer', request: { rootId, ...request } }, 200, async (tx) => {
    const t = await target(ctx, input, tx);
    // Sperrreihenfolge: Quellprojekt (Startseite, Verweise), dann Seiten der Quelle
    await tx.select({ id: project.id }).from(project).where(eq(project.id, ctx.projectId)).for('update');
    await tx.select({ id: docPage.id }).from(docPage).where(inArray(docPage.id, await repo.subtree(tx, ctx.projectId, rootId))).for('update');
    const p = await plan(tx, ctx, t, rootId);
    if (input.expectedPlan && input.expectedPlan !== p.preview.planKey) throw new AppError(409, 'plan_changed', 'Seit der Vorschau hat sich etwas geändert – bitte die neue Vorschau prüfen.', { current: p.preview });
    if (p.preview.blocked.length) throw unprocessable('Nicht alle Seiten lassen sich verschieben – siehe Vorschau.', { pageId: p.preview.blocked.map((b) => `${b.title || '–'}: ${b.reason}`) });
    if (hasLoss(p.preview) && !input.allowLoss) throw unprocessable('Einiges funktioniert im Ziel nicht mehr (siehe Vorschau). Bitte ausdrücklich bestätigen.', { allowLoss: ['bestätigen'] });
    if (p.preview.wider && !input.allowWider) throw unprocessable(`Im Ziel sehen ${p.preview.newReaders === 1 ? 'eine weitere Person' : `${p.preview.newReaders} weitere Personen`} diese Seiten. Bitte ausdrücklich bestätigen.`, { allowWider: ['bestätigen'] });
    const ids = p.ids;
    const sourceArea = p.root.areaId;
    // 1. Was im Ziel nicht gilt, vorher lösen
    for (const id of p.shares) await revokeLink(tx, ctx.actor.id, id, opId);
    const inSub = and(eq(contentLink.aKind, 'page'), inArray(contentLink.aId, ids), eq(contentLink.bKind, 'page'), inArray(contentLink.bId, ids));
    await tx.delete(contentLink).where(and(eq(contentLink.projectId, ctx.projectId), or(and(eq(contentLink.aKind, 'page'), inArray(contentLink.aId, ids)), and(eq(contentLink.bKind, 'page'), inArray(contentLink.bId, ids))), sql`not (${inSub})`));
    await tx.update(contentLink).set({ projectId: t.projectId, workspaceId: t.workspaceId }).where(and(eq(contentLink.projectId, ctx.projectId), inSub));
    await tx.delete(projectPin).where(and(eq(projectPin.projectId, ctx.projectId), eq(projectPin.kind, 'page'), inArray(projectPin.targetId, ids)));
    await tx.delete(notification).where(inArray(notification.pageId, ids));
    await tx.delete(userRecent).where(and(eq(userRecent.kind, 'page'), inArray(userRecent.targetId, ids)));
    await tx.delete(pageRef).where(or(and(inArray(pageRef.fromPageId, ids), sql`not ${inArray(pageRef.toPageId, ids)}`), and(inArray(pageRef.toPageId, ids), sql`not ${inArray(pageRef.fromPageId, ids)}`)));
    await tx.update(pageRef).set({ projectId: t.projectId }).where(inArray(pageRef.fromPageId, ids));
    if (p.preview.home) await tx.execute(sql`update project set settings = settings - 'docsHome' where id = ${ctx.projectId}`);
    // 2. Verschieben – eine Anweisung für den ganzen Teilbaum (Selbstbezug wird am Ende der Anweisung geprüft), Wurzel ans
    // Ende unter der Ziel-Seite; Bereich folgt dem Ziel (Trigger reichen ihn nach unten weiter)
    const [last] = await tx.select({ position: docPage.position }).from(docPage).where(and(eq(docPage.projectId, t.projectId), t.parentId ? eq(docPage.parentId, t.parentId) : isNull(docPage.parentId))).orderBy(desc(docPage.position)).limit(1);
    const pos = keyBetween(last?.position ?? null, null);
    const lostOwners = [...new Set(p.rows.map((r) => r.reviewOwnerId).filter((u): u is string => !!u && !p.members.has(u)))];
    await tx.execute(sql`update ${docPage} set
      project_id = ${t.projectId},
      parent_id = case when id = ${rootId} then ${t.parentId}::uuid else parent_id end,
      position = case when id = ${rootId} then ${pos} else position end collate "C",
      area_id = ${t.areaId}::uuid,
      review_owner_id = case when review_owner_id in (${sql.join([...lostOwners, ''].map((u) => sql`${u}`), sql`, `)}) then null else review_owner_id end,
      version = version + 1, updated_at = now()
      where id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`);
    // 3. Beide Projekte: Quelle entfernt den Teilbaum, Ziel bekommt die Seiten; Verlauf nennt nur die Anzahl (Insel)
    await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'page.removed', actorId: ctx.actor.id, opId, entityId: rootId, area: sourceArea, payload: { id: rootId, ids }, meta: { action: 'pages-moved-out', name: String(ids.length) } });
    const moved = await tx.select().from(docPage).where(inArray(docPage.id, ids)).orderBy(asc(docPage.position));
    for (const r of moved) await emitEvent(tx, { scope: { type: 'project', id: t.projectId }, workspaceId: t.workspaceId, type: 'page.changed', actorId: ctx.actor.id, opId, entityId: r.id, area: r.areaId, payload: repo.toPageDto(r), ...(r.id === rootId ? { meta: { action: 'pages-moved-in', name: String(ids.length) } } : {}) });
    await tx.update(project).set({ lastActivityAt: new Date() }).where(inArray(project.id, [ctx.projectId, t.projectId]));
    return { moved: ids.length, rootId, ids };
  });
}
