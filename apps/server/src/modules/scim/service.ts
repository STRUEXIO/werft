/*
 * ADR 0278: SCIM 2.0 (RFC 7643/7644) for one workspace – identity providers (Entra ID, Okta, Keycloak, Google, JumpCloud)
 * create, suspend, reactivate and remove members. A token belongs to a workspace and acts with the rights of the admin
 * who created it, re-checked on every request; when that person is no longer an active admin, the token stops working.
 * Group management requires explicit opt-in. User changes go through the workspace module
 * (same rules as in the interface: last admin, guests, history, live events).
 */
import { ScimError } from './error.js';
import { groups, CORE_GROUP } from './groups.js';
import { audit } from '../../platform/audit.js';
import { createHash, randomBytes } from 'node:crypto';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { Context } from 'hono';
import type { ScimTokenCreatedDto, ScimTokenDto } from '@werft/contracts';
import { config } from '../../app/config.js';
import type { SessionUser } from '../../app/context.js';
import { AppError, notFound, unprocessable } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';
import { runOperation } from '../../platform/ops.js';
import { hit } from '../../platform/ratelimit.js';
import { translate } from '../../platform/i18n/index.js';
import { requireWorkspace } from '../workspaces/policy.js';
import { provisionMember, removeMember, setMemberSuspended } from '../workspaces/service.js';

const { scimToken, scimIdentity, workspaceMember, user } = schema;
export const SCIM_PREFIX = 'wscim_';
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const CORE_USER = 'urn:ietf:params:scim:schemas:core:2.0:User';
const LIST = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
const ERROR = 'urn:ietf:params:scim:api:messages:2.0:Error';
const PATCH_OP = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';

/* ---------- tokens (workspace admins) ---------- */

const tokenDto = (r: typeof scimToken.$inferSelect): ScimTokenDto => ({
  id: r.id,
  name: r.name,
  groups: r.groups,
  prefix: r.prefix,
  createdAt: r.createdAt.toISOString(),
  lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
  revokedAt: r.revokedAt?.toISOString() ?? null,
});

export async function listTokens(actor: SessionUser, workspaceId: string): Promise<ScimTokenDto[]> {
  await requireWorkspace(actor, workspaceId, 'admin');
  return (await db.select().from(scimToken).where(eq(scimToken.workspaceId, workspaceId)).orderBy(desc(scimToken.createdAt))).map(tokenDto);
}

export async function createToken(actor: SessionUser, workspaceId: string, input: { opId: string; id: string; name: string; groups?: boolean }) {
  await requireWorkspace(actor, workspaceId, 'admin');
  const { opId, ...request } = input;
  return runOperation<ScimTokenCreatedDto>(
    { scope: workspaceId, actorId: actor.id, opId, kind: 'scim-token.create', request },
    201,
    async (tx) => {
      await requireWorkspace(actor, workspaceId, 'admin', tx);
      const active = await tx.select({ n: sql<number>`count(*)::int` }).from(scimToken).where(and(eq(scimToken.workspaceId, workspaceId), isNull(scimToken.revokedAt)));
      if ((active[0]?.n ?? 0) >= 5) throw unprocessable('Höchstens 5 aktive SCIM-Zugänge je Workspace – bitte nicht mehr benötigte widerrufen.');
      const secret = SCIM_PREFIX + randomBytes(32).toString('base64url');
      const [row] = await tx.insert(scimToken).values({ id: input.id, workspaceId, groups: input.groups ?? false, name: input.name, prefix: secret.slice(0, 14), hash: hash(secret), createdBy: actor.id }).returning();
      return { token: tokenDto(row!), secret, baseUrl: `${config.publicUrl}/scim/v2` };
    },
    // the secret is only in the first answer, never in the stored result
    (b) => ({ ...b, secret: null }),
  );
}

export async function revokeToken(actor: SessionUser, workspaceId: string, id: string): Promise<ScimTokenDto> {
  await requireWorkspace(actor, workspaceId, 'admin');
  const [row] = await db
    .update(scimToken)
    .set({ revokedAt: sql`coalesce(${scimToken.revokedAt}, now())` })
    .where(and(eq(scimToken.id, id), eq(scimToken.workspaceId, workspaceId)))
    .returning();
  if (!row) throw notFound();
  await audit(db, { action: 'scim-token.revoke', actorId: actor.id, workspaceId, target: row.id, detail: { name: row.name } });
  return tokenDto(row);
}

/* ---------- SCIM protocol ---------- */

interface Caller {
  groups: boolean;
  tokenId: string;
  workspaceId: string;
  actor: SessionUser;
}

async function caller(c: Context): Promise<Caller> {
  const secret = /^Bearer\s+(\S+)$/i.exec(c.req.header('authorization') ?? '')?.[1] ?? '';
  if (!secret.startsWith(SCIM_PREFIX) || secret.length > 100) throw new ScimError(401, 'SCIM token missing or invalid.');
  const [row] = await db
    .select({ t: scimToken, name: user.name, email: user.email })
    .from(scimToken)
    .innerJoin(user, eq(user.id, scimToken.createdBy))
    .where(and(eq(scimToken.hash, hash(secret)), isNull(scimToken.revokedAt), eq(user.loginBlocked, false)));
  if (!row) throw new ScimError(401, 'SCIM token missing or invalid.');
  await hit(`scim:${row.t.id}`, 600, 60_000);
  const actor: SessionUser = { id: row.t.createdBy, name: row.name, email: row.email, isInstanceAdmin: false };
  try {
    await requireWorkspace(actor, row.t.workspaceId, 'admin');
  } catch {
    throw new ScimError(403, 'The person who created this SCIM token is no longer an active admin of the workspace.');
  }
  if (!row.t.lastUsedAt || row.t.lastUsedAt.getTime() < Date.now() - 60_000) void db.update(scimToken).set({ lastUsedAt: new Date() }).where(eq(scimToken.id, row.t.id)).catch(() => {});
  return { workspaceId: row.t.workspaceId, actor, groups: row.t.groups, tokenId: row.t.id };
}

const base = () => `${config.publicUrl}/scim/v2`;
interface MemberRow {
  userId: string;
  name: string;
  email: string;
  suspended: boolean;
  role: string;
  joinedAt: Date;
  externalId: string | null;
}
function userResource(m: MemberRow) {
  const parts = m.name.trim().split(/\s+/);
  return {
    schemas: [CORE_USER],
    id: m.userId,
    ...(m.externalId ? { externalId: m.externalId } : {}),
    userName: m.email,
    name: { formatted: m.name, givenName: parts.length > 1 ? parts.slice(0, -1).join(' ') : m.name, familyName: parts.length > 1 ? parts.at(-1) : '' },
    displayName: m.name,
    emails: [{ value: m.email, type: 'work', primary: true }],
    active: !m.suspended,
    meta: { resourceType: 'User', created: m.joinedAt.toISOString(), location: `${base()}/Users/${m.userId}` },
  };
}

const memberSelect = {
  userId: workspaceMember.userId,
  name: user.name,
  email: user.email,
  suspended: workspaceMember.suspended,
  role: workspaceMember.role,
  joinedAt: workspaceMember.createdAt,
  externalId: scimIdentity.externalId,
};
function members() {
  return db
    .select(memberSelect)
    .from(workspaceMember)
    .innerJoin(user, eq(user.id, workspaceMember.userId))
    .leftJoin(scimIdentity, and(eq(scimIdentity.workspaceId, workspaceMember.workspaceId), eq(scimIdentity.userId, workspaceMember.userId)));
}
async function memberOf(workspaceId: string, userId: string): Promise<MemberRow> {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) throw new ScimError(404, 'No such user in this workspace.');
  const [m] = await members().where(and(eq(workspaceMember.workspaceId, workspaceId), eq(workspaceMember.userId, userId)));
  // guests are invited by projects, not managed by the identity provider
  if (!m || m.role === 'guest') throw new ScimError(404, 'No such user in this workspace.');
  return m;
}

/** Supported filters: userName eq, externalId eq, emails[.value] eq – what identity providers send to look up */
function parseFilter(filter: string | undefined): { field: 'userName' | 'externalId'; value: string } | null {
  if (!filter) return null;
  const m = /^\s*(userName|externalId|emails(?:\[type eq "work"\])?(?:\.value)?|emails\.value)\s+eq\s+"((?:[^"\\]|\\.)*)"\s*$/i.exec(filter);
  if (!m) throw new ScimError(400, 'Unsupported filter (supported: userName eq, externalId eq, emails.value eq).', 'invalidFilter');
  return { field: /^externalId$/i.test(m[1]!) ? 'externalId' : 'userName', value: m[2]!.replace(/\\(.)/g, '$1') };
}

interface UserInput {
  email: string | null;
  name: string | null;
  active: boolean | undefined;
  externalId: string | null | undefined;
}
function readUser(body: Record<string, unknown>): UserInput {
  const emails = Array.isArray(body.emails) ? (body.emails as { value?: unknown; primary?: unknown }[]) : [];
  const primary = emails.find((e) => e?.primary === true) ?? emails[0];
  const userName = typeof body.userName === 'string' ? body.userName : null;
  const email = (userName && userName.includes('@') ? userName : typeof primary?.value === 'string' ? primary.value : userName)?.trim() ?? null;
  const n = (body.name ?? {}) as { formatted?: unknown; givenName?: unknown; familyName?: unknown };
  const name =
    (typeof body.displayName === 'string' && body.displayName.trim()) ||
    (typeof n.formatted === 'string' && n.formatted.trim()) ||
    [n.givenName, n.familyName].filter((x) => typeof x === 'string' && x.trim()).join(' ').trim() ||
    null;
  return {
    email,
    name,
    active: typeof body.active === 'boolean' ? body.active : typeof body.active === 'string' ? body.active.toLowerCase() === 'true' : undefined,
    externalId: typeof body.externalId === 'string' ? body.externalId.slice(0, 200) : body.externalId === null ? null : undefined,
  };
}

async function setExternal(workspaceId: string, userId: string, externalId: string | null | undefined, createdAccount = false) {
  const values = { workspaceId, userId, externalId: externalId ?? null, createdAccount };
  await db
    .insert(scimIdentity)
    .values(values)
    .onConflictDoUpdate({ target: [scimIdentity.workspaceId, scimIdentity.userId], set: externalId === undefined ? { workspaceId } : { externalId: externalId ?? null } });
}

/** Account name only for accounts this workspace's provider created – never rename someone's existing account */
async function maybeRename(workspaceId: string, userId: string, name: string | null) {
  if (!name) return;
  const [id] = await db.select().from(scimIdentity).where(and(eq(scimIdentity.workspaceId, workspaceId), eq(scimIdentity.userId, userId)));
  if (id?.createdAccount) await db.update(user).set({ name: name.slice(0, 200), updatedAt: new Date() }).where(eq(user.id, userId));
}

async function applyActive(who: Caller, userId: string, active: boolean | undefined) {
  if (active === undefined) return;
  try {
    await setMemberSuspended(who.actor, who.workspaceId, userId, !active, `scim_${randomBytes(12).toString('hex')}`);
  } catch (e) {
    if (e instanceof AppError) throw new ScimError(e.status === 404 ? 404 : 400, translate(e.message, 'en'), e.status === 422 ? 'mutability' : undefined);
    throw e;
  }
}

const opId = () => `scim_${randomBytes(12).toString('hex')}`;

export async function handle(c: Context): Promise<Response> {
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/scim+json; charset=utf-8', 'cache-control': 'no-store', ...headers } });
  try {
    const path = c.req.path.replace(/^\/scim\/v2/, '').replace(/\/+$/, '') || '/';
    const method = c.req.method;
    if (method === 'GET' && path === '/ServiceProviderConfig') {
      return json(200, {
        schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
        patch: { supported: true },
        bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
        filter: { supported: true, maxResults: 200 },
        changePassword: { supported: false },
        sort: { supported: false },
        etag: { supported: false },
        authenticationSchemes: [{ type: 'oauthbearertoken', name: 'Bearer', description: 'SCIM token of the workspace (Werft › workspace settings › SCIM provisioning)', primary: true }],
      });
    }
    if (method === 'GET' && path === '/ResourceTypes') {
      return json(200, { schemas: [LIST], totalResults: 2, Resources: [['User', CORE_USER], ['Group', CORE_GROUP]].map(([name, schema]) => ({ schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'], id: name, name, endpoint: '/' + name + 's', schema })) });
    }
    if (method === 'GET' && path === '/Schemas') {
      return json(200, { schemas: [LIST], totalResults: 2, Resources: [{ id: CORE_GROUP, name: 'Group', attributes: ['displayName', 'externalId', 'members'].map(name => ({ name })) }, { id: CORE_USER, name: 'User', attributes: ['userName', 'name', 'displayName', 'emails', 'active', 'externalId'].map((name) => ({ name })) }] });
    }
    const who = await caller(c);
    if (path === '/Groups' || path.startsWith('/Groups/')) {
      if (who.groups) {
        const result = await groups(c, who, path);
        return json(result.status, result.body);
      }
      if (method === 'GET' && path === '/Groups') return json(200, { schemas: [LIST], totalResults: 0, startIndex: 1, itemsPerPage: 0, Resources: [] });
      throw new ScimError(403, 'Group management is not enabled for this token.');
    }
    if (path === '/Users' && method === 'GET') {
      const f = parseFilter(c.req.query('filter'));
      const start = Math.max(1, Number(c.req.query('startIndex') ?? 1) || 1);
      const count = Math.min(200, Math.max(0, Number(c.req.query('count') ?? 100) || 0));
      const where = and(
        eq(workspaceMember.workspaceId, who.workspaceId),
        sql`${workspaceMember.role} <> 'guest'`,
        f ? (f.field === 'externalId' ? eq(scimIdentity.externalId, f.value) : eq(user.email, f.value.toLowerCase())) : undefined,
      );
      const [{ n }] = (await db.select({ n: sql<number>`count(*)::int` }).from(workspaceMember).innerJoin(user, eq(user.id, workspaceMember.userId)).leftJoin(scimIdentity, and(eq(scimIdentity.workspaceId, workspaceMember.workspaceId), eq(scimIdentity.userId, workspaceMember.userId))).where(where)) as [{ n: number }];
      const rows = count ? await members().where(where).orderBy(workspaceMember.createdAt, workspaceMember.userId).limit(count).offset(start - 1) : [];
      return json(200, { schemas: [LIST], totalResults: n, startIndex: start, itemsPerPage: rows.length, Resources: rows.map(userResource) });
    }
    if (path === '/Users' && method === 'POST') {
      const input = readUser(await c.req.json().catch(() => ({})));
      if (!input.email) throw new ScimError(400, 'userName or emails with an e-mail address is required.', 'invalidValue');
      let created: { member: { userId: string }; createdAccount: boolean };
      try {
        created = (await provisionMember(who.actor, who.workspaceId, { email: input.email, name: input.name ?? '', opId: opId() })).body;
      } catch (e) {
        if (e instanceof AppError && e.status === 409) throw new ScimError(409, translate(e.message, 'en'), 'uniqueness');
        if (e instanceof AppError) throw new ScimError(400, translate(e.message, 'en'), 'invalidValue');
        throw e;
      }
      await setExternal(who.workspaceId, created.member.userId, input.externalId, created.createdAccount);
      if (input.active === false) await applyActive(who, created.member.userId, false);
      const m = await memberOf(who.workspaceId, created.member.userId);
      return json(201, userResource(m), { location: `${base()}/Users/${m.userId}` });
    }
    const one = /^\/Users\/([^/]+)$/.exec(path);
    if (one) {
      const userId = decodeURIComponent(one[1]!);
      const current = await memberOf(who.workspaceId, userId);
      if (method === 'GET') return json(200, userResource(current));
      if (method === 'DELETE') {
        try {
          await removeMember(who.actor, who.workspaceId, userId, 'admin', opId());
        } catch (e) {
          if (e instanceof AppError) throw new ScimError(e.status === 404 ? 404 : 400, translate(e.message, 'en'), 'mutability');
          throw e;
        }
        return json(204, null);
      }
      if (method === 'PUT') {
        const input = readUser(await c.req.json().catch(() => ({})));
        if (input.email && input.email.toLowerCase() !== current.email.toLowerCase()) throw new ScimError(400, 'The e-mail address of an account is changed by the person in Werft.', 'mutability');
        if (input.externalId !== undefined) await setExternal(who.workspaceId, userId, input.externalId);
        await maybeRename(who.workspaceId, userId, input.name);
        await applyActive(who, userId, input.active);
        return json(200, userResource(await memberOf(who.workspaceId, userId)));
      }
      if (method === 'PATCH') {
        const body = (await c.req.json().catch(() => ({}))) as { schemas?: unknown; Operations?: unknown };
        if (!Array.isArray(body.schemas) || !body.schemas.includes(PATCH_OP) || !Array.isArray(body.Operations)) throw new ScimError(400, 'PatchOp message expected.', 'invalidSyntax');
        let active: boolean | undefined;
        let name: string | null = null;
        let externalId: string | null | undefined;
        for (const raw of body.Operations as { op?: unknown; path?: unknown; value?: unknown }[]) {
          const op = String(raw?.op ?? '').toLowerCase();
          if (op !== 'replace' && op !== 'add') continue; // remove of single attributes is not supported – ignored
          const p = typeof raw.path === 'string' ? raw.path : '';
          const values: Record<string, unknown> = p ? { [p]: raw.value } : ((raw.value ?? {}) as Record<string, unknown>);
          for (const [k, v] of Object.entries(values)) {
            if (/^active$/i.test(k)) active = typeof v === 'boolean' ? v : String(v).toLowerCase() === 'true';
            else if (/^externalId$/i.test(k)) externalId = typeof v === 'string' ? v.slice(0, 200) : null;
            else if (/^displayName$|^name\.formatted$/i.test(k) && typeof v === 'string') name = v;
          }
        }
        if (externalId !== undefined) await setExternal(who.workspaceId, userId, externalId);
        await maybeRename(who.workspaceId, userId, name);
        await applyActive(who, userId, active);
        return json(200, userResource(await memberOf(who.workspaceId, userId)));
      }
    }
    throw new ScimError(404, 'Unknown SCIM endpoint.');
  } catch (e) {
    if (e instanceof ScimError) return json(e.status, { schemas: [ERROR], status: String(e.status), detail: e.message, ...(e.scimType ? { scimType: e.scimType } : {}) });
    if (e instanceof AppError && e.status === 429) return json(429, { schemas: [ERROR], status: '429', detail: translate(e.message, 'en') });
    console.error('SCIM', e);
    return json(500, { schemas: [ERROR], status: '500', detail: 'Internal error.' });
  }
}

