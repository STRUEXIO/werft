import { and, asc, eq, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import type { LinkCheckDto, LinkLookupDto, LinkTitleDto } from '@werft/contracts';
import { config } from '../../app/config.js';
import type { SessionUser } from '../../app/context.js';
import { forbidden, notFound } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { FetchRefused, fetchPublic, titleOfHtml } from '../../platform/fetchPublic.js';
import { runOperation } from '../../platform/ops.js';
import { seesTool, type Access } from '../access/service.js';
import { getInstance } from '../administration/repository.js';
import { requireInstanceAdmin } from '../workspaces/policy.js';
import * as repo from './repository.js';
import { folderArea } from './service.js';

/** Open pages update the entry (no activity entry – nobody changed anything) */
async function announce(projectId: string, workspaceId: string, fileId: string, actorId: string | null) {
  const dto = await repo.fileDto(db, projectId, fileId);
  if (!dto) return;
  await emitEvent(db as never, { scope: { type: 'project', id: projectId }, workspaceId, type: 'file.changed', actorId, opId: null, entityId: fileId, payload: dto, meta: null, area: await folderArea(db as never, dto.folderId) });
}

/**
 * ADR 0318: fetching link addresses – a personal decision of the instance administration, default off. On: a title
 * suggestion while creating a link and a daily check whether linked pages still answer. The target site then sees the
 * server's address and the Werft user agent; nothing about the person or the project is sent.
 */
export async function lookupEnabled(): Promise<boolean> {
  return (await getInstance())?.linkLookup === true;
}

export async function lookupDto(actor: SessionUser): Promise<LinkLookupDto> {
  requireInstanceAdmin(actor);
  return { enabled: await lookupEnabled() };
}

export async function setLookup(actor: SessionUser, input: { opId: string; enabled: boolean }) {
  requireInstanceAdmin(actor);
  await runOperation({ scope: 'instance', actorId: actor.id, opId: input.opId, kind: 'instance.link-lookup', request: { enabled: input.enabled } }, 200, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('werft.instance'))`);
    const row = await getInstance(tx);
    await tx
      .insert(schema.instanceSettings)
      .values({ id: 'instance', name: row?.name ?? config.instanceName, linkLookup: input.enabled })
      .onConflictDoUpdate({ target: schema.instanceSettings.id, set: { linkLookup: input.enabled } });
    return { enabled: input.enabled };
  });
  return lookupDto(actor);
}

type Ctx = { actor: SessionUser; projectId: string; workspaceId: string; role: string; access: Access };
const requireLinkEditor = (ctx: Ctx) => {
  if (ctx.role === 'guest' || !seesTool(ctx.access, 'files')) throw forbidden();
};

/** Title suggestion for a new link – null when the setting is off, the page has no title or cannot be read */
export async function suggestTitle(ctx: Ctx, url: string): Promise<LinkTitleDto> {
  requireLinkEditor(ctx);
  if (!(await lookupEnabled())) return { title: null };
  try {
    const r = await fetchPublic(url, { maxBytes: 256 * 1024, timeoutMs: 6000 });
    return { title: r.status >= 200 && r.status < 300 && /html/i.test(r.contentType) ? titleOfHtml(r.body) : null };
  } catch {
    return { title: null };
  }
}

/** One check: reachable = an answer below 400, or 401/403/429 (the page exists but wants a sign-in or calm) */
export async function probe(url: string): Promise<Pick<LinkCheckDto, 'ok' | 'status' | 'reason'>> {
  try {
    let r = await fetchPublic(url, { method: 'HEAD', timeoutMs: 8000 });
    // some servers do not know HEAD
    if (r.status === 405 || r.status === 501 || r.status === 400) r = await fetchPublic(url, { method: 'GET', maxBytes: 16 * 1024, timeoutMs: 8000 });
    const ok = (r.status >= 200 && r.status < 400) || r.status === 401 || r.status === 403 || r.status === 429;
    return { ok, status: r.status, reason: ok ? null : r.status === 404 || r.status === 410 ? 'gone' : 'status' };
  } catch (e) {
    const msg = (e as Error).message ?? '';
    const reason = e instanceof FetchRefused || /internen Netz/.test(msg) ? 'blocked' : /ENOTFOUND|EAI_AGAIN/.test(msg) ? 'dns' : /Zeitüberschreitung|ETIMEDOUT/.test(msg) ? 'timeout' : /ECONNREFUSED|ECONNRESET/.test(msg) ? 'refused' : /certificate|SSL|TLS/i.test(msg) ? 'tls' : 'error';
    return { ok: false, status: null, reason };
  }
}

async function saveCheck(versionId: string, prev: LinkCheckDto | null, r: Pick<LinkCheckDto, 'ok' | 'status' | 'reason'>, now: Date): Promise<LinkCheckDto> {
  const check: LinkCheckDto = { ...r, checkedAt: now.toISOString(), brokenSince: r.ok ? null : (prev && !prev.ok && prev.brokenSince) || now.toISOString() };
  await db.update(schema.fileVersion).set({ linkCheck: check }).where(eq(schema.fileVersion.id, versionId));
  return check;
}

/** „Jetzt prüfen“ in the side panel */
export async function checkNow(ctx: Ctx, fileId: string): Promise<LinkCheckDto> {
  requireLinkEditor(ctx);
  if (!(await lookupEnabled())) throw forbidden('Das Prüfen von Links ist in dieser Instanz ausgeschaltet.');
  const f = await repo.fileDto(db, ctx.projectId, fileId, ctx.access, ctx.actor.id);
  // ADR 0363: external files are checked by their service, not as web pages
  if (!f || f.deletedAt || !f.link || f.remote) throw notFound();
  const [row] = await db.select({ id: schema.file.currentVersionId }).from(schema.file).where(eq(schema.file.id, fileId));
  const [v] = await db.select({ id: schema.fileVersion.id, url: schema.fileVersion.linkUrl, check: schema.fileVersion.linkCheck }).from(schema.fileVersion).where(eq(schema.fileVersion.id, row!.id!));
  const check = await saveCheck(v!.id, v!.check ?? null, await probe(v!.url!), new Date());
  await announce(ctx.projectId, ctx.workspaceId, fileId, ctx.actor.id);
  return check;
}

/**
 * Daily round: current versions of links in live projects, oldest check first – unchecked, older than a week, or
 * failing and older than a day. A few per run with a pause in between (polite to the sites, light on the server).
 */
export async function checkLinks(now = new Date(), max = 60, pauseMs = 500): Promise<number> {
  if (!(await lookupEnabled())) return 0;
  const week = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const day = new Date(now.getTime() - 86_400_000).toISOString();
  const due = await db
    .select({ versionId: schema.fileVersion.id, url: schema.fileVersion.linkUrl, check: schema.fileVersion.linkCheck, fileId: schema.file.id, projectId: schema.file.projectId, workspaceId: schema.project.workspaceId })
    .from(schema.file)
    .innerJoin(schema.fileVersion, eq(schema.fileVersion.id, schema.file.currentVersionId))
    .innerJoin(schema.project, eq(schema.project.id, schema.file.projectId))
    .where(
      and(
        isNull(schema.file.deletedAt),
        isNull(schema.project.archivedAt),
        isNull(schema.project.trashedAt),
        isNotNull(schema.fileVersion.linkUrl),
        isNull(schema.fileVersion.remote),
        or(
          isNull(schema.fileVersion.linkCheck),
          lt(sql`${schema.fileVersion.linkCheck}->>'checkedAt'`, week),
          and(sql`(${schema.fileVersion.linkCheck}->>'ok')::boolean is false`, lt(sql`${schema.fileVersion.linkCheck}->>'checkedAt'`, day)),
        ),
      ),
    )
    .orderBy(asc(sql`coalesce(${schema.fileVersion.linkCheck}->>'checkedAt', '')`))
    .limit(max);
  for (const [i, d] of due.entries()) {
    if (i && pauseMs) await new Promise((r) => setTimeout(r, pauseMs));
    const before = d.check ?? null;
    const check = await saveCheck(d.versionId, before, await probe(d.url!), new Date());
    // tell open pages only when the state flips
    if (!before || before.ok !== check.ok) await announce(d.projectId, d.workspaceId, d.fileId, null);
  }
  return due.length;
}

/** ADR 0360: detail views for people without a choice – the instance's default (administration) */
export async function detailDefaultDto(actor: SessionUser) {
  requireInstanceAdmin(actor);
  return { mode: (await getInstance())?.detailDefault === 'full' ? ('full' as const) : ('sheet' as const) };
}
export async function setDetailDefault(actor: SessionUser, input: { opId: string; mode: 'sheet' | 'full' }) {
  requireInstanceAdmin(actor);
  await runOperation({ scope: 'instance', actorId: actor.id, opId: input.opId, kind: 'instance.detail-default', request: { mode: input.mode } }, 200, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('werft.instance'))`);
    const row = await getInstance(tx);
    await tx
      .insert(schema.instanceSettings)
      .values({ id: 'instance', name: row?.name ?? config.instanceName, detailDefault: input.mode })
      .onConflictDoUpdate({ target: schema.instanceSettings.id, set: { detailDefault: input.mode } });
    return { mode: input.mode };
  });
  return detailDefaultDto(actor);
}
