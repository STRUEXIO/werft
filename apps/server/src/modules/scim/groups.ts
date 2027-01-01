import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { Context } from 'hono';
import { z } from 'zod';
import type { SessionUser } from '../../app/context.js';
import { AppError } from '../../app/errors.js';
import { audit } from '../../platform/audit.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { saveTeamTx } from '../administration/service.js';
import { ScimError } from './error.js';

export const CORE_GROUP = 'urn:ietf:params:scim:schemas:core:2.0:Group';
const { team, scimGroup } = schema;
const memberList = z.array(z.object({ value: z.string().trim().min(1).max(100) })).max(1000);
const fields = z.object({
  displayName: z.string().trim().min(1).max(120),
  externalId: z.string().trim().min(1).max(255).optional(),
  members: memberList.default([]),
});
const patch = z.object({ Operations: z.array(z.object({
  op: z.string(), path: z.string().optional(), value: z.unknown().optional(),
})).min(1).max(100) });
type Group = Pick<typeof team.$inferSelect, 'id' | 'name' | 'version' | 'memberIds'> & { externalId: string | null };
const resource = (g: Group) => ({
  schemas: [CORE_GROUP], id: g.id, displayName: g.name, externalId: g.externalId ?? undefined,
  members: g.memberIds.map(value => ({ value })), meta: { resourceType: 'Group' },
});
const invalid = () => new ScimError(400, 'Invalid group name, external ID or members.', 'invalidValue');
const conflict = () => new ScimError(409, 'Group name or external ID already in use.', 'uniqueness');

function applyPatch(current: Group, body: unknown) {
  const ops = patch.safeParse(body);
  if (!ops.success) throw invalid();
  const members = new Set(current.memberIds);
  let name = current.name;
  for (const change of ops.data.Operations) {
    const op = change.op.toLowerCase();
    const path = change.path?.trim() ?? '';
    if (!['add', 'replace', 'remove'].includes(op)) throw invalid();
    const match = /^members\[value\s+eq\s+"([^"]+)"\]$/i.exec(path);
    if (match && op === 'remove') {
      members.delete(match[1]!);
      continue;
    }
    if (path.toLowerCase() === 'displayname' && op !== 'remove' && typeof change.value === 'string') {
      name = change.value;
      continue;
    }
    if (!path && op !== 'remove') {
      const parsed = fields.pick({ displayName: true }).partial().extend({ members: memberList.optional() }).strict().safeParse(change.value);
      if (!parsed.success || !Object.keys(parsed.data).length) throw invalid();
      if (parsed.data.displayName) name = parsed.data.displayName;
      if (!parsed.data.members) continue;
      change.value = parsed.data.members;
    } else if (path.toLowerCase() !== 'members') throw new ScimError(400, 'Unsupported group patch path.', 'invalidPath');
    if (op === 'remove' && change.value === undefined) { members.clear(); continue; }
    const list = memberList.safeParse(change.value);
    if (!list.success) throw invalid();
    if (op === 'replace') members.clear();
    for (const { value } of list.data) {
      if (op === 'remove') members.delete(value);
      else members.add(value);
    }
    if (members.size > 1000) throw invalid();
  }
  return { displayName: name, members: [...members].map(value => ({ value })) };
}

export async function groups(c: Context, who: { actor: SessionUser; workspaceId: string; tokenId: string }, path: string) {
  const { workspaceId, actor } = who;
  const method = c.req.method;
  const id = path === '/Groups' ? null : path.slice('/Groups/'.length);
  if (id !== null && !z.string().uuid().safeParse(id).success) throw new ScimError(404, 'Group not found.');
  const visible = and(eq(team.workspaceId, workspaceId), eq(team.archived, false));
  const select = (q: typeof db | Tx) => q.select({
    id: team.id, name: team.name, memberIds: team.memberIds, version: team.version,
    projectIds: team.projectIds, externalId: scimGroup.externalId,
  }).from(team).innerJoin(scimGroup, eq(scimGroup.teamId, team.id));
  if (method === 'GET') {
    if (id) {
      const [row] = await select(db).where(and(visible, eq(team.id, id)));
      if (!row) throw new ScimError(404, 'Group not found.');
      return { status: 200, body: resource(row) };
    }
    const filter = c.req.query('filter');
    const f = filter && /^(displayName|externalId)\s+eq\s+"([^"]+)"$/i.exec(filter.trim());
    if (filter && !f) throw new ScimError(400, 'Unsupported group filter.', 'invalidFilter');
    const where = and(visible, f ? (f[1]!.toLowerCase() === 'externalid'
      ? eq(scimGroup.externalId, f[2]!) : sql`lower(${team.name}) = lower(${f[2]!})`) : undefined);
    const startIndex = Math.max(1, Number(c.req.query('startIndex') ?? 1));
    const count = Math.min(200, Math.max(0, Number(c.req.query('count') ?? 100)));
    if (!Number.isSafeInteger(startIndex) || !Number.isSafeInteger(count)) throw invalid();
    const [total] = await db.select({ n: sql<number>`count(*)::int` }).from(team)
      .innerJoin(scimGroup, eq(scimGroup.teamId, team.id)).where(where);
    const rows = await select(db).where(where).orderBy(team.id).offset(startIndex - 1).limit(count);
    return { status: 200, body: { schemas: ['urn:ietf:params:scim:api:messages:2.0:ListResponse'],
      totalResults: total!.n, startIndex, itemsPerPage: rows.length, Resources: rows.map(resource) } };
  }
  if (id ? !['PUT', 'PATCH', 'DELETE'].includes(method) : method !== 'POST') throw new ScimError(405, 'Unsupported group method.');
  const body: unknown = method === 'DELETE' ? null : await c.req.json().catch(() => null);
  return db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${workspaceId}))`);
    const [old] = id ? await select(tx).where(and(visible, eq(team.id, id))).for('update') : [];
    if (id && !old) throw new ScimError(404, 'Group not found.');
    const deleting = method === 'DELETE';
    const parsed = fields.safeParse(deleting ? { displayName: old!.name } : method === 'PATCH' ? applyPatch(old!, body) : body);
    if (!parsed.success) throw invalid();
    const { displayName: name, members } = parsed.data;
    const externalId = parsed.data.externalId ?? old?.externalId ?? null;
    const memberIds = [...new Set(members.map(m => m.value))].sort();
    const [sameName] = await tx.select({ id: team.id }).from(team)
      .where(and(visible, sql`lower(${team.name}) = lower(${name})`, old ? sql`${team.id} <> ${old.id}` : undefined)).limit(1);
    const [sameId] = externalId ? await select(tx).where(and(visible, eq(scimGroup.externalId, externalId))) : [];
    const current = old ?? sameId;
    if (!deleting && ((sameName && sameName.id !== current?.id) || (sameId && sameId.id !== current?.id))) throw conflict();
    if (!deleting && current && current.name === name && current.externalId === externalId &&
      JSON.stringify([...current.memberIds].sort()) === JSON.stringify(memberIds)) return { status: 200, body: resource(current) };
    if (!old && sameId) throw conflict();
    const teamId = id ?? randomUUID();
    try {
      const saved = await saveTeamTx(tx, actor, workspaceId, {
        opId: randomUUID(), id: teamId, expectedVersion: old?.version ?? 0, name,
        memberIds, projectIds: deleting ? [] : old?.projectIds ?? [], archived: deleting,
      });
      if (!old) await tx.insert(scimGroup).values({ teamId, externalId });
      else if (externalId !== old.externalId) await tx.update(scimGroup).set({ externalId }).where(eq(scimGroup.teamId, teamId));
      const before = new Set(old?.memberIds);
      const after = new Set(memberIds);
      await audit(tx, { action: deleting ? 'scim.group.delete' : old ? 'scim.group.update' : 'scim.group.create',
        actorId: actor.id, workspaceId, target: teamId, detail: { tokenId: who.tokenId,
          added: memberIds.filter(m => !before.has(m)), removed: [...before].filter(m => !after.has(m)) } });
      return { status: deleting ? 204 : old ? 200 : 201, body: deleting ? null : resource({ ...saved, externalId }) };
    } catch (e) {
      if (e instanceof AppError) throw new ScimError(e.status, 'Group change rejected.', 'invalidValue');
      throw e;
    }
  });
}
