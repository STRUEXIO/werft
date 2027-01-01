/*
 * F14 (ADR 0287): rights of data subjects – export of all data about a person (Art. 15/20 GDPR) and deletion of an
 * account (Art. 17). Both for the person themself and for the user administration.
 *
 * Export: every table with a foreign key to "user" is read generically (the schema decides, nothing to forget when a
 * module is added), without secret columns. For the person themself rows of projects they no longer belong to are
 * left out – those belong to the organization and are part of the export by the administration.
 *
 * Deletion: the account row is deleted; foreign keys decide the rest (personal rows cascade, authorship in shared
 * content becomes "former member"). Private areas are emptied first – without an owner nobody could see their
 * content, but it would still be stored. Copies outside foreign keys are scrubbed: e-mail in the audit log, names and
 * addresses in the event history, pending invitations and mails, sign-in links.
 */
import { and, eq, ne, sql } from 'drizzle-orm';
import { wouldRemoveLastAdmin } from '@werft/domain';
import type { SessionUser } from '../../app/context.js';
import { badRequest, forbidden, notFound, unprocessable } from '../../app/errors.js';
import { audit } from '../../platform/audit.js';
import { db, schema as s, type Tx } from '../../platform/db/index.js';
import { emitEvent, notifyMeChanged } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { adminActor } from '../administration/users.js';
import { removeBlobs, BLOB_TABLES } from '../projects/trash.js';
import { requireAdminScope } from '../workspaces/policy.js';

type Row = Record<string, unknown>;
const SECRET = /password|token|secret|hash|credential|cipher|sealed|^public_key$|^p256dh$|^auth$|^counter$|^value$/i;
const MAX_ROWS = 20_000;

let fkCache: { table: string; column: string }[] | null = null;
async function userReferences(): Promise<{ table: string; column: string }[]> {
  if (fkCache) return fkCache;
  const rows = (await db.execute(sql`
    select c.conrelid::regclass::text as table, a.attname::text as column
    from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
    where c.contype = 'f' and c.confrelid = '"user"'::regclass
    order by 1, 2`)) as unknown as { table: string; column: string }[];
  fkCache = rows.map((r) => ({ table: r.table.replace(/^"|"$/g, ''), column: r.column }));
  return fkCache;
}

async function columnsOf(table: string): Promise<string[]> {
  const rows = (await db.execute(sql`select column_name::text as c from information_schema.columns where table_schema = 'public' and table_name = ${table} order by ordinal_position`)) as unknown as { c: string }[];
  return rows.map((r) => r.c);
}

const ident = (x: string) => `"${x.replaceAll('"', '""')}"`;

export interface PersonalExport {
  format: 'werft-personal-data';
  version: 1;
  exportedAt: string;
  scope: 'self' | 'administration';
  notice: string;
  account: Row;
  tables: Record<string, Row[]>;
  auditLog: Row[];
  invitations: Row[];
  /** ADR 0300: mails Werft sent to this address (delivery log) */
  deliveries: Row[];
}

/** Collect all data about one person */
export async function collect(userId: string, scope: 'self' | 'administration'): Promise<PersonalExport> {
  const [u] = await db.select().from(s.user).where(eq(s.user.id, userId));
  if (!u) throw notFound();
  const memberOf = scope === 'self'
    ? ((await db.execute(sql`select project_id::text as id from project_member where user_id = ${userId}`)) as unknown as { id: string }[]).map((r) => r.id)
    : null;
  const tables: Record<string, Row[]> = {};
  for (const { table, column } of await userReferences()) {
    const cols = (await columnsOf(table)).filter((c) => !SECRET.test(c));
    if (!cols.length) continue;
    const projectFilter = memberOf && cols.includes('project_id') && table !== 'project_member'
      ? memberOf.length ? ` and project_id::text in (${memberOf.map((id) => `'${id.replaceAll("'", "''")}'`).join(',')})` : ' and false'
      : '';
    const rows = (await db.execute(sql.raw(`select ${cols.map(ident).join(', ')} from ${ident(table)} where ${ident(column)} = '${userId.replaceAll("'", "''")}'${projectFilter} limit ${MAX_ROWS}`))) as unknown as Row[];
    if (rows.length) tables[`${table}.${column}`] = rows;
  }
  const auditLog = (await db.execute(sql`select at, action, via, ip, workspace_id, project_id, target, detail from audit_log where actor_id = ${userId} order by at desc limit ${MAX_ROWS}`)) as unknown as Row[];
  const invitations = (await db.execute(sql`select workspace_id, role, created_at, accepted_at from invitation where lower(email) = lower(${u.email})`)) as unknown as Row[];
  const deliveries = (await db.execute(sql`select at, channel, kind, subject, workspace_id, project_id, trigger, status, error, attempts from delivery_log where recipient = lower(${u.email}) order by at desc limit ${MAX_ROWS}`)) as unknown as Row[];
  return {
    format: 'werft-personal-data',
    version: 1,
    exportedAt: new Date().toISOString(),
    scope,
    notice: scope === 'self'
      ? 'Alle in Werft gespeicherten Daten zu deinem Konto: Kontodaten, Mitgliedschaften, Einstellungen und Inhalte, die du in Projekten mit Zugang angelegt hast. Inhalte anderer Personen sind nicht enthalten.'
      : 'Export durch die Benutzerverwaltung: alle Datensätze mit Bezug auf dieses Konto, auch aus Projekten ohne heutigen Zugang. Vor der Weitergabe an die betroffene Person Inhalte Dritter prüfen.',
    account: { id: u.id, name: u.name, email: u.email, emailVerified: u.emailVerified, image: u.image, language: u.language, createdAt: u.createdAt, updatedAt: u.updatedAt, isInstanceAdmin: u.isInstanceAdmin, adminScopes: u.adminScopes },
    tables,
    auditLog,
    invitations,
    deliveries,
  };
}

export async function exportSelf(actor: SessionUser) {
  const data = await collect(actor.id, 'self');
  await audit(db, { action: 'user.export', actorId: actor.id, target: actor.id, detail: { by: 'self', tables: Object.keys(data.tables).length } });
  return data;
}

export async function exportForAdmin(actor: SessionUser, userId: string) {
  requireAdminScope(actor, 'users');
  await db.transaction(async (tx) => adminActor(tx, actor, userId));
  const data = await collect(userId, 'administration');
  await audit(db, { action: 'user.export', actorId: actor.id, target: userId, detail: { by: 'administration', tables: Object.keys(data.tables).length } });
  return data;
}

/* ---------- deletion ---------- */

export interface DeletionPreview {
  name: string;
  /** reasons that stop the deletion until someone acts (hand over administration or project lead) */
  blockers: { kind: 'last_instance_admin' | 'last_workspace_admin' | 'last_project_lead' | 'managed'; names: string[] }[];
  counts: { workspaces: number; projects: number; privateAreas: number; tasksCreated: number; comments: number; timeEntries: number };
}

async function blockersOf(q: Tx | typeof db, userId: string, self: boolean): Promise<DeletionPreview['blockers']> {
  const out: DeletionPreview['blockers'] = [];
  const [u] = await q.select({ admin: s.user.isInstanceAdmin }).from(s.user).where(eq(s.user.id, userId));
  if (u?.admin) {
    const [o] = (await q.execute(sql`select count(*)::int as n from "user" where is_instance_admin and id <> ${userId}`)) as unknown as { n: number }[];
    if (!o?.n) out.push({ kind: 'last_instance_admin', names: [] });
  }
  const wss = (await q.execute(sql`select w.id::text as id, w.name from workspace_member m join workspace w on w.id = m.workspace_id where m.user_id = ${userId} and m.role = 'admin'`)) as unknown as { id: string; name: string }[];
  const lastAdmin: string[] = [];
  for (const w of wss) {
    const all = await q.select({ userId: s.workspaceMember.userId, role: s.workspaceMember.role, suspended: s.workspaceMember.suspended }).from(s.workspaceMember).where(eq(s.workspaceMember.workspaceId, w.id));
    if (all.length > 1 && wouldRemoveLastAdmin(all, { userId, removed: true })) lastAdmin.push(w.name);
  }
  if (lastAdmin.length) out.push({ kind: 'last_workspace_admin', names: lastAdmin });
  const leads = (await q.execute(sql`
    select p.name from project_member m join project p on p.id = m.project_id
    where m.user_id = ${userId} and m.role = 'lead' and p.trashed_at is null
      and exists (select 1 from project_member o where o.project_id = p.id and o.user_id <> ${userId})
      and not exists (select 1 from project_member o where o.project_id = p.id and o.user_id <> ${userId} and o.role = 'lead')
    order by p.name limit 20`)) as unknown as { name: string }[];
  if (leads.length) out.push({ kind: 'last_project_lead', names: leads.map((r) => r.name) });
  if (self) {
    const [m] = (await q.execute(sql`select count(*)::int as n from scim_identity where user_id = ${userId}`)) as unknown as { n: number }[];
    if (m?.n) out.push({ kind: 'managed', names: [] });
  }
  return out;
}

async function preview(userId: string, self: boolean): Promise<DeletionPreview> {
  const [u] = await db.select({ name: s.user.name }).from(s.user).where(eq(s.user.id, userId));
  if (!u) throw notFound();
  const n = async (q: string) => Number(((await db.execute(sql.raw(q.replaceAll('$1', `'${userId.replaceAll("'", "''")}'`)))) as unknown as { n: number }[])[0]?.n ?? 0);
  return {
    name: u.name,
    blockers: await blockersOf(db, userId, self),
    counts: {
      workspaces: await n(`select count(*)::int as n from workspace_member where user_id = $1`),
      projects: await n(`select count(*)::int as n from project_member where user_id = $1`),
      privateAreas: await n(`select count(*)::int as n from area where owner_id = $1 and visibility = 'private'`),
      tasksCreated: await n(`select count(*)::int as n from task where created_by = $1`),
      comments: await n(`select count(*)::int as n from comment where author_id = $1`),
      timeEntries: await n(`select count(*)::int as n from time_entry where user_id = $1`),
    },
  };
}

export const previewSelf = (actor: SessionUser) => preview(actor.id, true);
export async function previewForAdmin(actor: SessionUser, userId: string) {
  requireAdminScope(actor, 'users');
  if (userId === actor.id) throw badRequest('Das eigene Konto löschst du in deinem Profil.');
  return preview(userId, false);
}

/** Tables with an `area_id` whose rows are content of an area (deleted with a private area) */
const AREA_CONTENT = ['task', 'task_list', 'doc_page', 'journal_entry', 'talk_topic', 'project_event', 'intake_item', 'intake_form', 'intake_channel', 'budget_line', 'decision_request', 'project_contact', 'project_goal', 'project_resource', 'project_risk', 'project_shift'] as const;

async function emptyPrivateAreas(tx: Tx, userId: string): Promise<{ areas: number; projects: string[] }> {
  const areas = (await tx.execute(sql`select id::text as id, project_id::text as project from area where owner_id = ${userId} and visibility = 'private' for update`)) as unknown as { id: string; project: string }[];
  if (!areas.length) return { areas: 0, projects: [] };
  const ids = sql.join(areas.map((a) => sql`${a.id}::uuid`), sql`, `);
  // files live in folders of the area; delete them before the folders (no cascade from folder to file)
  await tx.execute(sql`delete from file where folder_id in (with recursive f as (select id from folder where area_id in (${ids}) union all select c.id from folder c join f on c.parent_id = f.id) select id from f)`);
  await tx.execute(sql`delete from folder where id in (with recursive f as (select id from folder where area_id in (${ids}) union all select c.id from folder c join f on c.parent_id = f.id) select id from f)`);
  // subtasks and pages below content of the area go with it
  await tx.execute(sql`delete from task where id in (with recursive t as (select id from task where area_id in (${ids}) union all select c.id from task c join t on c.parent_id = t.id) select id from t)`);
  await tx.execute(sql`delete from doc_page where id in (with recursive p as (select id from doc_page where area_id in (${ids}) union all select c.id from doc_page c join p on c.parent_id = p.id) select id from p)`);
  for (const t of AREA_CONTENT) if (t !== 'task' && t !== 'doc_page') await tx.execute(sql.raw(`delete from ${ident(t)} where area_id in (${areas.map((a) => `'${a.id}'::uuid`).join(', ')})`));
  // their history in the project stream (titles, texts) – only ever delivered to the owner
  await tx.execute(sql`delete from event where area_id in (${ids})`);
  await tx.execute(sql`delete from area where id in (${ids})`);
  return { areas: areas.length, projects: [...new Set(areas.map((a) => a.project))] };
}

async function deleteAccount(actor: SessionUser, userId: string, opId: string, by: 'self' | 'administration') {
  let keys: string[] = [];
  const r = await runOperation<{ deleted: true }>({ scope: 'instance', actorId: actor.id, opId, kind: 'user.delete', request: { userId, by } }, 200, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('werft.admins'))`);
    const [u] = await tx.select().from(s.user).where(eq(s.user.id, userId)).for('update');
    if (!u) throw notFound();
    const blockers = await blockersOf(tx, userId, by === 'self');
    if (blockers.length) throw unprocessable(blockerText(blockers), { blockers: blockers.map((b) => b.kind) });
    const workspaces = await tx.select({ id: s.workspaceMember.workspaceId }).from(s.workspaceMember).where(eq(s.workspaceMember.userId, userId));
    const projects = (await tx.execute(sql`select m.project_id::text as id, p.workspace_id::text as ws from project_member m join project p on p.id = m.project_id where m.user_id = ${userId}`)) as unknown as { id: string; ws: string }[];
    // files: remember blobs of affected projects, remove what is no longer referenced after the commit
    const priv = (await tx.execute(sql`select distinct project_id::text as id from area where owner_id = ${userId} and visibility = 'private'`)) as unknown as { id: string }[];
    keys = [];
    for (const p of priv) for (const t of BLOB_TABLES) keys.push(...((await tx.execute(sql.raw(`select storage_key as k from "${t}" where project_id = '${p.id}' and storage_key is not null`))) as unknown as { k: string }[]).map((x) => x.k));
    const emptied = await emptyPrivateAreas(tx, userId);
    // Also invalidate project history for memberships that ended before deletion.
    const former = await tx.delete(s.formerMember).where(eq(s.formerMember.userId, userId)).returning({ id: s.formerMember.projectId });
    for (const { id } of former) {
      if (projects.some(p => p.id === id)) continue;
      const [p] = await tx.select({ workspaceId: s.project.workspaceId }).from(s.project).where(eq(s.project.id, id));
      if (p) await emitEvent(tx, { scope: { type: 'project', id }, workspaceId: p.workspaceId, type: 'project.member.removed', actorId: null, opId, entityId: userId });
    }
    // copies outside foreign keys
    const email = u.email;
    await tx.execute(sql`update audit_log set actor_email = null where actor_id = ${userId}`);
    await tx.execute(sql`update audit_log set target = null where target = ${email}`);
    await tx.execute(sql`update audit_log set detail = replace(detail::text, ${JSON.stringify(email).slice(1, -1)}, '')::jsonb where detail::text like ${'%' + email + '%'}`);
    await tx.execute(sql`update event set payload = replace(replace(payload::text, ${JSON.stringify(email)}, '""'), ${JSON.stringify(u.name)}, '""')::jsonb where entity_id = ${userId}`);
    await tx.execute(sql`update event set payload = replace(payload::text, ${JSON.stringify(email)}, '""')::jsonb where payload::text like ${'%' + email + '%'}`);
    await tx.execute(sql`update emergency_access set user_name = null where user_id = ${userId}`);
    await tx.execute(sql`delete from invitation where lower(email) = lower(${email})`);
    // ADR 0300: Shipping log – mails to the address away, triggered deliveries without person
    await tx.execute(sql`delete from delivery_log where recipient = lower(${email})`);
    await tx.execute(sql`update delivery_log set actor_id = null where actor_id = ${userId}`);
    await tx.execute(sql`delete from verification where identifier ilike ${'%' + email + '%'} or value ilike ${'%' + email + '%'}`);
    await tx.execute(sql`delete from job where status = 'pending' and payload::text ilike ${'%' + email + '%'}`);
    await tx.execute(sql`delete from sign_in_code where user_id = ${userId}`);
    // let open windows of other people update their member lists
    for (const w of workspaces) await emitEvent(tx, { scope: { type: 'workspace' as const, id: w.id }, workspaceId: w.id, type: 'member.removed', actorId: actor.id === userId ? null : actor.id, opId, entityId: userId });
    for (const p of projects) await emitEvent(tx, { scope: { type: 'project' as const, id: p.id }, workspaceId: p.ws, type: 'project.member.removed', actorId: actor.id === userId ? null : actor.id, opId, entityId: userId });
    await notifyMeChanged(tx, userId);
    await tx.delete(s.user).where(eq(s.user.id, userId));
    // the operation itself lands in the audit log (kind user.delete, target = id, no e-mail); counts for the record
    await audit(tx, { action: 'user.delete.summary', actorId: by === 'self' ? null : actor.id, target: userId, detail: { by, workspaces: workspaces.length, projects: projects.length, privateAreas: emptied.areas } });
    return { deleted: true as const };
  });
  if (!r.replayed) await removeBlobs(keys);
  return r;
}

function blockerText(b: DeletionPreview['blockers']): string {
  const parts = b.map((x) =>
    x.kind === 'last_instance_admin' ? 'Es ist die einzige Instanz-Administration – zuerst eine weitere Person dazu ernennen.'
      : x.kind === 'last_workspace_admin' ? `Einzige Administration in: ${x.names.join(', ')} – zuerst eine weitere Person zur Administration machen.`
      : x.kind === 'last_project_lead' ? `Einzige Projektleitung in: ${x.names.join(', ')} – zuerst die Leitung übergeben.`
      : 'Das Konto wird von der Organisation über SCIM verwaltet – die Löschung übernimmt die Administration.');
  return parts.join(' ');
}

export async function deleteSelf(actor: SessionUser, input: { opId: string; confirmEmail: string }, sessionCreatedAt: Date | null) {
  if (input.confirmEmail.trim().toLowerCase() !== actor.email.toLowerCase()) throw badRequest('Zum Löschen deine E-Mail-Adresse genau eingeben.', { confirmEmail: ['abweichend'] });
  // like linking a sign-in method: only with a sign-in from the last 24 hours
  if (!sessionCreatedAt || sessionCreatedAt.getTime() < Date.now() - 24 * 3600_000) throw forbidden('Bitte melde dich erneut an und lösche das Konto dann.');
  return deleteAccount(actor, actor.id, input.opId, 'self');
}

export async function deleteForAdmin(actor: SessionUser, userId: string, input: { opId: string; confirmEmail: string }) {
  requireAdminScope(actor, 'users');
  if (userId === actor.id) throw badRequest('Das eigene Konto löschst du in deinem Profil.');
  const [u] = await db.select({ email: s.user.email }).from(s.user).where(and(eq(s.user.id, userId), ne(s.user.id, actor.id)));
  if (!u) throw notFound();
  if (input.confirmEmail.trim().toLowerCase() !== u.email.toLowerCase()) throw badRequest('Zum Löschen die E-Mail-Adresse des Kontos genau eingeben.', { confirmEmail: ['abweichend'] });
  await db.transaction(async (tx) => adminActor(tx, actor, userId));
  return deleteAccount(actor, userId, input.opId, 'administration');
}
