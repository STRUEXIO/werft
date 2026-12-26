import { guestNumbers } from '../people/seating.js';
import { policyAllows, requirePolicy } from '../policies/rules.js';
import { assertMaterialScope, materialScopeOf } from './materialPolicy.js';
import { maxUploadBytes } from '../../platform/files.js';
import { emptyTaskScope, taskContent, taskFiles, type FileKind } from './taskContent.js';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { JSONContent } from '@tiptap/core';
import { journalShareScopeSchema, type AudienceDto, type CreateShareInput, type JournalShareScope, type PublicJournalPage, type PublicRunSheetDto, type PublicShareDto, type SharedPlanDto, type ShareAccessDto, type ShareLinkDto, type TaskShareScope, type UpdateShareInput } from '@werft/contracts';
import { addDays, INLINE_IMAGE_TYPES, todayIn, type ShareKind } from '@werft/domain';
import { instanceLimits } from '../../platform/limits.js';
import { config } from '../../app/config.js';
import { AppError, forbidden, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { accessFor, areaOf, covers, publicAccess, seesTask, stageOf, visibleAreas, type Access, seesTool, toolOfKind } from '../access/service.js';
import * as journal from '../journal/public.js';
import { backgroundBytes as planBackgroundBytes, dtos as planDtos, fileName as planFileName, pdfOf as planPdfOf } from '../plans/service.js';
import { fileName as runSheetFileName, renderPdf as renderRunSheetPdf, tableFile as runSheetTable } from '../runsheets/service.js';
import { publicBrand } from '../administration/publicBrand.js';
import { jsonToHtml, stateToJson } from '../docs/richtext.js';
import { projectSettings } from '../projects/repository.js';
import type { ProjectCtx } from '../tasks/service.js';

/**
 * Share links (P20, ADR 0023): Page, file or task without account readable. Every retrieval checks: link active
 * and not expired, parts in the project not switched off, project not archived, content there and not in an
 * area “only for the team”.
 */
const { shareLink, shareAccess, project } = schema;
const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;
type Ctx = ProjectCtx & { role: string };
type Q = Tx | typeof db;

/* ---------- Secrets ---------- */

const key = createHash('sha256').update(`${config.secret}:share-link`).digest();
export const hash = (token: string) => createHash('sha256').update(token).digest('hex');

export function seal(token: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(token, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), body].map((b) => b.toString('base64url')).join('.');
}

export function unseal(sealed: string): string {
  const [iv, tag, body] = sealed.split('.').map((x) => Buffer.from(x, 'base64url'));
  const d = createDecipheriv('aes-256-gcm', key, iv!);
  d.setAuthTag(tag!);
  return Buffer.concat([d.update(body!), d.final()]).toString('utf8');
}

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString('base64url')}:${(await scrypt(pw, salt, 32)).toString('base64url')}`;
}

export async function checkPassword(pw: string, stored: string): Promise<boolean> {
  const [salt, h] = stored.split(':');
  const got = await scrypt(pw, Buffer.from(salt!, 'base64url'), 32);
  const want = Buffer.from(h!, 'base64url');
  return got.length === want.length && timingSafeEqual(got, want);
}

/** Correct password: ID for 12 hours, linked to link and password (new password = all out) */
const PASS_MS = 12 * 3_600_000;
function passFor(linkId: string, pwHash: string, exp = Date.now() + PASS_MS): string {
  const sig = createHmac('sha256', key).update(`${linkId}:${pwHash}:${exp}`).digest('base64url');
  return `${exp.toString(36)}.${sig}`;
}
function passOk(linkId: string, pwHash: string, pass: string | undefined): boolean {
  if (!pass) return false;
  const [e, sig] = pass.split('.');
  const exp = parseInt(e ?? '', 36);
  if (!sig || !Number.isFinite(exp) || exp < Date.now()) return false;
  const want = Buffer.from(passFor(linkId, pwHash, exp).split('.')[1]!);
  const got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got);
}

const today = () => todayIn(config.timeZone);
/**
 * 0.154 (ADR 0156): Specifications of the instance for new Share links – Standard runtime and longest runtime.
 * Existing links remain unaffected; any subsequent change to the expiry must not exceed the longest runtime.
 */
function linkExpiry(requested: string | null): string | null {
  const l = instanceLimits();
  const max = l.shareMaxDays ? addDays(today(), l.shareMaxDays) : null;
  if (requested && max && requested > max) throw unprocessable(`Freigabelinks laufen in dieser Instanz höchstens ${l.shareMaxDays} Tage.`, { expiresOn: ['zu lang'] });
  if (requested) return requested;
  if (l.shareDefaultDays) return addDays(today(), l.shareDefaultDays);
  return max;
}
const urlOf = (token: string) => `${config.publicUrl}/s/${token}`;

/* ---------- Content ---------- */

interface Target {
  projectId: string;
  areaId: string | null;
  title: string;
  gone: boolean;
}

async function target(q: Q, kind: ShareKind, id: string): Promise<Target | null> {
  const s = schema;
  // ADR 0214: Journal links point to the project (whole journal) or a section (including sub-sections)
  if (kind === 'journal') {
    const [p] = await q.select({ id: project.id }).from(project).where(eq(project.id, id));
    if (p) return { projectId: p.id, areaId: null, title: 'Projektjournal', gone: false };
    const [a] = await q.select({ projectId: s.area.projectId, name: s.area.name }).from(s.area).where(eq(s.area.id, id));
    return a ? { projectId: a.projectId, areaId: id, title: `Projektjournal · ${a.name}`, gone: false } : null;
  }
  const where = areaOf(q, kind, id);
  const a = await where;
  if (!a) return null;
  if (kind === 'page') {
    const [r] = await q.select({ t: s.docPage.title, gone: s.docPage.archivedAt }).from(s.docPage).where(eq(s.docPage.id, id));
    return r ? { ...a, title: r.t || 'Ohne Titel', gone: !!r.gone } : null;
  }
  if (kind === 'folder') {
    const [r] = await q.select({ title: s.folder.name }).from(s.folder).where(and(eq(s.folder.id, id), eq(s.folder.projectId, a.projectId)));
    return r ? { ...a, title: r.title, gone: false } : null;
  }
  if (kind === 'file') {
    const [r] = await q.select({ t: s.file.name, gone: s.file.deletedAt }).from(s.file).where(eq(s.file.id, id));
    return r ? { ...a, title: r.t, gone: !!r.gone } : null;
  }
  if (kind === 'runsheet') {
    const [r] = await q.select({ t: s.runSheet.title }).from(s.runSheet).where(eq(s.runSheet.id, id));
    return r ? { ...a, title: r.t, gone: false } : null;
  }
  if (kind === 'plan') {
    const [r] = await q.select({ t: s.projectPlan.title }).from(s.projectPlan).where(eq(s.projectPlan.id, id));
    return r ? { ...a, title: r.t, gone: false } : null;
  }
  const [r] = await q.select({ t: s.task.title, gone: s.task.archivedAt }).from(s.task).where(eq(s.task.id, id));
  return r ? { ...a, title: r.t, gone: !!r.gone } : null;
}

/** Is the area (or an area above) “only for the team”? such content never becomes public. */
async function teamOnly(q: Q, projectId: string, areaId: string | null): Promise<boolean> {
  if (!areaId) return false;
  const rows = await q.select({ id: schema.area.id, parentId: schema.area.parentId, visibility: schema.area.visibility }).from(schema.area).where(eq(schema.area.projectId, projectId));
  return !visibleAreas(rows, new Set()).has(areaId);
}

function mayShare(settings: ReturnType<typeof projectSettings>, role: string): boolean {
  if (role === 'guest' || settings.sharing === 'off') return false;
  return settings.sharing === 'members' || role === 'lead';
}

async function toDto(q: Q, row: typeof shareLink.$inferSelect, ctx: Ctx, title: string, log = false): Promise<ShareLinkDto> {
  const [u] = row.createdBy ? await q.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, row.createdBy)) : [];
  const dto: ShareLinkDto = {
    id: row.id,
    version: row.version,
    taskScope: row.taskScope ?? emptyTaskScope,
    materialScope: row.kind === 'file' || row.kind === 'folder' ? materialScopeOf(row) : null,
    fileVersionId: row.kind === 'file' ? row.fileVersionId : null,
    journalScope: row.kind === 'journal' ? row.journalScope ?? defaultJournalScope() : null,
    label: row.label,
    kind: row.kind,
    targetId: row.targetId,
    title,
    url: urlOf(unseal(row.tokenSealed)),
    createdBy: row.createdBy,
    createdByName: u?.name ?? null,
    createdAt: row.createdAt.toISOString(),
    expiresOn: row.expiresOn,
    expired: !!row.expiresOn && row.expiresOn < today(),
    hasPassword: !!row.passwordHash,
    edit: row.edit,
    accessCount: row.accessCount,
    lastAccessAt: row.lastAccessAt?.toISOString() ?? null,
    canManage: ctx.role === 'lead' || row.createdBy === ctx.actor.id,
  };
  if (log) {
    const entries = await q.select({ at: shareAccess.at, result: shareAccess.result, name: shareAccess.name }).from(shareAccess).where(eq(shareAccess.linkId, row.id)).orderBy(desc(shareAccess.at)).limit(50);
    dto.log = entries.map((e): ShareAccessDto => ({ at: e.at.toISOString(), result: e.result, ...(e.name ? { name: e.name } : {}) }));
  }
  return dto;
}

/** Active links of the project that the person sees (optional for content) */
export async function list(ctx: Ctx, targetId?: string, kind?: ShareKind): Promise<ShareLinkDto[]> {
  const rows = await db
    .select()
    .from(shareLink)
    .where(and(eq(shareLink.projectId, ctx.projectId), isNull(shareLink.revokedAt), targetId ? eq(shareLink.targetId, targetId) : undefined, kind ? eq(shareLink.kind, kind) : undefined))
    .orderBy(desc(shareLink.createdAt));
  const out: ShareLinkDto[] = [];
  for (const r of rows) {
    const t = await target(db, r.kind, r.targetId);
    if (!t || t.gone || !sees(ctx.access, t.areaId)) continue;
    out.push(await toDto(db, r, ctx, t.title, !!targetId || kind === 'journal'));
  }
  return out;
}

const sees = (access: Access | undefined, areaId: string | null) => !access || access.sees(areaId);

async function emitShare(tx: Tx, ctx: Ctx, opId: string, id: string, area: string | null, meta: { action: 'shared' | 'unshared'; name: string } | null) {
  await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'share.changed', actorId: ctx.actor.id, opId, entityId: id, area, payload: { id }, meta });
}

export const defaultJournalScope = (): JournalShareScope => journalShareScopeSchema.parse({});
const journalOn = (p: typeof project.$inferSelect) => (projectSettings(p).tools as string[]).includes('journal');
/** ADR 0342: run sheet links rest while the events tool is off */
const eventsOn = (p: typeof project.$inferSelect) => (projectSettings(p).tools as string[]).includes('events');
/** ADR 0357: plan links rest while the plans tool is off */
const plansOn = (p: typeof project.$inferSelect) => (projectSettings(p).tools as string[]).includes('plans');

/** ADR 0214: Who creates or extends a journal link, must see everything that the link shows publicly. */
async function assertJournalCovered(q: Q, ctx: Ctx, t: Target) {
  if (!covers(ctx.access, await publicAccess(q, ctx.projectId, t.areaId))) throw forbidden('Dieser Link würde Bereiche zeigen, die du selbst nicht siehst. Teile einen einzelnen Bereich.');
}

/**
 * Create a link; an existing active link to the same content is withdrawn (new address).Exception Journal (ADR
 * 0214): several links per destination, per recipient group with its own scope and its own name.
 */
export async function create(ctx: Ctx, input: CreateShareInput) {
  await requirePolicy(ctx.workspaceId, 'shareLinks');
  const { opId, password, ...rest } = input;
  return runOperation<ShareLinkDto>(
    { scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'share.create', request: { projectId: ctx.projectId, ...rest, password: password ? 'gesetzt' : null } },
    201,
    async (tx) => {
      const [p] = await tx.select().from(project).where(eq(project.id, ctx.projectId));
      if (!p || !mayShare(projectSettings(p), ctx.role)) throw forbidden('Teilen per Link ist in diesem Projekt nicht freigegeben.');
      const t = await target(tx, input.kind, input.targetId);
      if (!t || t.projectId !== ctx.projectId || t.gone || !sees(ctx.access, t.areaId)) throw notFound();
      if (await teamOnly(tx, ctx.projectId, t.areaId)) throw unprocessable('Inhalte aus Bereichen „nur fürs Team“ lassen sich nicht öffentlich teilen.');
      if (input.expiresOn && input.expiresOn < today()) throw unprocessable('Der Ablauf liegt in der Vergangenheit.', { expiresOn: ['vergangen'] });
      if (input.edit && input.kind !== 'page') throw unprocessable('Mitschreiben per Link gibt es nur für Seiten.', { edit: ['nur Seiten'] });
      if (input.taskScope && input.kind !== 'task') throw unprocessable('Der Aufgabenumfang gilt nur für Aufgaben.');
      if (input.fileVersionId && input.kind !== 'file') throw unprocessable('Eine feste Fassung gilt nur für einzelne Dateien.');
      if (input.fileVersionId) await requireFileVersion(tx, input.targetId, input.fileVersionId);
      if (input.journalScope && input.kind !== 'journal') throw unprocessable('Der Journalumfang gilt nur für das Projektjournal.');
      await assertMaterialScope(tx, ctx, input.kind, t, input.materialScope);
      if (input.kind === 'runsheet' && !eventsOn(p)) throw unprocessable('Termine sind in diesem Projekt nicht zugeschaltet.');
      if (input.kind === 'plan' && !plansOn(p)) throw unprocessable('Pläne sind in diesem Projekt nicht zugeschaltet.');
      if (input.kind === 'journal') {
        if (!journalOn(p)) throw unprocessable('Das Projektjournal ist in diesem Projekt nicht zugeschaltet.');
        await assertJournalCovered(tx, ctx, t);
      } else {
        const old = await tx.select({ id: shareLink.id }).from(shareLink).where(and(eq(shareLink.targetId, input.targetId), isNull(shareLink.revokedAt)));
        await tx.update(shareLink).set({ revokedAt: new Date() }).where(and(eq(shareLink.targetId, input.targetId), isNull(shareLink.revokedAt)));
        dropAfterCommit(old.map((o) => o.id));
      }
      const token = randomBytes(24).toString('base64url');
      const [row] = await tx
        .insert(shareLink)
        .values({
          workspaceId: ctx.workspaceId,
          projectId: ctx.projectId,
          kind: input.kind,
          targetId: input.targetId,
          tokenHash: hash(token),
          tokenSealed: seal(token),
          passwordHash: password ? await hashPassword(password) : null,
          expiresOn: linkExpiry(input.expiresOn),
          edit: input.edit,
          taskScope: input.kind === 'task' ? input.taskScope ?? emptyTaskScope : null,
          materialScope: input.materialScope ?? null,
          fileVersionId: input.kind === 'file' ? input.fileVersionId ?? null : null,
          journalScope: input.kind === 'journal' ? input.journalScope ?? defaultJournalScope() : null,
          label: input.label || null,
          createdBy: ctx.actor.id,
        })
        .returning();
      await emitShare(tx, ctx, opId, row!.id, t.areaId, { action: 'shared', name: t.title });
      return toDto(tx, row!, ctx, t.title);
    },
  );
}

async function managed(tx: Tx, ctx: Ctx, id: string) {
  const [row] = await tx.select().from(shareLink).where(and(eq(shareLink.id, id), eq(shareLink.projectId, ctx.projectId), isNull(shareLink.revokedAt))).for('update');
  if (!row) throw notFound('Diesen Link gibt es nicht mehr.');
  const t = await target(tx, row.kind, row.targetId);
  if (!t || !sees(ctx.access, t.areaId)) throw notFound();
  if (ctx.role !== 'lead' && row.createdBy !== ctx.actor.id) throw forbidden('Ändern und zurückziehen darf, wer den Link erzeugt hat, und die Projektleitung.');
  return { row, title: t.title, area: t.areaId };
}

export async function update(ctx: Ctx, id: string, input: UpdateShareInput) {
  const { opId, patch } = input;
  return runOperation<ShareLinkDto>(
    { scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'share.update', request: { id, expiresOn: patch.expiresOn, password: patch.password === undefined ? undefined : patch.password ? 'gesetzt' : null, edit: patch.edit, taskScope: patch.taskScope, materialScope: patch.materialScope, fileVersionId: patch.fileVersionId, journalScope: patch.journalScope, label: patch.label, expectedVersion: input.expectedVersion } },
    200,
    async (tx) => {
      const { row, title, area } = await managed(tx, ctx, id);
      if (patch.materialScope) {
        if (!input.expectedVersion) throw unprocessable('Dateirechte benötigen die aktuelle Link-Version.');
        const t = await target(tx, row.kind, row.targetId);
        const [p] = await tx.select().from(project).where(eq(project.id, ctx.projectId));
        if (!t || t.gone || !p || !mayShare(projectSettings(p), ctx.role) || await teamOnly(tx, ctx.projectId, t.areaId)) throw notFound();
        await assertMaterialScope(tx, ctx, row.kind, t, patch.materialScope);
      }
      if (patch.fileVersionId !== undefined) {
        if (row.kind !== 'file' || !input.expectedVersion) throw unprocessable('Eine feste Fassung benötigt einen aktuellen Dateilink.');
        if (patch.fileVersionId) await requireFileVersion(tx, row.targetId, patch.fileVersionId);
      }
      if (patch.taskScope && (row.kind !== 'task' || !input.expectedVersion)) throw unprocessable('Aufgabenumfang benötigt die aktuelle Link-Version.');
      if (patch.journalScope && (row.kind !== 'journal' || !input.expectedVersion)) throw unprocessable('Journalumfang benötigt die aktuelle Link-Version.');
      if (input.expectedVersion !== undefined && row.version !== input.expectedVersion) throw versionConflict(await toDto(tx, row, ctx, title));
      if (patch.taskScope || patch.journalScope) {
        const [p] = await tx.select().from(project).where(eq(project.id, ctx.projectId));
        if (!p || !mayShare(projectSettings(p), ctx.role)) throw forbidden('Teilen per Link ist in diesem Projekt nicht freigegeben.');
        const t = await target(tx, row.kind, row.targetId);
        if (!t || t.gone || await teamOnly(tx, ctx.projectId, area)) throw notFound();
        if (patch.journalScope) await assertJournalCovered(tx, ctx, t);
      }
      if (patch.expiresOn && patch.expiresOn < today()) throw unprocessable('Der Ablauf liegt in der Vergangenheit.', { expiresOn: ['vergangen'] });
      if (patch.expiresOn !== undefined && (patch.expiresOn || instanceLimits().shareMaxDays)) patch.expiresOn = linkExpiry(patch.expiresOn);
      if (patch.edit && row.kind !== 'page') throw unprocessable('Mitschreiben per Link gibt es nur für Seiten.', { edit: ['nur Seiten'] });
      const [u] = await tx
        .update(shareLink)
        .set({
          version: row.version + 1,
          ...(patch.taskScope ? { taskScope: patch.taskScope } : {}),
          ...(patch.materialScope ? { materialScope: patch.materialScope } : {}),
          ...(patch.fileVersionId !== undefined ? { fileVersionId: patch.fileVersionId } : {}),
          ...(patch.journalScope ? { journalScope: patch.journalScope } : {}),
          ...(patch.label !== undefined ? { label: patch.label || null } : {}),
          ...(patch.expiresOn !== undefined ? { expiresOn: patch.expiresOn } : {}),
          ...(patch.password !== undefined ? { passwordHash: patch.password ? await hashPassword(patch.password) : null } : {}),
          ...(patch.edit !== undefined ? { edit: patch.edit } : {}),
        })
        .where(eq(shareLink.id, row.id))
        .returning();
      await emitShare(tx, ctx, opId, id, area, null);
      // Anyone who is currently writing via the link, logs in again (new password, no more writing...)
      dropAfterCommit([id]);
      return toDto(tx, u!, ctx, title, true);
    },
  );
}

export async function revoke(ctx: Ctx, id: string, opId: string) {
  return runOperation<{ revoked: true }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'share.revoke', request: { id } }, 200, async (tx) => {
    const { row, title, area } = await managed(tx, ctx, id);
    await tx.update(shareLink).set({ revokedAt: new Date() }).where(eq(shareLink.id, row.id));
    await emitShare(tx, ctx, opId, id, area, { action: 'unshared', name: title });
    dropAfterCommit([id]);
    return { revoked: true as const };
  });
}

export async function get(ctx: Ctx, id: string): Promise<ShareLinkDto> {
  const [row] = await db.select().from(shareLink).where(and(eq(shareLink.id, id), eq(shareLink.projectId, ctx.projectId), isNull(shareLink.revokedAt)));
  if (!row) throw notFound();
  const t = await target(db, row.kind, row.targetId);
  if (!t || t.gone || !sees(ctx.access, t.areaId)) throw notFound();
  return toDto(db, row, ctx, t.title, true);
}

/* ---------- Public ---------- */

interface Resolved {
  link: typeof shareLink.$inferSelect;
  target: Target;
  projectName: string;
}

/** Does this link apply right now? null = 404 (unknown, retracted, expired, disabled, contents hidden or hidden) */
export async function resolve(token: string, q: Q = db): Promise<Resolved | null> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  const [link] = await q.select().from(shareLink).where(eq(shareLink.tokenHash, hash(token)));
  if (!link || link.revokedAt || (link.expiresOn && link.expiresOn < today())) return null;
  const [p] = await q.select().from(project).where(eq(project.id, link.projectId));
  // W10: Emergency block applies to the access decision – no retrieval, no download, no transcript
  if (!p || p.archivedAt || projectSettings(p).sharing === 'off' || p.settings?.externalLock) return null;
  // ADR 0282: policy off = existing links rest as well
  if (!(await policyAllows(p.workspaceId, 'shareLinks', q))) return null;
  const t = await target(q, link.kind, link.targetId);
  if (!t || t.gone || t.projectId !== link.projectId || (await teamOnly(q, link.projectId, t.areaId))) return null;
  // ADR 0214: Journal links rest while the tool is turned off
  if (link.kind === 'journal' && !journalOn(p)) return null;
  if (link.kind === 'runsheet' && !eventsOn(p)) return null;
  if (link.kind === 'plan' && !plansOn(p)) return null;
  if (link.kind === 'file' || link.kind === 'folder') {
    const [ws] = await q.select({ archivedAt: schema.workspace.archivedAt }).from(schema.workspace).where(eq(schema.workspace.id, p.workspaceId));
    if (!ws || ws.archivedAt || p.trashedAt || ((link.kind==='folder'||link.materialScope) && !projectSettings(p).tools.includes('files'))) return null;
  }
  return { link, target: t, projectName: p.name };
}

export function requirePass(r: Resolved, pass: string | undefined) {
  if (r.link.passwordHash && !passOk(r.link.id, r.link.passwordHash, pass)) throw new AppError(401, 'password_required', 'Dieser Link ist mit einem Passwort geschützt.');
}

export async function record(linkId: string, result: 'view' | 'download' | 'denied' | 'upload') {
  await db.transaction(async (tx) => {
    await tx.insert(shareAccess).values({ linkId, result });
    if (result !== 'denied') await tx.update(shareLink).set({ accessCount: sql`${shareLink.accessCount} + 1`, lastAccessAt: new Date() }).where(eq(shareLink.id, linkId));
    // Limit protocol: the last 200 entries are sufficient
    await tx.execute(sql`delete from ${shareAccess} where link_id = ${linkId} and id not in (select id from ${shareAccess} where link_id = ${linkId} order by at desc limit 200)`);
  });
}

export async function unlock(token: string, password: string): Promise<{ pass: string } | null> {
  const r = await resolve(token);
  if (!r) return null;
  if (!r.link.passwordHash) return { pass: '' };
  if (!(await checkPassword(password, r.link.passwordHash))) {
    await record(r.link.id, 'denied');
    throw new AppError(403, 'password_wrong', 'Das Passwort stimmt nicht.');
  }
  return { pass: passFor(r.link.id, r.link.passwordHash) };
}

export async function view(token: string, pass: string | undefined): Promise<PublicShareDto | null> {
  const r = await resolve(token);
  if (!r) return null;
  requirePass(r, pass);
  const q = pass ? `?p=${encodeURIComponent(pass)}` : '';
  const base = { kind: r.link.kind, title: r.target.title, project: r.projectName, brand: await publicBrand(r.link.projectId) };
  let dto: PublicShareDto;
  if (r.link.kind === 'page') {
    const [c] = await db.select().from(schema.docContent).where(eq(schema.docContent.pageId, r.link.targetId));
    const [pg] = await db.select({ updatedAt: schema.docPage.updatedAt }).from(schema.docPage).where(eq(schema.docPage.id, r.link.targetId));
    const json = publicJson(stateToJson(c?.state ?? null), (asset) => `/api/s/${token}/assets/${asset}${q}`);
    dto = { ...base, page: { html: jsonToHtml(json), updatedAt: (pg?.updatedAt ?? new Date()).toISOString(), edit: r.link.edit, pageId: r.link.targetId } };
  } else if (r.link.kind === 'journal') {
    dto = { ...base, title: r.link.label || r.target.title, journal: await journal.info(await journalSource(r)) };
  } else if (r.link.kind === 'runsheet') {
    const data = await runSheetOf(token, pass, r);
    if (!data) return null;
    dto = { ...base, runsheet: data };
  } else if (r.link.kind === 'plan') {
    const data = await planOf(token, pass, r);
    if (!data) return null;
    dto = { ...base, plan: data };
  } else if (r.link.kind === 'task') {
    const urls = (kind: FileKind, id: string) => {
      const base = `/api/s/${token}/task-files/${kind}/${id}`;
      return { downloadUrl: `${base}${q}`, previewUrl: `${base}${q}${q ? '&' : '?'}inline=1`, officeUrl: `${base}/preview${q}`, officePdfUrl: `${base}/preview.pdf${q}` };
    };
    dto = { ...base, task: await taskContent(r.link.projectId, r.link.targetId, r.link.taskScope ?? emptyTaskScope, urls) };
  } else if (r.link.kind === 'folder') {
    dto = { ...base, material: { scope: materialScopeOf(r.link), maxUploadBytes: maxUploadBytes(), folder: true } };
  } else {
    const v = await currentVersion(r.link.targetId, r.link.fileVersionId);
    if (!v) return null;
    const image = (INLINE_IMAGE_TYPES as readonly string[]).includes(v.mime);
    dto = {
      ...base,
      material: { scope: materialScopeOf(r.link), maxUploadBytes: maxUploadBytes(), folder: false },
      file: { size: v.size, mime: v.mime, image, downloadUrl: `/api/s/${token}/download${q}`, previewUrl: image ? `/api/s/${token}/download${q}${q ? '&' : '?'}inline=1` : null },
    };
  }
  await record(r.link.id, 'view');
  return dto;
}

/** ADR 0342: the run sheet behind a link – no member names, no area; `dataUrl` polls without counting a visit */
async function runSheetOf(token: string, pass: string | undefined, r: Resolved): Promise<PublicRunSheetDto | null> {
  const [row] = await db.select().from(schema.runSheet).where(eq(schema.runSheet.id, r.link.targetId));
  if (!row) return null;
  const q = pass ? `?p=${encodeURIComponent(pass)}` : '';
  const [p] = await db.select({ settings: schema.project.settings }).from(schema.project).where(eq(schema.project.id, row.projectId));
  const site = p?.settings?.site?.address ? p.settings.site : null;
  const guests = row.eventId ? ((await guestNumbers(db, [row.eventId])).get(row.eventId) ?? null) : null;
  return { title: row.title, day: row.day, start: row.start, timeZone: row.timeZone, notes: row.notes, rows: row.rows, columns: row.columns, live: row.live ?? null, site, guests, updatedAt: row.updatedAt.toISOString(), pdfUrl: `/api/s/${token}/runsheet.pdf${q}`, xlsxUrl: `/api/s/${token}/runsheet.xlsx${q}`, dataUrl: `/api/s/${token}/runsheet${q}` };
}

/** ADR 0342: live refresh of a shared run sheet (not counted as a visit) */
export async function runSheetData(token: string, pass: string | undefined) {
  const r = await resolve(token);
  if (!r || r.link.kind !== 'runsheet') return null;
  requirePass(r, pass);
  return runSheetOf(token, pass, r);
}

/** ADR 0346: a shared run sheet as Excel file */
export async function runSheetXlsx(token: string, pass: string | undefined) {
  const r = await resolve(token);
  if (!r || r.link.kind !== 'runsheet') return null;
  requirePass(r, pass);
  const [row] = await db.select().from(schema.runSheet).where(eq(schema.runSheet.id, r.link.targetId));
  if (!row) return null;
  await record(r.link.id, 'download');
  return runSheetTable(row, 'xlsx');
}

/** ADR 0342: PDF of a shared run sheet; `who` highlights one trade */
export async function runSheetPdf(token: string, pass: string | undefined, who: string | null) {
  const r = await resolve(token);
  if (!r || r.link.kind !== 'runsheet') return null;
  requirePass(r, pass);
  const [row] = await db.select().from(schema.runSheet).where(eq(schema.runSheet.id, r.link.targetId));
  if (!row) return null;
  await record(r.link.id, 'download');
  const guests = row.eventId ? ((await guestNumbers(db, [row.eventId])).get(row.eventId) ?? null) : null;
  return { name: runSheetFileName(row), data: renderRunSheetPdf(row, r.projectName, who, guests) };
}

async function requireFileVersion(q: Tx, fileId: string, versionId: string) {
  const [v] = await q.select({ id: schema.fileVersion.id }).from(schema.fileVersion).where(and(eq(schema.fileVersion.id, versionId), eq(schema.fileVersion.fileId, fileId)));
  if (!v) throw notFound();
}

async function currentVersion(fileId: string, versionId?: string | null) {
  const [f] = await db.select({ v: schema.fileVersion }).from(schema.file).innerJoin(schema.fileVersion, and(eq(schema.fileVersion.id, versionId ?? schema.file.currentVersionId), eq(schema.fileVersion.fileId, schema.file.id))).where(eq(schema.file.id, fileId));
  return f?.v ?? null;
}

/** File (current version) for download; counts as retrieval */
export async function download(token: string, pass: string | undefined, inline: boolean) {
  const r = await resolve(token);
  if (!r || r.link.kind !== 'file') return null;
  requirePass(r, pass);
  const v = await currentVersion(r.link.targetId, r.link.fileVersionId);
  if (!v) return null;
  if (!materialScopeOf(r.link)[inline ? 'view' : 'download']) throw notFound();
  if (!inline) await record(r.link.id, 'download');
  return { name: r.target.title, mime: v.mime, storageKey: v.storageKey };
}

/** Image of a split page – only images of this page */
export async function asset(token: string, pass: string | undefined, assetId: string) {
  const r = await resolve(token);
  if (!r || r.link.kind !== 'page') return null;
  requirePass(r, pass);
  const [a] = await db.select().from(schema.docAsset).where(and(eq(schema.docAsset.id, assetId), eq(schema.docAsset.pageId, r.link.targetId)));
  return a ?? null;
}

/**
 * Content for the public: Images on the release path, internal links (tasks, projects) to text, comment marks
 * are omitted.
 */
function publicJson(n: JSONContent, img: (assetId: string) => string): JSONContent {
  const out: JSONContent = { ...n };
  if ((n.type === 'image' || n.type === 'video')) {
    const m = typeof n.attrs?.src === 'string' ? /^\/api\/doc-assets\/([0-9a-f-]{36})$/.exec(n.attrs.src) : null;
    if (!m) return { type: 'paragraph' };
    out.attrs = { ...n.attrs, src: img(m[1]!) };
  }
  if (n.marks) {
    out.marks = n.marks.filter((mk) => mk.type !== 'comment' && !(mk.type === 'link' && typeof mk.attrs?.href === 'string' && mk.attrs.href.startsWith('/')));
    if (!out.marks.length) delete out.marks;
  }
  if (n.content) out.content = n.content.map((c) => publicJson(c, img));
  return out;
}

/* ---------- P22: Co-writing by link ---------- */

let dropLinks: (ids: string[]) => void = () => {};
/** The rooms (docs/rooms) log in here to throw out link editors */
export function onLinkDropped(fn: (ids: string[]) => void) {
  dropLinks = fn;
}
/** After commit: link editors of these links leave their rooms (they reconnect and are rechecked) */
function dropAfterCommit(ids: string[]) {
  if (ids.length) setTimeout(() => dropLinks(ids), 50);
}

/**
 * Can you write on this link (still) on this page? Checks everything like a call (expiration, sharing in the
 * project, team area, wastepaper basket) plus password ID. null = no.
 */
export async function linkAccess(token: string, pass: string | undefined, pageId: string): Promise<{ write: boolean; shareId: string } | null> {
  const r = await resolve(token);
  if (!r || r.link.kind !== 'page' || r.link.targetId !== pageId) return null;
  if (r.link.passwordHash && !passOk(r.link.id, r.link.passwordHash, pass)) return null;
  return { write: r.link.edit, shareId: r.link.id };
}

/** Anyone who writes via the link is in the Minutes (once per session) */
export async function recordEditor(shareId: string, name: string) {
  await db.insert(shareAccess).values({ linkId: shareId, result: 'edit', name });
  await db.update(shareLink).set({ accessCount: sql`${shareLink.accessCount} + 1`, lastAccessAt: new Date() }).where(eq(shareLink.id, shareId));
}

/** Images in the editor (page with co-write link): Access via a cookie only for /api/doc-assets */
export const SHARE_COOKIE = 'werft_s';
export const cookieOf = (token: string, pass: string | undefined) => `${token}~${pass ?? ''}`;
export async function assetViaCookie(cookie: string, assetId: string) {
  const [token, pass] = cookie.split('~');
  if (!token) return null;
  return asset(token, pass || undefined, assetId);
}

/**
 * Briefing AF26: Who has access to this content – actual, effective view per person (the same exams as when
 * reading: role, area, guest clipping, task-accurate view) and the link as “person with this link”.
 */
export async function audience(ctx: Ctx, kind: ShareKind, id: string): Promise<AudienceDto> {
  const t = await target(db, kind, id);
  if (!t || t.gone || t.projectId !== ctx.projectId) throw notFound();
  const visible = kind === 'task' ? seesTask(ctx.access, { id, areaId: t.areaId }) : sees(ctx.access, t.areaId);
  if (!visible) throw notFound();
  const [prow] = await db.select().from(project).where(eq(project.id, ctx.projectId));
  const settings = projectSettings(prow!);
  const linkable = !(await teamOnly(db, ctx.projectId, t.areaId));
  let people: AudienceDto['people'] = null;
  if (ctx.role === 'lead') {
    const rows = await db
      .select({ userId: schema.projectMember.userId, role: schema.projectMember.role, name: schema.user.name })
      .from(schema.projectMember)
      .innerJoin(schema.user, eq(schema.user.id, schema.projectMember.userId))
      .where(eq(schema.projectMember.projectId, ctx.projectId))
      .orderBy(schema.user.name);
    const areaName = t.areaId ? ((await db.select({ name: schema.area.name }).from(schema.area).where(eq(schema.area.id, t.areaId)))[0]?.name ?? null) : null;
    people = [];
    for (const r of rows) {
      const a = await accessFor(db, ctx.projectId, r.userId, r.role);
      const seen = kind === 'task' ? seesTask(a, { id, areaId: t.areaId }) : seesTool(a, toolOfKind(kind) ?? '') && a.sees(t.areaId);
      const level = !seen ? null : r.role === 'guest' ? (a.guest ?? 'view') : stageOf(a);
      const reason = r.role === 'lead' ? 'lead' : r.role === 'guest' ? (seen ? (a.tasks && kind === 'task' && a.tasks.ids.has(id) ? 'guest-task' : 'guest-scope') : 'guest-outside') : seen ? 'member' : 'area-hidden';
      people.push({ userId: r.userId, name: r.name, role: r.role as 'lead' | 'member' | 'guest', level, reason, areaName: reason === 'area-hidden' || reason === 'guest-outside' ? areaName : null });
    }
  }
  return { title: t.title, kind, sharing: settings.sharing, linkable, people };
}

/* ---------- W10: External access ---------- */

/** Links of projects for the overview – without tokens and password; title only on request (members) */
export async function linksOf(projectIds: string[], titlesFor: ReadonlySet<string>, viewerId?: string) {
  if (!projectIds.length) return [];
  const rows = await db
    .select({ l: shareLink, by: schema.user.name })
    .from(shareLink)
    .leftJoin(schema.user, eq(schema.user.id, shareLink.createdBy))
    .where(inArray(shareLink.projectId, projectIds))
    .orderBy(desc(shareLink.createdAt))
    .limit(2000);
  const out = [];
  for (const r of rows) {
    let t = titlesFor.has(r.l.projectId) ? await target(db, r.l.kind, r.l.targetId) : null;
    if (t && viewerId && (r.l.kind==='file'||r.l.kind==='folder')) {
      const [m] = await db.select({role:schema.projectMember.role}).from(schema.projectMember).where(and(eq(schema.projectMember.projectId,r.l.projectId),eq(schema.projectMember.userId,viewerId)));
      const access = m ? await accessFor(db,r.l.projectId,viewerId,m.role) : null;
      if (!access || !seesTool(access,'files') || !access.sees(t.areaId)) t=null;
    }
    out.push({
      id: r.l.id,
      projectId: r.l.projectId,
      workspaceId: r.l.workspaceId,
      kind: r.l.kind,
      title: t && !t.gone ? t.title : null,
      targetId: t && !t.gone ? r.l.targetId : null,
      edit: r.l.edit,
      materialScope: r.l.kind === 'file' || r.l.kind === 'folder' ? materialScopeOf(r.l) : null,
      password: !!r.l.passwordHash,
      expiresOn: r.l.expiresOn,
      revoked: !!r.l.revokedAt,
      expired: !!r.l.expiresOn && r.l.expiresOn < today(),
      createdAt: r.l.createdAt.toISOString(),
      createdBy: r.by ?? null,
      lastAccessAt: r.l.lastAccessAt?.toISOString() ?? null,
    });
  }
  return out;
}

/** End link from administration (rights checks the overview); remains ended even after unlocking */
export async function revokeLink(tx: Tx, actorId: string, linkId: string, opId: string) {
  const [row] = await tx.select().from(shareLink).where(and(eq(shareLink.id, linkId), isNull(shareLink.revokedAt))).for('update');
  if (!row) return null;
  await tx.update(shareLink).set({ revokedAt: new Date() }).where(eq(shareLink.id, row.id));
  const t = await target(tx, row.kind, row.targetId);
  await emitEvent(tx, { scope: { type: 'project', id: row.projectId }, workspaceId: row.workspaceId, type: 'share.changed', actorId, opId, entityId: row.id, area: t?.areaId ?? null, payload: { id: row.id }, meta: { action: 'unshared', name: t?.title ?? '' } });
  dropAfterCommit([row.id]);
  return row;
}

/** Active links of a project (preview/lock) */
export async function activeLinkIds(q: Q, projectId: string): Promise<string[]> {
  const rows = await q.select({ id: shareLink.id, exp: shareLink.expiresOn }).from(shareLink).where(and(eq(shareLink.projectId, projectId), isNull(shareLink.revokedAt)));
  return rows.filter((r) => !r.exp || r.exp >= today()).map((r) => r.id);
}

/** Disconnect open co-write connections of these links immediately (after committing) */
export function dropLinksLater(ids: string[]) {
  dropAfterCommit(ids);
}

/** Preview of the selected volume does not create a link and does not change any call-up numbers. */
export async function previewTask(ctx: Ctx, taskId: string, scope: TaskShareScope): Promise<PublicShareDto> {
  const [p] = await db.select().from(project).where(eq(project.id, ctx.projectId));
  if (!p || !mayShare(projectSettings(p), ctx.role)) throw forbidden();
  const t = await target(db, 'task', taskId);
  if (!t || t.projectId !== ctx.projectId || t.gone || !seesTask(ctx.access, { id: taskId, areaId: t.areaId }) || await teamOnly(db, ctx.projectId, t.areaId)) throw notFound();
  return { kind: 'task', title: t.title, project: p.name, task: await taskContent(ctx.projectId, taskId, scope, (kind, id) => {
    const base = kind === 'attachment' ? `/api/attachments/${id}` : `/api/files/${id}`;
    const downloadUrl = kind === 'attachment' ? base : `${base}/download`;
    return { downloadUrl, previewUrl: `${downloadUrl}?inline=1`, officeUrl: `${base}/preview`, officePdfUrl: `${base}/preview.pdf` };
  }) };
}

/** No public retrieval may switch to logged-in file routes or external attachments. */
export async function taskFile(token: string, pass: string | undefined, kind: FileKind, id: string, download = false) {
  const r = await resolve(token);
  if (!r || r.link.kind !== 'task') throw notFound();
  requirePass(r, pass);
  if (!r.link.taskScope?.files) throw notFound();
  const file = (await taskFiles(r.link.projectId, r.link.targetId)).find(f => f.kind === kind && f.id === id);
  if (!file) throw notFound();
  if (download) await record(r.link.id, 'download');
  return { ...file, projectId: r.link.projectId };
}

/* ---------- ADR 0214: Project journal by link ---------- */

async function journalSource(r: Resolved): Promise<journal.JournalSource> {
  return { workspaceId: r.link.workspaceId, projectId: r.link.projectId, root: r.target.areaId, scope: r.link.journalScope ?? defaultJournalScope(), access: await publicAccess(db, r.link.projectId, r.target.areaId) };
}

/** Entries page by page; search/filter only within the link scope. */
export async function journalPage(token: string, pass: string | undefined, f: journal.PublicFilters): Promise<PublicJournalPage | null> {
  const r = await resolve(token);
  if (!r || r.link.kind !== 'journal') return null;
  requirePass(r, pass);
  const q = pass ? `?p=${encodeURIComponent(pass)}` : '';
  return journal.page(await journalSource(r), f, (id, image) => {
    const url = `/api/s/${token}/journal-files/${id}${q}`;
    return { downloadUrl: url, previewUrl: image ? `${url}${q ? '&' : '?'}inline=1` : null };
  });
}

/** Attachment of a split journal entry – scope, entry and attachment are re-checked at each retrieval. */
export async function journalFile(token: string, pass: string | undefined, attachmentId: string, download: boolean) {
  const r = await resolve(token);
  if (!r || r.link.kind !== 'journal') throw notFound();
  requirePass(r, pass);
  const row = await journal.file(await journalSource(r), attachmentId);
  if (!row) throw notFound();
  if (download) await record(r.link.id, 'download');
  return row;
}

/** Recipient preview of a journal scope – does not create a link, does not count any retrieval. */
export async function previewJournal(ctx: Ctx, targetId: string, scope: JournalShareScope, f: journal.PublicFilters): Promise<{ share: PublicShareDto; page: PublicJournalPage }> {
  const [p] = await db.select().from(project).where(eq(project.id, ctx.projectId));
  if (!p || !mayShare(projectSettings(p), ctx.role) || !journalOn(p)) throw forbidden();
  const t = await target(db, 'journal', targetId);
  if (!t || t.projectId !== ctx.projectId || !sees(ctx.access, t.areaId) || await teamOnly(db, ctx.projectId, t.areaId)) throw notFound();
  await assertJournalCovered(db, ctx, t);
  const src: journal.JournalSource = { workspaceId: ctx.workspaceId, projectId: ctx.projectId, root: t.areaId, scope, access: await publicAccess(db, ctx.projectId, t.areaId) };
  const page = await journal.page(src, f, (id, image) => ({ downloadUrl: `/api/talk-attachments/${id}`, previewUrl: image ? `/api/talk-attachments/${id}?inline=1` : null }));
  return { share: { kind: 'journal', title: t.title, project: p.name, journal: await journal.info(src) }, page };
}

/** ADR 0357: the plan behind a link – drawing, legend, notes; no area, no project details */
async function planOf(token: string, pass: string | undefined, r: Resolved): Promise<SharedPlanDto | null> {
  const [row] = await db.select().from(schema.projectPlan).where(eq(schema.projectPlan.id, r.link.targetId));
  if (!row) return null;
  const q = pass ? `?p=${encodeURIComponent(pass)}` : '';
  const v = `v=${row.updatedAt.getTime()}`;
  const [dto] = await planDtos(db, [row]);
  return { title: row.title, width: row.width, height: row.height, grid: row.grid, notes: row.notes, elements: row.elements, seating: dto!.seating, backgroundUrl: row.storageKey ? `/api/s/${token}/plan/background${q ? `${q}&${v}` : `?${v}`}` : null, pdfUrl: `/api/s/${token}/plan.pdf${q}`, updatedAt: row.updatedAt.toISOString() };
}
async function sharedPlanRow(token: string, pass: string | undefined) {
  const r = await resolve(token);
  if (!r || r.link.kind !== 'plan') return null;
  requirePass(r, pass);
  const [row] = await db.select().from(schema.projectPlan).where(eq(schema.projectPlan.id, r.link.targetId));
  return row ? { r, row } : null;
}
export async function planBackground(token: string, pass: string | undefined) {
  const x = await sharedPlanRow(token, pass);
  if (!x?.row.storageKey) return null;
  return planBackgroundBytes(x.row.storageKey, false);
}
export async function planPdf(token: string, pass: string | undefined) {
  const x = await sharedPlanRow(token, pass);
  if (!x) return null;
  await record(x.r.link.id, 'download');
  return { name: planFileName(x.row), data: await planPdfOf(x.row) };
}
