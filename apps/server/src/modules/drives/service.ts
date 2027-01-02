import { config } from '../../app/config.js';
import { projectShortcut, protectedLabel } from './projectShortcut.js';
import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import type { z } from 'zod';
import {
  LINK_FILE_MIME,
  type DriveAccountDto,
  type DriveListDto,
  type DriveRootDto,
  type DriveServiceDto,
  type MyDrivesDto,
  type ProjectDrivesDto,
  type RemoteStatusDto,
  type driveLinkInput,
  type drivePasswordInput,
  type driveServiceAccountInput,
  type driveServiceInput,
  type driveServiceOAuthInput,
} from '@werft/contracts';
import type { SessionUser } from '../../app/context.js';
import { AppError, badRequest, forbidden, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { audit } from '../../platform/audit.js';
import { db, schema } from '../../platform/db/index.js';
import * as storage from '../../platform/files.js';
import { oauthApp } from '../../platform/oauthApps.js';
import { runOperation } from '../../platform/ops.js';
import { policyAllows, requirePolicy } from '../policies/rules.js';
import type { ProjectCtx } from '../tasks/service.js';
import { requireInstanceAdmin } from '../workspaces/policy.js';
import { stageShortcut } from '../files/link.js';
import * as filesRepo from '../files/repository.js';
import type { RemoteRef } from '../files/schema.js';
import { upload } from '../files/service.js';
import { adapterOf, endpoints, splitGraphRef, type Conn } from './adapters.js';
import { authHeader, clientOf, endpointsOf, identityOf, redirectUri, scopesOf, sealServiceSecret, tokenRequest, tokensFrom, trustedOf, type AccountRow, type AccountSecret, type ServiceRow } from './auth.js';
import { challengeOf, hashState, openFor, randomToken, sealFor } from './crypto.js';
import { drain, webStream } from './http.js';
import { driveAccount, driveOAuthFlow, driveService } from './schema.js';

/**
 * ADR 0363: external storage. Admin: services and service accounts. People: their own connections. Projects: browse,
 * link (default) or copy. A linked file is an ordinary Werft file whose version carries `remote` and whose blob is a
 * shortcut to the web address – folders, rights, trash, share links and ZIP work unchanged. Content is fetched at the
 * moment someone opens it: in personal mode with that person's own account, in service mode with the service account
 * (then Werft's project rights decide). Werft never opens a file with someone else's personal account.
 */

/* ---------- helpers ---------- */

const MS_COMMON = new Set(['common', 'organizations', 'consumers']);

async function serviceRow(id: string): Promise<ServiceRow> {
  const [s] = await db.select().from(driveService).where(eq(driveService.id, id));
  if (!s) throw notFound();
  return s;
}
const allowedIn = (list: string[] | null | undefined, workspaceId: string) => !list || list.includes(workspaceId);

function connOf(s: ServiceRow, a: AccountRow): Conn {
  const secret = openFor<AccountSecret>(a.secret, a.id);
  return {
    kind: s.kind,
    baseUrl: s.config.baseUrl,
    auth: (force) => authHeader(s, a, force),
    trusted: trustedOf(s),
    roots: a.userId ? null : a.roots.length ? a.roots : null,
    username: secret.kind === 'password' ? secret.username : null,
    appOnly: a.method === 'app',
  };
}

function accountDto(a: AccountRow): DriveAccountDto {
  return {
    id: a.id,
    serviceId: a.serviceId,
    personal: !!a.userId,
    label: a.label,
    account: a.account,
    state: a.state,
    error: a.error,
    createdAt: a.createdAt.toISOString(),
    lastUsedAt: a.lastUsedAt?.toISOString() ?? null,
    ...(a.userId ? {} : { roots: a.roots, workspaceIds: a.workspaceIds ?? null }),
  };
}

async function myWorkspaces(userId: string): Promise<string[]> {
  const rows = await db.select({ id: schema.workspaceMember.workspaceId }).from(schema.workspaceMember).where(and(eq(schema.workspaceMember.userId, userId), eq(schema.workspaceMember.suspended, false)));
  return rows.map((r) => r.id);
}

/** Roots of service accounts are checked on every use – cached briefly (admins may narrow them) */
const rootCache = new Map<string, { at: number; roots: DriveRootDto[] }>();
async function rootsOf(s: ServiceRow, a: AccountRow): Promise<DriveRootDto[]> {
  const key = `${a.id}:${a.version}`;
  const hit = rootCache.get(key);
  if (hit && Date.now() - hit.at < 300_000) return hit.roots;
  const roots = await adapterOf(s.kind).roots(connOf(s, a));
  rootCache.set(key, { at: Date.now(), roots });
  if (rootCache.size > 500) rootCache.delete(rootCache.keys().next().value!);
  return roots;
}

/** a service account may only reach its own roots (Graph: the drive of the item must be one of them) */
async function assertWithin(s: ServiceRow, a: AccountRow, root: string, item: string | null) {
  if (a.userId) return;
  const roots = await rootsOf(s, a);
  if (!roots.some((r) => r.id === root)) throw new AppError(404, 'drive_missing', 'Dieser Bereich ist für das Dienstkonto nicht freigegeben.');
  if (s.kind === 'onedrive' && item && splitGraphRef(item).drive !== root) throw new AppError(404, 'drive_missing', 'Diese Datei liegt außerhalb des freigegebenen Bereichs.');
}

async function touch(id: string) {
  await db.update(driveAccount).set({ lastUsedAt: new Date() }).where(eq(driveAccount.id, id));
}

/* ---------- administration ---------- */

async function serviceDto(s: ServiceRow): Promise<DriveServiceDto> {
  const counts = await db
    .select({ personal: sql<number>`count(*) filter (where ${driveAccount.userId} is not null)::int`, service: sql<number>`count(*) filter (where ${driveAccount.userId} is null)::int` })
    .from(driveAccount)
    .where(eq(driveAccount.serviceId, s.id));
  return {
    id: s.id,
    kind: s.kind,
    name: s.name,
    enabled: s.enabled,
    config: s.config,
    hasSecret: !!s.secret,
    workspaceIds: s.workspaceIds ?? null,
    version: s.version,
    redirectUri: redirectUri(),
    microsoftAppReady: !!oauthApp('microsoft'),
    accounts: counts[0]?.personal ?? 0,
    serviceAccounts: counts[0]?.service ?? 0,
  };
}

export async function listServices(actor: SessionUser): Promise<{ items: DriveServiceDto[] }> {
  requireInstanceAdmin(actor);
  const rows = await db.select().from(driveService).orderBy(driveService.name);
  return { items: await Promise.all(rows.map(serviceDto)) };
}

export async function saveService(actor: SessionUser, id: string | null, input: z.infer<typeof driveServiceInput>) {
  requireInstanceAdmin(actor);
  const serviceId = id ?? randomUUID();
  const { clientSecret, opId, expectedVersion, ...rest } = input;
  const r = await runOperation(
    { scope: 'instance', actorId: actor.id, opId, kind: id ? 'instance.drives.service' : 'instance.drives.service.create', request: { id: serviceId, ...rest, clientSecret: clientSecret ? 'set' : clientSecret === '' ? 'removed' : 'kept', expectedVersion } },
    id ? 200 : 201,
    async (tx) => {
      const [cur] = id ? await tx.select().from(driveService).where(eq(driveService.id, id)).for('update') : [];
      if (id && !cur) throw notFound();
      if (cur && expectedVersion !== undefined && cur.version !== expectedVersion) throw versionConflict(await serviceDto(cur));
      if (cur && cur.kind !== input.kind) throw unprocessable('Die Art eines Speicherdienstes lässt sich nicht ändern – bitte einen neuen anlegen.');
      const secret = clientSecret ? sealServiceSecret(serviceId, clientSecret) : clientSecret === '' ? null : (cur?.secret ?? null);
      const values = { kind: input.kind, name: input.name, enabled: input.enabled, config: input.config, secret, workspaceIds: input.workspaceIds };
      if (cur) await tx.update(driveService).set({ ...values, version: cur.version + 1 }).where(eq(driveService.id, serviceId));
      else await tx.insert(driveService).values({ id: serviceId, ...values, createdBy: actor.id });
      return { id: serviceId };
    },
  );
  return { status: r.status, body: await serviceDto(await serviceRow(r.body.id)) };
}

export async function removeService(actor: SessionUser, id: string, opId: string) {
  requireInstanceAdmin(actor);
  await runOperation({ scope: 'instance', actorId: actor.id, opId, kind: 'instance.drives.service.remove', request: { id } }, 200, async (tx) => {
    await tx.delete(driveService).where(eq(driveService.id, id));
    return {};
  });
  return { ok: true };
}

export async function listServiceAccounts(actor: SessionUser, serviceId: string): Promise<{ items: DriveAccountDto[] }> {
  requireInstanceAdmin(actor);
  await serviceRow(serviceId);
  const rows = await db.select().from(driveAccount).where(and(eq(driveAccount.serviceId, serviceId), isNull(driveAccount.userId))).orderBy(driveAccount.label);
  return { items: rows.map(accountDto) };
}

/** A row that exists only in memory (for the probe), sealed with its future id */
function draft(s: ServiceRow, values: { id: string; userId: string | null; method: AccountRow['method']; secret: AccountSecret; roots?: AccountRow['roots']; label: string; identity: string; account: string }): AccountRow {
  return {
    id: values.id,
    serviceId: s.id,
    userId: values.userId,
    label: values.label,
    identity: values.identity,
    account: values.account,
    method: values.method,
    secret: sealFor(values.secret, values.id),
    state: 'ok',
    error: null,
    roots: values.roots ?? [],
    workspaceIds: null,
    version: 1,
    createdBy: null,
    createdAt: new Date(),
    lastUsedAt: null,
  };
}

export async function createServiceAccount(actor: SessionUser, serviceId: string, input: z.infer<typeof driveServiceAccountInput>) {
  requireInstanceAdmin(actor);
  const s = await serviceRow(serviceId);
  if (input.method === 'app') {
    if (s.kind !== 'onedrive') throw unprocessable('App-Zugriff gibt es nur für OneDrive/SharePoint.');
    if (MS_COMMON.has(clientOf(s).tenant)) throw unprocessable('Für App-Zugriff braucht der Dienst einen festen Microsoft-Mandanten (Mandanten-ID oder Domäne statt „common“).');
  }
  if (input.method === 'password' && s.kind === 'onedrive') throw unprocessable('OneDrive kennt keine Anmeldung mit Passwort – App-Zugriff oder Anmeldung eines technischen Kontos verwenden.');
  const id = randomUUID();
  const secret: AccountSecret = input.method === 'app' ? { kind: 'app' } : { kind: 'password', username: input.username!, password: input.password! };
  const identity = input.method === 'app' ? `app:${id}` : `pw:${input.username!.toLowerCase()}`;
  const row = draft(s, { id, userId: null, method: input.method, secret, roots: input.roots, label: input.label, identity, account: input.method === 'app' ? clientOf(s).tenant : input.username! });
  await probeMemory(s, row);
  const r = await runOperation({ scope: 'instance', actorId: actor.id, opId: input.opId, kind: 'instance.drives.account.create', request: { serviceId, id, label: input.label, method: input.method, username: input.username ?? null, roots: input.roots, workspaceIds: input.workspaceIds } }, 201, async (tx) => {
    await tx.insert(driveAccount).values({ ...row, workspaceIds: input.workspaceIds, createdBy: actor.id, createdAt: new Date() });
    return { id };
  });
  const [saved] = await db.select().from(driveAccount).where(eq(driveAccount.id, r.body.id));
  return { status: r.status, body: accountDto(saved!) };
}

/** probe with an unsaved account: app tokens are fetched without touching the database */
async function probeMemory(s: ServiceRow, row: AccountRow) {
  const secret = openFor<AccountSecret>(row.secret, row.id);
  let memo: string | null = null;
  const conn: Conn = {
    ...connOf(s, row),
    auth: async (force) => {
      if (secret.kind === 'password') return 'Basic ' + Buffer.from(`${secret.username}:${secret.password}`).toString('base64');
      if (memo && !force) return memo;
      const t = await tokenRequest(s, { grant_type: 'client_credentials', scope: `${new URL(endpoints.graph).origin}/.default` });
      memo = `Bearer ${t.access_token}`;
      return memo;
    },
  };
  const adapter = adapterOf(s.kind);
  const roots = await adapter.roots(conn);
  if (!roots.length) throw unprocessable('Das Konto sieht beim Speicherdienst keinen Bereich.');
  await adapter.list(conn, roots[0]!.id, null);
}

export async function updateServiceAccount(actor: SessionUser, accountId: string, input: { opId: string; label: string; roots: AccountRow['roots']; workspaceIds: string[] | null }) {
  requireInstanceAdmin(actor);
  const [a] = await db.select().from(driveAccount).where(and(eq(driveAccount.id, accountId), isNull(driveAccount.userId)));
  if (!a) throw notFound();
  await runOperation({ scope: 'instance', actorId: actor.id, opId: input.opId, kind: 'instance.drives.account', request: { id: accountId, label: input.label, roots: input.roots, workspaceIds: input.workspaceIds } }, 200, async (tx) => {
    await tx.update(driveAccount).set({ label: input.label, roots: input.roots, workspaceIds: input.workspaceIds, version: sql`${driveAccount.version} + 1` }).where(eq(driveAccount.id, accountId));
    return {};
  });
  const [saved] = await db.select().from(driveAccount).where(eq(driveAccount.id, accountId));
  return accountDto(saved!);
}

export async function removeServiceAccount(actor: SessionUser, accountId: string, opId: string) {
  requireInstanceAdmin(actor);
  await runOperation({ scope: 'instance', actorId: actor.id, opId, kind: 'instance.drives.account.remove', request: { id: accountId } }, 200, async (tx) => {
    await tx.delete(driveAccount).where(and(eq(driveAccount.id, accountId), isNull(driveAccount.userId)));
    return {};
  });
  return { ok: true };
}

/* ---------- personal connections ---------- */

async function usableServices(userId: string): Promise<ServiceRow[]> {
  const ws = await myWorkspaces(userId);
  const rows = await db.select().from(driveService).where(eq(driveService.enabled, true)).orderBy(driveService.name);
  return rows.filter((s) => !s.workspaceIds || s.workspaceIds.some((w) => ws.includes(w)));
}

export async function myDrives(actor: SessionUser): Promise<MyDrivesDto> {
  const services = await usableServices(actor.id);
  const accounts = await db.select().from(driveAccount).where(eq(driveAccount.userId, actor.id)).orderBy(driveAccount.createdAt);
  return {
    services: services.map((s) => ({ id: s.id, kind: s.kind, name: s.name, signIn: s.config.signIn, allowCopy: !!s.config.allowCopy })),
    accounts: accounts.map(accountDto),
  };
}

async function myService(actor: SessionUser, serviceId: string): Promise<ServiceRow> {
  const s = (await usableServices(actor.id)).find((x) => x.id === serviceId);
  if (!s) throw notFound();
  return s;
}

async function storePersonal(actor: SessionUser, s: ServiceRow, values: { method: AccountRow['method']; identity: string; account: string; secret: AccountSecret }) {
  const [existing] = await db.select().from(driveAccount).where(and(eq(driveAccount.serviceId, s.id), eq(driveAccount.userId, actor.id), eq(driveAccount.identity, values.identity)));
  const id = existing?.id ?? randomUUID();
  if (existing) await db.update(driveAccount).set({ secret: sealFor(values.secret, id), account: values.account, method: values.method, state: 'ok', error: null, version: existing.version + 1 }).where(eq(driveAccount.id, id));
  else await db.insert(driveAccount).values({ id, serviceId: s.id, userId: actor.id, label: s.name, identity: values.identity, account: values.account, method: values.method, secret: sealFor(values.secret, id), createdBy: actor.id });
  await audit(db, { action: existing ? 'drive.reconnect' : 'drive.connect', actorId: actor.id, target: s.id, detail: { service: s.name, kind: s.kind, account: values.account } });
  const [row] = await db.select().from(driveAccount).where(eq(driveAccount.id, id));
  return accountDto(row!);
}

export async function connectPassword(actor: SessionUser, serviceId: string, input: z.infer<typeof drivePasswordInput>) {
  const s = await myService(actor, serviceId);
  if (s.config.signIn !== 'password' || s.kind === 'onedrive') throw unprocessable('Dieser Dienst verbindet sich über die Anmeldeseite des Anbieters.');
  const secret: AccountSecret = { kind: 'password', username: input.username, password: input.password };
  const identity = `pw:${input.username.toLowerCase()}`;
  await probeMemory(s, draft(s, { id: randomUUID(), userId: actor.id, method: 'password', secret, label: s.name, identity, account: input.username }));
  return storePersonal(actor, s, { method: 'password', identity, account: input.username, secret });
}

interface FlowSecret {
  verifier: string;
  purpose: 'personal' | 'service';
  label?: string;
  roots?: AccountRow['roots'];
  workspaceIds?: string[] | null;
}

async function startFlow(actor: SessionUser, s: ServiceRow, flow: FlowSecret) {
  if (s.config.signIn !== 'oauth') throw unprocessable('Dieser Dienst verbindet sich mit Benutzername und App-Passwort.');
  const { clientId } = clientOf(s);
  const { authorize } = await endpointsOf(s);
  const state = randomToken();
  const id = hashState(state);
  await db.delete(driveOAuthFlow).where(lt(driveOAuthFlow.expiresAt, new Date()));
  await db.insert(driveOAuthFlow).values({ id, userId: actor.id, serviceId: s.id, secret: sealFor(flow, `flow:${id}`), expiresAt: new Date(Date.now() + 600_000) });
  const url = new URL(authorize);
  for (const [k, v] of Object.entries({ client_id: clientId, redirect_uri: redirectUri(), response_type: 'code', scope: scopesOf(s), state, code_challenge: challengeOf(flow.verifier), code_challenge_method: 'S256', prompt: 'select_account' })) url.searchParams.set(k, v);
  return { url: url.toString() };
}

export async function startOAuth(actor: SessionUser, serviceId: string) {
  const s = await myService(actor, serviceId);
  return startFlow(actor, s, { verifier: randomToken(), purpose: 'personal' });
}

export async function startServiceOAuth(actor: SessionUser, serviceId: string, input: z.infer<typeof driveServiceOAuthInput>) {
  requireInstanceAdmin(actor);
  const s = await serviceRow(serviceId);
  return startFlow(actor, s, { verifier: randomToken(), purpose: 'service', label: input.label, roots: input.roots, workspaceIds: input.workspaceIds });
}

/** Callback: same signed-in person, state once, PKCE */
export async function finishOAuth(actor: SessionUser, state: string, code: string) {
  if (!state || state.length > 200 || !code || code.length > 8000) throw badRequest('Anmeldung abgebrochen oder abgelaufen.');
  const id = hashState(state);
  const [flow] = await db.delete(driveOAuthFlow).where(and(eq(driveOAuthFlow.id, id), eq(driveOAuthFlow.userId, actor.id), sql`${driveOAuthFlow.expiresAt} > now()`)).returning();
  if (!flow) throw badRequest('Diese Anmeldung ist abgelaufen oder wurde schon verwendet.');
  const secretFlow = openFor<FlowSecret>(flow.secret, `flow:${id}`);
  const s = secretFlow.purpose === 'personal' ? await myService(actor, flow.serviceId) : await serviceRow(flow.serviceId);
  if (secretFlow.purpose === 'service') requireInstanceAdmin(actor);
  const t = await tokenRequest(s, { grant_type: 'authorization_code', code, redirect_uri: redirectUri(), code_verifier: secretFlow.verifier, scope: scopesOf(s) });
  const who = identityOf(s, t.id_token, t.access_token);
  const secret = tokensFrom(t);
  if (secretFlow.purpose === 'service') {
    const accountId = randomUUID();
    await runOperation({ scope: 'instance', actorId: actor.id, opId: `drive-oauth-${id.slice(0, 40)}`, kind: 'instance.drives.account.create', request: { serviceId: s.id, id: accountId, label: secretFlow.label, method: 'oauth', account: who.account, roots: secretFlow.roots, workspaceIds: secretFlow.workspaceIds } }, 201, async (tx) => {
      await tx.insert(driveAccount).values({ id: accountId, serviceId: s.id, userId: null, label: secretFlow.label ?? s.name, identity: who.identity, account: who.account, method: 'oauth', secret: sealFor(secret, accountId), roots: secretFlow.roots ?? [], workspaceIds: secretFlow.workspaceIds ?? null, createdBy: actor.id });
      return { id: accountId };
    });
    return { purpose: 'service' as const };
  }
  await storePersonal(actor, s, { method: 'oauth', identity: who.identity, account: who.account, secret });
  return { purpose: 'personal' as const };
}

export async function disconnect(actor: SessionUser, accountId: string) {
  const [a] = await db.select().from(driveAccount).where(and(eq(driveAccount.id, accountId), eq(driveAccount.userId, actor.id)));
  if (!a) throw notFound();
  await db.delete(driveAccount).where(eq(driveAccount.id, accountId));
  await audit(db, { action: 'drive.disconnect', actorId: actor.id, target: a.serviceId, detail: { account: a.account } });
  return { ok: true };
}

/* ---------- in a project ---------- */

async function requireDrives(ctx: ProjectCtx) {
  await requirePolicy(ctx.workspaceId, 'externalStorage');
}

/** Accounts a person may browse in this project: own ones and – for members, not guests – service accounts */
async function projectAccounts(ctx: ProjectCtx) {
  const services = await db.select().from(driveService).where(eq(driveService.enabled, true));
  const usable = services.filter((s) => allowedIn(s.workspaceIds, ctx.workspaceId));
  if (!usable.length) return { usable, rows: [] as { s: ServiceRow; a: AccountRow }[] };
  const accounts = await db
    .select()
    .from(driveAccount)
    .where(inArray(driveAccount.serviceId, usable.map((s) => s.id)))
    .orderBy(desc(driveAccount.lastUsedAt));
  const guest = !!ctx.access?.guest;
  const rows = accounts
    .filter((a) => (a.userId ? a.userId === ctx.actor.id : !guest && allowedIn(a.workspaceIds, ctx.workspaceId)))
    .map((a) => ({ s: usable.find((s) => s.id === a.serviceId)!, a }));
  return { usable, rows };
}

export async function projectDrives(ctx: ProjectCtx): Promise<ProjectDrivesDto> {
  if (!(await policyAllows(ctx.workspaceId, 'externalStorage'))) return { allowed: false, accounts: [], connectable: [] };
  const { usable, rows } = await projectAccounts(ctx);
  const mine = new Set(rows.filter((r) => r.a.userId).map((r) => r.s.id));
  return {
    allowed: true,
    accounts: rows.map(({ s, a }) => ({ ...accountDto(a), serviceName: s.name, kind: s.kind, signIn: s.config.signIn, allowCopy: !!s.config.allowCopy })),
    connectable: ctx.access?.guest ? [] : usable.filter((s) => !mine.has(s.id)).map((s) => ({ id: s.id, kind: s.kind, name: s.name, signIn: s.config.signIn })),
  };
}

async function projectAccount(ctx: ProjectCtx, accountId: string) {
  await requireDrives(ctx);
  const { rows } = await projectAccounts(ctx);
  const hit = rows.find((r) => r.a.id === accountId);
  if (!hit) throw notFound();
  return hit;
}

export async function roots(ctx: ProjectCtx, accountId: string): Promise<{ items: DriveRootDto[] }> {
  const { s, a } = await projectAccount(ctx, accountId);
  const items = a.userId ? await adapterOf(s.kind).roots(connOf(s, a)) : await rootsOf(s, a);
  await touch(a.id);
  return { items };
}

export async function list(ctx: ProjectCtx, accountId: string, root: string, folder: string | null): Promise<DriveListDto> {
  const { s, a } = await projectAccount(ctx, accountId);
  await assertWithin(s, a, root, folder);
  return adapterOf(s.kind).list(connOf(s, a), root, folder);
}

/** Link (default) or copy one file into the project */
export async function linkItem(ctx: ProjectCtx, input: z.infer<typeof driveLinkInput>) {
  const { s, a } = await projectAccount(ctx, input.accountId);
  await assertWithin(s, a, input.root, input.item);
  if (input.mode === 'copy' && !s.config.allowCopy) throw forbidden('Kopieren in Werft ist für diesen Speicherdienst ausgeschaltet.');
  const adapter = adapterOf(s.kind);
  const conn = connOf(s, a);
  const meta = await adapter.meta(conn, input.root, input.item);
  if (meta.folder) throw unprocessable('Ordner lassen sich nicht verknüpfen – bitte Dateien wählen.');
  await touch(a.id);
  if (input.mode === 'copy') {
    const res = await adapter.content(conn, input.root, input.item, meta.fileId, undefined);
    const received = await storage.receive(webStream(res));
    return upload(ctx, { opId: input.opId, folderId: input.folderId, same: 'new', name: meta.name, mime: meta.mime ?? 'application/octet-stream', upload: received });
  }
  const label = protectedLabel(s.kind);
  const shortcut = label ? projectShortcut(config.publicUrl, ctx.projectId, ctx.actor.id, input.opId, label) : undefined;
  const webUrl = shortcut?.url ?? meta.webUrl ?? '';
  const remote: RemoteRef = { serviceId: s.id, accountId: a.userId ? null : a.id, root: input.root, item: input.item, fileId: meta.fileId, etag: meta.etag, mime: meta.mime ?? 'application/octet-stream', size: meta.size, modifiedAt: meta.modifiedAt, name: meta.name };
  return upload(ctx, { opId: input.opId, folderId: input.folderId, same: 'new', shortcutId: shortcut?.id, name: shortcut?.name ?? meta.name, mime: LINK_FILE_MIME, upload: await stageShortcut(webUrl), linkUrl: webUrl, remote });
}

/* ---------- opening linked files ---------- */

async function remoteOf(ctx: ProjectCtx, fileId: string): Promise<RemoteRef> {
  const f = await filesRepo.fileDto(db, ctx.projectId, fileId, ctx.access, ctx.actor.id);
  if (!f || f.deletedAt) throw notFound();
  const [row] = await db
    .select({ remote: schema.fileVersion.remote })
    .from(schema.file)
    .innerJoin(schema.fileVersion, eq(schema.fileVersion.id, schema.file.currentVersionId))
    .where(eq(schema.file.id, fileId));
  if (!row?.remote) throw notFound('Diese Datei ist nicht mit einem Speicherdienst verknüpft.');
  return row.remote;
}

/** Candidates to open a linked file with – in personal mode only the viewer's own accounts */
async function openers(ctx: ProjectCtx, ref: RemoteRef): Promise<{ s: ServiceRow; a: AccountRow }[]> {
  await requireDrives(ctx);
  const [s] = await db.select().from(driveService).where(eq(driveService.id, ref.serviceId));
  if (!s || !s.enabled || !allowedIn(s.workspaceIds, ctx.workspaceId)) throw new AppError(502, 'drive_unavailable', 'Dieser Speicherdienst ist nicht (mehr) eingerichtet.');
  if (ref.accountId) {
    if (ctx.access?.guest && !s.config.allowGuests) throw new AppError(403, 'drive_no_access', 'Gäste können diese Datei nicht über Werft öffnen.');
    const [a] = await db.select().from(driveAccount).where(and(eq(driveAccount.id, ref.accountId), isNull(driveAccount.userId)));
    if (!a || !allowedIn(a.workspaceIds, ctx.workspaceId)) throw new AppError(502, 'drive_unavailable', 'Das Dienstkonto dieser Verknüpfung gibt es nicht mehr.');
    await assertWithin(s, a, ref.root, ref.item);
    return [{ s, a }];
  }
  const mine = await db.select().from(driveAccount).where(and(eq(driveAccount.serviceId, s.id), eq(driveAccount.userId, ctx.actor.id))).orderBy(desc(driveAccount.lastUsedAt));
  if (!mine.length) throw new AppError(409, 'drive_no_account', `Verbinde zuerst dein Konto bei ${s.name}.`);
  return mine.slice(0, 3).map((a) => ({ s, a }));
}

/** Try the candidates in turn: a refusal or a missing file with one account may work with the next */
async function withOpener<T>(ctx: ProjectCtx, ref: RemoteRef, fn: (conn: Conn, s: ServiceRow) => Promise<T>): Promise<T> {
  const list = await openers(ctx, ref);
  let last: unknown;
  for (const { s, a } of list) {
    try {
      const out = await fn(connOf(s, a), s);
      await touch(a.id);
      return out;
    } catch (e) {
      last = e;
      if (!(e instanceof AppError) || !['drive_no_access', 'drive_missing', 'drive_reauth'].includes(e.code)) throw e;
    }
  }
  throw last;
}

export async function remoteStatus(ctx: ProjectCtx, fileId: string): Promise<RemoteStatusDto> {
  const ref = await remoteOf(ctx, fileId);
  const [s] = await db.select().from(driveService).where(eq(driveService.id, ref.serviceId));
  const canCopy = !!s?.config.allowCopy;
  try {
    const meta = await withOpener(ctx, ref, (conn, svc) => adapterOf(svc.kind).meta(conn, ref.root, ref.item, ref.fileId));
    return { state: 'ok', serviceId: ref.serviceId, canCopy, webUrl: meta.webUrl, mime: meta.mime, name: meta.name, size: meta.size, modifiedAt: meta.modifiedAt, changed: !!ref.etag && !!meta.etag && meta.etag !== ref.etag };
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    const map: Record<string, RemoteStatusDto['state']> = { drive_no_account: 'no_account', drive_no_access: 'no_access', drive_missing: 'missing', drive_reauth: 'reauth', drive_unavailable: 'unavailable', forbidden: 'unavailable' };
    const state = map[e.code];
    if (!state) throw e;
    return { state, serviceId: ref.serviceId, canCopy };
  }
}

const SAFE_INLINE = /^(image\/(png|jpeg|gif|webp|avif)|application\/pdf|video\/(mp4|webm|ogg|quicktime)|audio\/(mpeg|mp4|ogg|wav|webm|x-wav|aac|flac)|text\/plain)$/;

/** Pass the content through (byte ranges for players); inline only for harmless types */
export async function remoteContent(ctx: ProjectCtx, fileId: string, range: string | undefined, inline: boolean): Promise<Response> {
  const ref = await remoteOf(ctx, fileId);
  const res = await withOpener(ctx, ref, (conn, svc) => adapterOf(svc.kind).content(conn, ref.root, ref.item, ref.fileId, range));
  const mime = (res.headers['content-type'] || ref.mime || 'application/octet-stream').split(';')[0]!.trim().toLowerCase();
  const show = inline && SAFE_INLINE.test(mime);
  const headers: Record<string, string> = {
    'content-type': show ? mime : 'application/octet-stream',
    'content-disposition': `${show ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(ref.name)}`,
    'x-content-type-options': 'nosniff',
    'content-security-policy': "sandbox; default-src 'none'",
    'cache-control': 'private, no-store',
    'accept-ranges': res.headers['accept-ranges'] || 'bytes',
  };
  if (res.headers['content-length']) headers['content-length'] = res.headers['content-length'];
  if (res.headers['content-range']) headers['content-range'] = res.headers['content-range'];
  return new Response(webStream(res), { status: res.status === 206 ? 206 : 200, headers });
}

/** Put a copy of the linked file next to it as an ordinary Werft file */
export async function remoteCopy(ctx: ProjectCtx, fileId: string, opId: string) {
  const ref = await remoteOf(ctx, fileId);
  const [s] = await db.select().from(driveService).where(eq(driveService.id, ref.serviceId));
  if (!s?.config.allowCopy) throw forbidden('Kopieren in Werft ist für diesen Speicherdienst ausgeschaltet.');
  const [f] = await db.select({ folderId: schema.file.folderId }).from(schema.file).where(eq(schema.file.id, fileId));
  const res = await withOpener(ctx, ref, (conn, svc) => adapterOf(svc.kind).content(conn, ref.root, ref.item, ref.fileId, undefined));
  let received: storage.Upload;
  try {
    received = await storage.receive(webStream(res));
  } catch (e) {
    drain(res);
    throw e;
  }
  return upload(ctx, { opId, folderId: f?.folderId ?? null, same: 'new', name: ref.name, mime: ref.mime, upload: received });
}
