import { and, asc, desc, eq, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { createHash, randomBytes } from 'node:crypto';
import type { CalDavAccessCreatedDto, CalDavAccessDto, CalDavSettings, CreateCalDavAccessInput, UpdateCalDavAccessInput } from '@werft/contracts';
import { isLinkGuestEmail } from '@werft/domain';
import { config } from '../../app/config.js';
import type { SessionUser } from '../../app/context.js';
import { forbidden, idTaken, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { audit } from '../../platform/audit.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { runOperation } from '../../platform/ops.js';
import { hit } from '../../platform/ratelimit.js';
import { allows, instancePolicies, policyAllows, requirePolicy, workspacePolicies } from '../policies/rules.js';
import { canReadProject } from '../projects/policy.js';
import { requireWorkspace } from '../workspaces/policy.js';

/**
 * ADR 0370: CalDAV accesses – management (list, create, change, revoke) and sign-in with the app password. An access
 * acts as the person: every CalDAV request goes through the normal task routes with the person's rights (see dav.ts),
 * so the access never shows more than the person sees. Only the SHA-256 of the password is stored.
 */
const { caldavAccess, caldavProject, project, projectMember, workspaceMember } = schema;
export const CALDAV_PREFIX = 'wcal_';
const ACTIVE_MAX = 10;
const hash = (secret: string) => createHash('sha256').update(secret).digest('hex');

type Row = typeof caldavAccess.$inferSelect;

async function projectIdsOf(q: Tx | typeof db, accessIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!accessIds.length) return out;
  const rows = await q.select().from(caldavProject).where(inArray(caldavProject.accessId, accessIds)).orderBy(asc(caldavProject.position));
  for (const r of rows) out.set(r.accessId, [...(out.get(r.accessId) ?? []), r.projectId]);
  return out;
}

function dto(r: Row, projectIds: string[], disabled: boolean): CalDavAccessDto {
  return {
    id: r.id,
    workspaceId: r.workspaceId,
    name: r.name,
    prefix: r.prefix,
    scope: r.scope,
    projectIds,
    settings: r.settings,
    createdAt: r.createdAt.toISOString(),
    lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
    expiresAt: r.expiresAt?.toISOString() ?? null,
    revokedAt: r.revokedAt?.toISOString() ?? null,
    disabled,
    version: r.version,
  };
}

async function toDtos(q: Tx | typeof db, rows: Row[]): Promise<CalDavAccessDto[]> {
  const ids = await projectIdsOf(q, rows.map((r) => r.id));
  const policies = new Map<string, boolean>();
  for (const w of new Set(rows.map((r) => r.workspaceId))) policies.set(w, allows(await workspacePolicies(w, q), 'caldav'));
  return rows.map((r) => dto(r, ids.get(r.id) ?? [], !policies.get(r.workspaceId)));
}

/** Only real (non-guest) members of the workspace; never through a project link */
async function requireEligible(actor: SessionUser, workspaceId: string) {
  if (isLinkGuestEmail(actor.email)) throw forbidden('Über einen Projektlink gibt es keine CalDAV-Zugänge.');
  const { role } = await requireWorkspace(actor, workspaceId, 'guest');
  if (role === 'guest') throw forbidden('CalDAV-Zugänge gibt es nur für Mitglieder einer Arbeitsgruppe.');
}

/** Chosen projects: in this workspace, readable and as member (not guest); the default project must be one of them */
async function checkProjects(q: Tx | typeof db, actor: SessionUser, workspaceId: string, projectIds: string[], settings: CalDavSettings) {
  const ids = [...new Set(projectIds)];
  if (ids.length) {
    const rows = await q
      .select({ id: project.id, workspaceId: project.workspaceId, role: projectMember.role })
      .from(project)
      .innerJoin(projectMember, and(eq(projectMember.projectId, project.id), eq(projectMember.userId, actor.id)))
      .where(inArray(project.id, ids));
    for (const id of ids) {
      const r = rows.find((x) => x.id === id);
      if (!r || r.workspaceId !== workspaceId || r.role === 'guest' || !(await canReadProject(actor.id, id))) throw unprocessable('Dieses Projekt kann nicht in den Zugang aufgenommen werden.', { projectIds: ['unbekannt'] });
    }
  }
  if (settings.defaultProjectId && !ids.includes(settings.defaultProjectId)) throw unprocessable('Das Standardprojekt muss im Zugang enthalten sein.', { settings: ['Standardprojekt'] });
  return ids;
}

async function setProjects(tx: Tx, accessId: string, ids: string[]) {
  await tx.delete(caldavProject).where(eq(caldavProject.accessId, accessId));
  if (ids.length) await tx.insert(caldavProject).values(ids.map((projectId, position) => ({ accessId, projectId, position })));
}

export async function listAccesses(actor: SessionUser): Promise<CalDavAccessDto[]> {
  const rows = await db.select().from(caldavAccess).where(eq(caldavAccess.userId, actor.id)).orderBy(desc(caldavAccess.createdAt));
  return toDtos(db, rows);
}

export const serverUrl = () => `${config.publicUrl}/dav/`;

export async function createAccess(actor: SessionUser, input: CreateCalDavAccessInput) {
  await requireEligible(actor, input.workspaceId);
  await requirePolicy(input.workspaceId, 'caldav');
  const { opId, ...request } = input;
  // the password exists only in the first answer; the stored answer (replay) does not contain it
  return runOperation<CalDavAccessCreatedDto>(
    { scope: `user:${actor.id}`, actorId: actor.id, opId, kind: 'caldav.create', request },
    201,
    async (tx) => {
      const [dup] = await tx.select({ id: caldavAccess.id }).from(caldavAccess).where(eq(caldavAccess.id, input.id));
      if (dup) throw idTaken();
      const [{ n }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(caldavAccess).where(and(eq(caldavAccess.userId, actor.id), isNull(caldavAccess.revokedAt)))) as [{ n: number }];
      if (n >= ACTIVE_MAX) throw forbidden(`Höchstens ${ACTIVE_MAX} aktive CalDAV-Zugänge – bitte nicht mehr benötigte widerrufen.`);
      const ids = await checkProjects(tx, actor, input.workspaceId, input.projectIds, input.settings);
      const secret = CALDAV_PREFIX + randomBytes(32).toString('base64url');
      const [row] = await tx
        .insert(caldavAccess)
        .values({
          id: input.id,
          workspaceId: input.workspaceId,
          userId: actor.id,
          name: input.name,
          prefix: secret.slice(0, 11),
          secretHash: hash(secret),
          scope: input.scope,
          settings: input.settings,
          expiresAt: input.expiresInDays ? new Date(Date.now() + input.expiresInDays * 86_400_000) : null,
        })
        .returning();
      await setProjects(tx, row!.id, ids);
      return { access: dto(row!, ids, false), secret, server: serverUrl(), username: actor.email };
    },
    (b) => ({ ...b, secret: null }),
  );
}

async function ownRow(q: Tx | typeof db, actor: SessionUser, id: string) {
  const [row] = await q.select().from(caldavAccess).where(and(eq(caldavAccess.id, id), eq(caldavAccess.userId, actor.id)));
  if (!row) throw notFound();
  return row;
}

export async function updateAccess(actor: SessionUser, id: string, input: UpdateCalDavAccessInput) {
  const current = await ownRow(db, actor, id);
  await requireEligible(actor, current.workspaceId);
  const { opId, ...request } = input;
  return runOperation<CalDavAccessDto>({ scope: `user:${actor.id}`, actorId: actor.id, opId, kind: 'caldav.update', request: { id, ...request } }, 200, async (tx) => {
    const row = await ownRow(tx, actor, id);
    if (row.revokedAt) throw unprocessable('Dieser Zugang ist widerrufen.');
    if (row.version !== input.expectedVersion) throw versionConflict((await toDtos(tx, [row]))[0]);
    const p = input.patch;
    const settings = p.settings ?? row.settings;
    const ids = p.projectIds !== undefined || p.settings !== undefined ? await checkProjects(tx, actor, row.workspaceId, p.projectIds ?? (await projectIdsOf(tx, [id])).get(id) ?? [], settings) : null;
    const [next] = await tx
      .update(caldavAccess)
      .set({ ...(p.name !== undefined ? { name: p.name } : {}), ...(p.scope !== undefined ? { scope: p.scope } : {}), settings, version: row.version + 1 })
      .where(eq(caldavAccess.id, id))
      .returning();
    if (ids) await setProjects(tx, id, ids);
    return (await toDtos(tx, [next!]))[0]!;
  });
}

/** Entry from the project: add it to or remove it from one of my accesses */
export async function toggleProject(actor: SessionUser, id: string, projectId: string, on: boolean, opId: string) {
  const current = await ownRow(db, actor, id);
  await requireEligible(actor, current.workspaceId);
  return runOperation<CalDavAccessDto>({ scope: `user:${actor.id}`, actorId: actor.id, opId, kind: 'caldav.project', request: { id, projectId, on } }, 200, async (tx) => {
    const row = await ownRow(tx, actor, id);
    if (row.revokedAt) throw unprocessable('Dieser Zugang ist widerrufen.');
    const ids = (await projectIdsOf(tx, [id])).get(id) ?? [];
    const nextIds = on ? (ids.includes(projectId) ? ids : [...ids, projectId]) : ids.filter((x) => x !== projectId);
    const settings = !on && row.settings.defaultProjectId === projectId ? { ...row.settings, defaultProjectId: null } : row.settings;
    await checkProjects(tx, actor, row.workspaceId, nextIds, settings);
    await setProjects(tx, id, nextIds);
    const [next] = await tx.update(caldavAccess).set({ settings, version: row.version + 1 }).where(eq(caldavAccess.id, id)).returning();
    return (await toDtos(tx, [next!]))[0]!;
  });
}

export async function revokeAccess(actor: SessionUser, id: string): Promise<CalDavAccessDto> {
  const [row] = await db
    .update(caldavAccess)
    .set({ revokedAt: sql`coalesce(${caldavAccess.revokedAt}, now())`, version: sql`${caldavAccess.version} + 1` })
    .where(and(eq(caldavAccess.id, id), eq(caldavAccess.userId, actor.id)))
    .returning();
  if (!row) throw notFound();
  await audit(db, { action: 'caldav.revoke', actorId: actor.id, workspaceId: row.workspaceId, target: row.id, detail: { name: row.name } });
  return (await toDtos(db, [row]))[0]!;
}

export interface CalDavWho {
  user: SessionUser;
  token: { id: string; scope: 'read' | 'write'; kind: 'caldav'; workspaceId: string };
  access: Row;
  projectIds: string[];
}

/** Sign-in with the app password; null = unknown, expired, revoked, or switched off by a policy */
export async function caldavUser(secret: string): Promise<CalDavWho | null> {
  if (!secret.startsWith(CALDAV_PREFIX) || secret.length > 100) return null;
  const [r] = await db
    .select({ a: caldavAccess, name: schema.user.name, email: schema.user.email, language: schema.user.language, suspended: workspaceMember.suspended, role: workspaceMember.role })
    .from(caldavAccess)
    .innerJoin(schema.user, eq(schema.user.id, caldavAccess.userId))
    .innerJoin(workspaceMember, and(eq(workspaceMember.workspaceId, caldavAccess.workspaceId), eq(workspaceMember.userId, caldavAccess.userId)))
    .where(and(eq(caldavAccess.secretHash, hash(secret)), isNull(caldavAccess.revokedAt), or(isNull(caldavAccess.expiresAt), gt(caldavAccess.expiresAt, new Date()))));
  if (!r || r.suspended || r.role === 'guest' || isLinkGuestEmail(r.email)) return null;
  // ADR 0282: switched off for the instance or the workspace = the access delivers nothing
  if (instancePolicies().caldav === false || !(await policyAllows(r.a.workspaceId, 'caldav'))) return null;
  await hit(`caldav:${r.a.id}`, 600, 60_000);
  void db
    .update(caldavAccess)
    .set({ lastUsedAt: new Date() })
    .where(and(eq(caldavAccess.id, r.a.id), or(isNull(caldavAccess.lastUsedAt), lt(caldavAccess.lastUsedAt, new Date(Date.now() - 60_000)))))
    .catch(() => {});
  const projectIds = (await projectIdsOf(db, [r.a.id])).get(r.a.id) ?? [];
  return {
    user: { id: r.a.userId, name: r.name, email: r.email, isInstanceAdmin: false, language: r.language ?? null },
    token: { id: r.a.id, scope: r.a.scope, kind: 'caldav', workspaceId: r.a.workspaceId },
    access: r.a,
    projectIds,
  };
}

/**
 * The only routes a CalDAV password reaches (also when used directly against the API): reading me, my day, project
 * snapshots and task lists, and – with write access – changing, creating and archiving tasks.
 */
const ALLOWED: [RegExp, string[]][] = [
  [/^\/api\/me$/, ['GET']],
  [/^\/api\/me\/day$/, ['GET']],
  [/^\/api\/projects\/[0-9a-f-]{36}\/snapshot$/, ['GET']],
  [/^\/api\/projects\/[0-9a-f-]{36}\/tasks$/, ['GET', 'POST']],
  [/^\/api\/tasks\/[0-9a-f-]{36}$/, ['GET', 'PATCH', 'DELETE']],
];
export function caldavBlocked(method: string, path: string, scope: 'read' | 'write'): string | null {
  const rule = ALLOWED.find(([r]) => r.test(path));
  if (!rule || !rule[1].includes(method === 'HEAD' ? 'GET' : method)) return 'Dieser Weg ist über einen CalDAV-Zugang nicht erreichbar.';
  if (scope === 'read' && method !== 'GET' && method !== 'HEAD') return 'Dieser CalDAV-Zugang darf nur lesen.';
  return null;
}
