import { createHash } from 'node:crypto';
import { isProjectPhotoUrl } from '@werft/contracts';
import { isLinkGuestEmail } from '@werft/domain';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { BrandLevel, BrandOrigin, Branding, BrandingDto, brandingInput, instanceInput, teamInput, profileInput, adminUserInput } from '@werft/contracts';
import type { SessionUser } from '../../app/context.js';
import { badRequest, notFound, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent, notifyMeChanged } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { getProject } from '../projects/repository.js';
import { requireWorkspace, requireInstanceAdmin } from '../workspaces/policy.js';
import { emptyBrand, getAppearance, getInstance, getTeam } from './repository.js';
import type { BrandScope } from './policy.js';
import { imapOf, instanceDto, loadRuntimeSettings, smtpOf } from './runtime.js';
import { seal } from './vault.js';

/** Check signature: even directly sent data must actually be raster images. */
export function validateImage(image: string | null, max = 135_000) {
  if (!image) return;
  const [head, data] = image.split(','),
    b = Buffer.from(data ?? '', 'base64');
  const ok =
    head === 'data:image/png;base64'
      ? b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      : head === 'data:image/jpeg;base64'
        ? b[0] === 255 && b[1] === 216 && b[2] === 255
        : head === 'data:image/webp;base64' && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP';
  if (!ok || b.length > max) throw badRequest('Bitte ein kleines PNG-, JPEG- oder WebP-Bild wählen.');
}
export async function brandingDto(scope: BrandScope, q: Tx | typeof db = db): Promise<BrandingDto> {
  const row = await getAppearance(q, scope.key, scope.workspaceId);
  const legacy = !row && scope.projectId ? await getProject(q, scope.projectId) : null;
  const branding = row?.branding ?? { ...emptyBrand, color: legacy?.color ?? null };
  const parent =
    scope.workspaceId && !scope.key.startsWith('workspace:') ? (await getAppearance(q, `workspace:${scope.workspaceId}`, scope.workspaceId))?.branding : null;
  const global = scope.key === 'instance' ? null : (await getAppearance(q, 'instance', null))?.branding;
  const chosen = scope.projectId && branding.teamId ? await getTeam(q, scope.workspaceId!, branding.teamId) : null;
  const teamBrand =
    chosen && !chosen.archived && chosen.projectIds.includes(scope.projectId!)
      ? (await getAppearance(q, `team:${chosen.id}`, scope.workspaceId))?.branding
      : null;
  // ADR 0247: insight strips inherit like colour and logo; the standard is „dark“
  const defaults: Branding = { color: parent?.color ?? global?.color ?? '#c2410c', logo: parent?.logo ?? global?.logo ?? null, logoDark: parent?.logoDark ?? global?.logoDark ?? null, teamId: null, insights: parent?.insights ?? global?.insights ?? 'dark' };
  const inherited: Branding = { color: teamBrand?.color ?? defaults.color, logo: teamBrand?.logo ?? defaults.logo, logoDark: teamBrand?.logoDark ?? defaults.logoDark ?? null, teamId: branding.teamId, insights: teamBrand?.insights ?? defaults.insights };
  // Briefing AF27: make origin visible per value (same inheritance, no second logic)
  const wsName =
    scope.workspaceId && !scope.key.startsWith('workspace:') && (parent?.color || parent?.logo || parent?.insights || parent?.cover)
      ? ((await q.select({ name: schema.workspace.name }).from(schema.workspace).where(eq(schema.workspace.id, scope.workspaceId)))[0]?.name ?? null)
      : null;
  const fromDefaults = (v: 'color' | 'logo' | 'insights'): BrandOrigin => (parent?.[v] ? { level: 'workspace', name: wsName } : global?.[v] ? { level: 'instance', name: null } : { level: 'standard', name: null });
  const defaultsOrigin = { color: fromDefaults('color'), logo: fromDefaults('logo'), insights: fromDefaults('insights') };
  const fromTeam = (v: 'color' | 'logo' | 'insights'): BrandOrigin => (teamBrand?.[v] ? { level: 'team', name: chosen!.name } : defaultsOrigin[v]);
  // ADR 0248: cover picture – same chain as the logo, delivered by URL (only the project head needs it)
  const coverFrom: BrandOrigin | null = branding.cover ? null : teamBrand?.cover ? { level: 'team', name: chosen!.name } : parent?.cover ? { level: 'workspace', name: wsName } : global?.cover ? { level: 'instance', name: null } : null;
  const hasCover = !!(branding.cover || teamBrand?.cover || parent?.cover || global?.cover);
  const level: BrandLevel = scope.key === 'instance' ? 'instance' : scope.key.startsWith('workspace:') ? 'workspace' : scope.key.startsWith('team:') ? 'team' : 'project';
  return {
    version: row?.version ?? 0,
    branding,
    defaults,
    inherited,
    effective: { color: branding.color ?? inherited.color, logo: branding.logo ?? inherited.logo, logoDark: branding.logoDark ?? inherited.logoDark ?? null, teamId: branding.teamId, insights: branding.insights ?? inherited.insights, ...(branding.favicon ? { favicon: branding.favicon } : {}) },
    level,
    origin: { color: fromTeam('color'), logo: fromTeam('logo'), insights: fromTeam('insights') },
    cover: { url: hasCover && (scope.projectId || level === 'workspace') ? `/api/appearance/${scope.projectId ? 'project' : 'workspace'}/${scope.projectId ?? scope.workspaceId}/cover?v=${coverTag(branding.cover ?? teamBrand?.cover ?? parent?.cover ?? global?.cover ?? '')}` : null, inherited: !branding.cover && hasCover, focus: (branding.cover ? branding.coverFocus : teamBrand?.cover ? teamBrand.coverFocus : parent?.cover ? parent.coverFocus : global?.coverFocus) ?? 50, origin: coverFrom ?? { level: level === 'instance' ? 'instance' : 'standard', name: null } },
    defaultsOrigin,
  };
}
async function changed(tx: Tx, user: SessionUser, opId: string, scope: BrandScope) {
  // Only disability, no SMTP data, team members or project names in the stream.
  const ws = scope.workspaceId ? [{ id: scope.workspaceId }] : await tx.select({ id: schema.workspace.id }).from(schema.workspace);
  const members = ws.length
    ? await tx
        .selectDistinct({ userId: schema.workspaceMember.userId })
        .from(schema.workspaceMember)
        .where(
          inArray(
            schema.workspaceMember.workspaceId,
            ws.map((w) => w.id),
          ),
        )
    : [];
  for (const m of members) await notifyMeChanged(tx, m.userId);
  for (const w of ws) await emitEvent(tx, { scope: { type: 'workspace', id: w.id }, workspaceId: w.id, type: 'settings.changed', actorId: user.id, opId });
  if (scope.projectId)
    await emitEvent(tx, { scope: { type: 'project', id: scope.projectId }, workspaceId: scope.workspaceId!, type: 'settings.changed', actorId: user.id, opId });
}
export async function saveBrand(user: SessionUser, scope: BrandScope, input: z.infer<typeof brandingInput>, authorize: (tx: Tx) => Promise<unknown>) {
  validateImage(input.branding.logo);
  validateImage(input.branding.workspaceIcon ?? null);
  if (input.branding.workspaceIcon && !scope.key.startsWith('workspace:')) throw badRequest('Ein Arbeitsgruppen-Signet gehört zur Gestaltung der Arbeitsgruppe.');
  validateImage(input.branding.logoDark ?? null);
  validateImage(input.branding.favicon ?? null);
  if (!input.branding.cover || !isProjectPhotoUrl(input.branding.cover)) validateImage(input.branding.cover ?? null, 140_000);
  if (input.branding.favicon && scope.key !== 'instance') throw badRequest('Ein eigenes Favicon gibt es nur für die ganze Instanz.');
  return runOperation(
    { scope: scope.workspaceId ?? 'instance', actorId: user.id, opId: input.opId, kind: 'appearance.update', request: { ...input, key: scope.key } },
    200,
    async (tx) => {
      await authorize(tx);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${scope.key}))`);
      const current = await brandingDto(scope, tx);
      if (input.expectedVersion !== current.version) throw versionConflict(current);
      if (input.branding.teamId) {
        const team = scope.projectId ? await getTeam(tx, scope.workspaceId!, input.branding.teamId) : null;
        if (!team || team.archived || !team.projectIds.includes(scope.projectId!)) throw badRequest('Das Gestaltungsteam muss diesem Projekt zugeordnet sein.');
      }
      await tx
        .insert(schema.appearance)
        .values({ key: scope.key, workspaceId: scope.workspaceId, branding: input.branding, version: current.version + 1 })
        .onConflictDoUpdate({ target: schema.appearance.key, set: { branding: input.branding, version: current.version + 1 } });
      await changed(tx, user, input.opId, scope);
      return brandingDto(scope, tx);
    },
  );
}
export async function saveInstance(user: SessionUser, input: z.infer<typeof instanceInput>) {
  requireInstanceAdmin(user);
  const result = await runOperation({ scope: 'instance', actorId: user.id, opId: input.opId, kind: 'instance.update', request: input }, 200, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('werft.instance'))`);
    const row = await getInstance(tx),
      current = instanceDto(row);
    if (input.expectedVersion !== current.version) throw versionConflict(current);
    const incoming = input.patch.smtp;
    const smtp = incoming ? seal({ ...incoming, password: incoming.password === undefined ? smtpOf(row).password : incoming.password }) : (row?.smtp ?? null);
    const inImap = input.patch.imap;
    const imap = inImap ? seal({ ...inImap, address: inImap.address.toLowerCase(), password: inImap.password === undefined ? imapOf(row).password : inImap.password }) : (row?.imap ?? null);
    const values = { name: input.patch.name ?? current.name, smtp, imap, version: current.version + 1 };
    await tx
      .insert(schema.instanceSettings)
      .values({ id: 'instance', ...values })
      .onConflictDoUpdate({ target: schema.instanceSettings.id, set: values });
    await changed(tx, user, input.opId, { key: 'instance', workspaceId: null });
    await tx.execute(sql`select pg_notify('werft_settings', 'changed')`);
    return instanceDto(await getInstance(tx));
  });
  await loadRuntimeSettings();
  return result;
}
export async function saveTeam(user: SessionUser, workspaceId: string, input: z.infer<typeof teamInput>) {
  return runOperation({ scope: workspaceId, actorId: user.id, opId: input.opId, kind: 'team.update', request: input }, 200, (tx) => saveTeamTx(tx, user, workspaceId, input));
}

export async function saveTeamTx(tx: Tx, user: SessionUser, workspaceId: string, input: z.infer<typeof teamInput>) {
  await requireWorkspace(user, workspaceId, 'admin', tx);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${workspaceId}))`);
  const current = await getTeam(tx, workspaceId, input.id);
  if (input.expectedVersion !== (current?.version ?? 0)) throw versionConflict(current);
  const members = [...new Set(input.memberIds)],
    projects = [...new Set(input.projectIds)];
  if (members.length) {
    const valid = await tx
      .select()
      .from(schema.workspaceMember)
      .where(
        and(
          eq(schema.workspaceMember.workspaceId, workspaceId),
          inArray(schema.workspaceMember.userId, members),
          eq(schema.workspaceMember.suspended, false),
        ),
      );
    if (valid.length !== members.length || valid.some((m) => m.role === 'guest'))
      throw badRequest('Teammitglieder müssen aktive Mitglieder der Arbeitsgruppe sein.');
  }
  if (projects.length) {
    const valid = await tx
      .select()
      .from(schema.project)
      .where(and(eq(schema.project.workspaceId, workspaceId), inArray(schema.project.id, projects)));
    if (valid.length !== projects.length) throw badRequest('Alle Projekte müssen zu dieser Arbeitsgruppe gehören.');
  }
  if (input.leadId && !members.includes(input.leadId)) throw badRequest('Teammitglieder müssen aktive Mitglieder der Arbeitsgruppe sein.');
  // Directory sync manages membership only and cannot appoint a lead.
  const candidate = input.leadId === undefined ? current?.leadId : input.leadId;
  const leadId = !input.archived && candidate && members.includes(candidate) ? candidate : null;
  const previous = current?.deputy;
  const keep = previous && leadId && leadId === current?.leadId && members.includes(previous.userId);
  const deputy = input.deputy === undefined ? (keep ? previous : null) : input.deputy;
  if (deputy) {
    if (!leadId || deputy.userId === leadId || !members.includes(deputy.userId))
      throw badRequest('Teammitglieder müssen aktive Mitglieder der Arbeitsgruppe sein.');
    if (!(Date.parse(deputy.from) < Date.parse(deputy.until))) throw badRequest('Zeitraum ungültig.');
  }
  const values = { name: input.name, deputy, leadId, memberIds: members, projectIds: projects, archived: input.archived, version: (current?.version ?? 0) + 1 };
  if (current)
    await tx
      .update(schema.team)
      .set(values)
      .where(and(eq(schema.team.workspaceId, workspaceId), eq(schema.team.id, input.id)));
  else {
    const inserted = await tx
      .insert(schema.team)
      .values({ id: input.id, workspaceId, ...values })
      .onConflictDoNothing()
      .returning({ id: schema.team.id });
    if (!inserted.length) throw notFound();
  }
  await changed(tx, user, input.opId, { key: `team:${input.id}`, workspaceId });
  return (await getTeam(tx, workspaceId, input.id))!;
}
export async function saveProfile(user: SessionUser, input: z.infer<typeof profileInput>, targetId = user.id) {
  if (targetId !== user.id) requireInstanceAdmin(user);
  validateImage(input.image);
  return runOperation({ scope: `user:${targetId}`, actorId: user.id, opId: input.opId, kind: 'profile.update', request: input }, 200, async (tx) => {
    if (targetId !== user.id) { await tx.execute(sql`select pg_advisory_xact_lock(hashtext('werft.admins'))`); const [actor] = await tx.select().from(schema.user).where(eq(schema.user.id, user.id)); if (!actor?.isInstanceAdmin) throw notFound(); }
    const [row] = await tx.select().from(schema.user).where(eq(schema.user.id, targetId)).for('update');
    if (!row) throw notFound();
    if (row.updatedAt.toISOString() !== input.expectedVersion)
      throw versionConflict({ name: row.name, image: row.image, updatedAt: row.updatedAt.toISOString() });
    const updatedAt = new Date(Math.max(Date.now(), row.updatedAt.getTime() + 1));
    await tx.update(schema.user).set({ name: input.name, image: input.image, updatedAt }).where(eq(schema.user.id, targetId));
    await notifyMeChanged(tx, targetId);
    const workspaces = await tx.select({ id: schema.workspaceMember.workspaceId }).from(schema.workspaceMember).where(eq(schema.workspaceMember.userId, targetId));
    for (const w of workspaces) await emitEvent(tx, { scope: { type: 'workspace', id: w.id }, workspaceId: w.id, type: 'profile.changed', actorId: user.id, opId: input.opId });
    const projects = await tx.select({ id: schema.projectMember.projectId, workspaceId: schema.projectMember.workspaceId }).from(schema.projectMember).where(eq(schema.projectMember.userId, targetId));
    for (const p of projects) await emitEvent(tx, { scope: { type: 'project', id: p.id }, workspaceId: p.workspaceId, type: 'profile.changed', actorId: user.id, opId: input.opId });
    return { name: input.name, image: input.image, updatedAt: updatedAt.toISOString() };
  });
}
export async function saveAdminRole(user: SessionUser, id: string, input: z.infer<typeof adminUserInput>) {
  requireInstanceAdmin(user);
  return runOperation({ scope: 'instance', actorId: user.id, opId: input.opId, kind: 'user.admin', request: { id, ...input } }, 200, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('werft.admins'))`);
    const [actor] = await tx.select().from(schema.user).where(eq(schema.user.id, user.id));
    if (!actor?.isInstanceAdmin) throw notFound();
    const [row] = await tx.select().from(schema.user).where(eq(schema.user.id, id)).for('update');
    if (!row) throw notFound();
    const safe = { id: row.id, name: row.name, email: row.email, isInstanceAdmin: row.isInstanceAdmin, adminScopes: row.adminScopes ?? [], updatedAt: row.updatedAt.toISOString() };
    if (safe.updatedAt !== input.expectedVersion) throw versionConflict(safe);
    // ADR 0282: delegated parts only for confirmed regular accounts; full admins need none
    const scopes = input.isInstanceAdmin ? [] : [...new Set(input.adminScopes ?? row.adminScopes ?? [])];
    if (input.isInstanceAdmin && row.loginBlocked) throw notFound();
    if ((input.isInstanceAdmin || scopes.length) && (isLinkGuestEmail(row.email) || !row.emailVerified)) throw badRequest('Nur bestätigte reguläre Konten können die Instanz verwalten.');
    if (!input.isInstanceAdmin && row.isInstanceAdmin) {
      const admins = await tx.select({ id: schema.user.id }).from(schema.user).where(and(eq(schema.user.isInstanceAdmin, true), eq(schema.user.loginBlocked, false)));
      if (admins.length <= 1) throw badRequest('Die letzte Instanz-Administration muss erhalten bleiben.');
      // Preserve an existing password fallback even when mail and the identity provider are offline.
      const local = await tx.select({ id: schema.account.userId }).from(schema.account).where(and(
        inArray(schema.account.userId, admins.map(a => a.id)), eq(schema.account.providerId, 'credential'),
        sql`${schema.account.password} <> ''`,
      ));
      if (local.length && local.every(a => a.id === id)) throw badRequest('Mindestens ein aktives Administrationskonto mit lokalem Passwort muss erhalten bleiben. Richte zuerst einen anderen Notfallzugang mit Passwort ein.');
    }
    const updatedAt = new Date(Math.max(Date.now(), row.updatedAt.getTime() + 1));
    await tx.update(schema.user).set({ isInstanceAdmin: input.isInstanceAdmin, adminScopes: scopes, updatedAt }).where(eq(schema.user.id, id));
    await notifyMeChanged(tx, id);
    await changed(tx, user, input.opId, { key: 'instance', workspaceId: null });
    return { ...safe, isInstanceAdmin: input.isInstanceAdmin, adminScopes: scopes, updatedAt: updatedAt.toISOString() };
  });
}

/** ADR 0248: effective cover picture of a scope as bytes (own → team → workspace → instance) */
export async function resolveCover(scope: BrandScope, q: Tx | typeof db = db): Promise<{ value: string; focus: number } | null> {
  const row = await getAppearance(q, scope.key, scope.workspaceId);
  let data = row?.branding.cover ?? null;
  let focus = row?.branding.coverFocus ?? 50;
  if (!data && scope.projectId && row?.branding.teamId) {
    const team = await getTeam(q, scope.workspaceId!, row.branding.teamId);
    if (team && !team.archived && team.projectIds.includes(scope.projectId)) {
      const brand = (await getAppearance(q, `team:${team.id}`, scope.workspaceId))?.branding;
      data = brand?.cover ?? null;
      if (data) focus = brand?.coverFocus ?? 50;
    }
  }
  if (!data && scope.workspaceId) {
    const brand = (await getAppearance(q, `workspace:${scope.workspaceId}`, scope.workspaceId))?.branding;
    data = brand?.cover ?? null;
    if (data) focus = brand?.coverFocus ?? 50;
  }
  if (!data) {
    const brand = (await getAppearance(q, 'instance', null))?.branding;
    data = brand?.cover ?? null;
    if (data) focus = brand?.coverFocus ?? 50;
  }
  return data ? { value: data, focus } : null;
}

export async function effectiveCover(scope: BrandScope): Promise<{ type: string; bytes: Buffer } | { url: string } | null> {
  const source = await resolveCover(scope);
  const data = source?.value;
  if (!data) return null;
  if (isProjectPhotoUrl(data)) return { url: data };
  const [head, b64] = data.split(',');
  return { type: head!.slice(5, head!.indexOf(';')), bytes: Buffer.from(b64 ?? '', 'base64') };
}

/** short cache tag of a picture (changes when the picture changes) */
function coverTag(data: string): string {
  return createHash('md5').update(data).digest('hex').slice(0, 10);
}
export { coverTag };
