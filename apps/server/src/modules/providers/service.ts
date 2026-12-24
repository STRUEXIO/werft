import { randomUUID } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import type { ProviderAccessDto, ProviderBriefDto, ProviderDto } from '@werft/contracts';
import type { SessionUser } from '../../app/context.js';
import { forbidden, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { runOperation } from '../../platform/ops.js';
import { requireWorkspace } from '../workspaces/policy.js';
import { checkedSmallImage, smallImageBytes } from '../../platform/smallImage.js';
import { readProviderFile } from './table.js';
import { guests as projectGuests } from '../projects/guests.js';
import type { ProjectCtx } from '../tasks/service.js';

/**
 * ADR 0348: service provider directory of a workspace. Members of the workspace read and write; deleting is for
 * admins (archiving for everyone). Experiences are appended, never edited – each with author, date and project.
 */
type Row = typeof schema.workspaceProvider.$inferSelect;
const { workspaceProvider } = schema;

const avg = (r: Row) => (r.experiences.length ? Math.round((r.experiences.reduce((n, e) => n + e.rating, 0) / r.experiences.length) * 10) / 10 : null);
export function toDto(r: Row): ProviderDto {
  return {
    id: r.id,
    workspaceId: r.workspaceId,
    name: r.name,
    trade: r.trade,
    contactName: r.contactName,
    email: r.email,
    phone: r.phone,
    website: r.website,
    address: r.address,
    notes: r.notes,
    contractUntil: r.contractUntil,
    contractNote: r.contractNote,
    logoUrl: r.logo ? `/api/workspaces/${r.workspaceId}/providers/${r.id}/logo?v=${r.updatedAt.getTime()}` : null,
    rating: avg(r),
    experiences: [...r.experiences].reverse().map(({ id, at, rating, text, projectName, authorName }) => ({ id, at, rating, text, projectName, authorName })),
    archived: !!r.archivedAt,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    version: r.version,
  };
}

async function own(q: Tx | typeof db, workspaceId: string, id: string, lock = false) {
  const base = q.select().from(workspaceProvider).where(and(eq(workspaceProvider.id, id), eq(workspaceProvider.workspaceId, workspaceId)));
  const [row] = lock ? await (base as unknown as { for: (m: 'update') => Promise<Row[]> }).for('update') : await base;
  if (!row) throw notFound('Diesen Dienstleister gibt es nicht (mehr).');
  return row;
}

export async function list(actor: SessionUser, workspaceId: string): Promise<ProviderDto[]> {
  await requireWorkspace(actor, workspaceId);
  return (await db.select().from(workspaceProvider).where(eq(workspaceProvider.workspaceId, workspaceId)).orderBy(asc(workspaceProvider.name)).limit(2000)).map(toDto);
}

export async function create(actor: SessionUser, workspaceId: string, input: Omit<ProviderDto, 'id' | 'workspaceId' | 'logoUrl' | 'rating' | 'experiences' | 'archived' | 'createdAt' | 'updatedAt' | 'version'> & { opId: string; id?: string; logo?: string | null }) {
  await requireWorkspace(actor, workspaceId);
  const { opId, id, logo, ...fields } = input;
  return runOperation<ProviderDto>({ scope: workspaceId, actorId: actor.id, opId, kind: 'provider.create', request: input }, 201, async (tx) => {
    const [row] = await tx.insert(workspaceProvider).values({ id: id ?? randomUUID(), workspaceId, ...fields, logo: checkedSmallImage(logo, 'logo'), createdBy: actor.id }).onConflictDoNothing().returning();
    if (!row) throw unprocessable('Diese Kennung ist schon vergeben.');
    return toDto(row);
  });
}

type ProviderFields = Pick<ProviderDto, 'name' | 'trade' | 'contactName' | 'email' | 'phone' | 'website' | 'address' | 'notes' | 'contractUntil' | 'contractNote'> & { logo: string | null };
export async function update(actor: SessionUser, workspaceId: string, id: string, input: { opId: string; expectedVersion: number; patch: Partial<ProviderFields> & { archived?: boolean } }) {
  await requireWorkspace(actor, workspaceId);
  return runOperation<ProviderDto>({ scope: workspaceId, actorId: actor.id, opId: input.opId, kind: 'provider.update', request: { id, ...input } }, 200, async (tx) => {
    const row = await own(tx, workspaceId, id, true);
    if (row.version !== input.expectedVersion) throw versionConflict(toDto(row));
    const { archived, ...p } = input.patch;
    const [next] = await tx
      .update(workspaceProvider)
      
      .set({ ...p, ...('logo' in p ? { logo: checkedSmallImage(p.logo, 'logo') } : {}), ...(archived !== undefined ? { archivedAt: archived ? new Date() : null } : {}), updatedAt: new Date(), version: row.version + 1 })
      .where(eq(workspaceProvider.id, id))
      .returning();
    return toDto(next!);
  });
}

export async function addExperience(actor: SessionUser, workspaceId: string, id: string, input: { opId: string; rating: number; text: string; projectId?: string | null }) {
  await requireWorkspace(actor, workspaceId);
  return runOperation<ProviderDto>({ scope: workspaceId, actorId: actor.id, opId: input.opId, kind: 'provider.experience', request: { id, ...input } }, 200, async (tx) => {
    const row = await own(tx, workspaceId, id, true);
    if (row.experiences.length >= 200) throw unprocessable('Höchstens 200 Erfahrungen je Dienstleister.');
    let projectName: string | null = null;
    if (input.projectId) {
      const [p] = await tx.select({ name: schema.project.name, ws: schema.project.workspaceId }).from(schema.project).where(eq(schema.project.id, input.projectId));
      const [m] = await tx.select({ r: schema.projectMember.role }).from(schema.projectMember).where(and(eq(schema.projectMember.projectId, input.projectId), eq(schema.projectMember.userId, actor.id)));
      if (!p || p.ws !== workspaceId || !m || m.r === 'guest') throw unprocessable('Dieses Projekt gibt es hier nicht.');
      projectName = p.name;
    }
    const exp = { id: randomUUID().slice(0, 8), at: new Date().toISOString(), rating: input.rating, text: input.text, projectName, projectId: input.projectId ?? null, authorId: actor.id, authorName: actor.name ?? null };
    const [next] = await tx.update(workspaceProvider).set({ experiences: [...row.experiences, exp], updatedAt: new Date() }).where(eq(workspaceProvider.id, id)).returning();
    return toDto(next!);
  });
}

export async function remove(actor: SessionUser, workspaceId: string, id: string, opId: string) {
  const { role } = await requireWorkspace(actor, workspaceId);
  return runOperation<{ id: string }>({ scope: workspaceId, actorId: actor.id, opId, kind: 'provider.remove', request: { id } }, 200, async (tx) => {
    const row = await own(tx, workspaceId, id, true);
    if (role !== 'admin' && row.createdBy !== actor.id) throw forbidden('Löschen dürfen Admins und wer den Eintrag angelegt hat – archivieren dürfen alle.');
    await tx.delete(workspaceProvider).where(eq(workspaceProvider.id, id));
    return { id };
  });
}

/** For a project (leads and members, never guests): active providers of its workspace, short */
export async function forProject(ctx: ProjectCtx & { role: string }): Promise<ProviderBriefDto[]> {
  if (ctx.role === 'guest') throw forbidden('Das Dienstleisterverzeichnis sehen Mitglieder der Arbeitsgruppe.');
  const rows = await db.select().from(workspaceProvider).where(eq(workspaceProvider.workspaceId, ctx.workspaceId)).orderBy(asc(workspaceProvider.name)).limit(2000);
  return rows.filter((r) => !r.archivedAt).map((r) => ({ id: r.id, name: r.name, trade: r.trade, contactName: r.contactName, email: r.email, phone: r.phone, rating: avg(r) }));
}

/** Logo as bytes – for members of the workspace, like the directory itself */
export async function logo(actor: SessionUser, workspaceId: string, id: string) {
  await requireWorkspace(actor, workspaceId);
  const row = await own(db, workspaceId, id);
  return row.logo ? smallImageBytes(row.logo) : null;
}

/**
 * Import from a table (Excel, CSV) or address cards (vCard). Rows whose name already exists in the directory are
 * skipped and named – the import never overwrites. At most 500 entries per file.
 */
export async function importFile(actor: SessionUser, workspaceId: string, input: { opId: string; name: string; data: Uint8Array }) {
  await requireWorkspace(actor, workspaceId);
  const parsed = readProviderFile(input.name, input.data);
  return runOperation<{ imported: number; skipped: string[]; warnings: string[]; items: ProviderDto[] }>({ scope: workspaceId, actorId: actor.id, opId: input.opId, kind: 'provider.import', request: { name: input.name, size: input.data.length } }, 200, async (tx) => {
    const existing = await tx.select({ name: workspaceProvider.name }).from(workspaceProvider).where(eq(workspaceProvider.workspaceId, workspaceId));
    const seen = new Set(existing.map((x) => x.name.trim().toLowerCase()));
    if (existing.length + parsed.rows.length > 2000) throw unprocessable('Höchstens 2000 Dienstleister je Arbeitsgruppe.');
    const skipped: string[] = [];
    const values = [];
    for (const r of parsed.rows) {
      const k = r.name.trim().toLowerCase();
      if (seen.has(k)) {
        skipped.push(r.name);
        continue;
      }
      seen.add(k);
      values.push({ id: randomUUID(), workspaceId, ...r, createdBy: actor.id });
    }
    const rows = values.length ? await tx.insert(workspaceProvider).values(values).returning() : [];
    return { imported: rows.length, skipped, warnings: parsed.warnings, items: rows.map(toDto) };
  });
}

/**
 * Who of this provider has guest access where: linked project contacts (ADR 0351) with an e-mail that has a guest
 * access or an open invitation in that project. Only projects the asking person leads – guest lists are for leads.
 */
export async function access(actor: SessionUser, workspaceId: string, id: string): Promise<ProviderAccessDto[]> {
  await requireWorkspace(actor, workspaceId);
  await own(db, workspaceId, id);
  const rows = await db
    .select({ projectId: schema.project.id, projectName: schema.project.name, name: schema.projectContact.name, email: schema.projectContact.email })
    .from(schema.projectContact)
    .innerJoin(schema.project, eq(schema.project.id, schema.projectContact.projectId))
    .innerJoin(schema.projectMember, and(eq(schema.projectMember.projectId, schema.project.id), eq(schema.projectMember.userId, actor.id), eq(schema.projectMember.role, 'lead')))
    .where(and(eq(schema.projectContact.providerId, id), eq(schema.project.workspaceId, workspaceId)));
  const out: ProviderAccessDto[] = [];
  const byProject = new Map<string, typeof rows>();
  for (const r of rows) if (r.email) byProject.set(r.projectId, [...(byProject.get(r.projectId) ?? []), r]);
  for (const [projectId, contacts] of byProject) {
    const g = await projectGuests(projectId, workspaceId);
    for (const c of contacts) {
      const mail = c.email!.trim().toLowerCase();
      const guest = g.guests.find((x) => x.email.toLowerCase() === mail);
      const inv = guest ? undefined : g.invitations.find((x) => x.email.toLowerCase() === mail);
      if (guest) out.push({ projectId, projectName: c.projectName, contactName: c.name, state: 'guest', access: guest.access, until: guest.until });
      else if (inv) out.push({ projectId, projectName: c.projectName, contactName: c.name, state: 'invited', access: inv.access, until: inv.until });
    }
  }
  return out.sort((a, b) => a.projectName.localeCompare(b.projectName));
}
