import { hostOf, recordDelivery } from '../../platform/deliveries.js';
import { policyAllows, requirePolicy } from '../policies/rules.js';
import { and, asc, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { TEAMS_GROUPS, type ActivityMeta, type WebhookCreatedDto, type WebhookDto, type WebhookFormat, type WebhookGroup, type WebhookPayload } from '@werft/contracts';
import { isGoogleChatUrl, isSlackUrl, isTeamsUrl, teamsMessage, teamsPing, teamsPosts } from './teams.js';
import { config } from '../../app/config.js';
import { publicAddress } from '../../platform/egress.js';
import type { SessionUser } from '../../app/context.js';
import { forbidden, idTaken, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';

/**
 * Webhooks je Projekt (G12, ADR 0095). Zustellung liest den Ereignisstrom des Projekts (seq) mit eigenem Zeiger –
 * nach dem Commit, in Reihenfolge, wiederholbar; die fachlichen Wege bleiben unberührt. Nutzlast nur Art, Kennung und
 * Zeitpunkt (nie Inhalte, Titel oder Personen). Keine Adressen im internen Netz (Prüfung beim Verbinden, auch nach
 * DNS-Auflösung), keine Weiterleitungen. Notfallsperre pausiert, 24 h Fehler stoppen.
 */
const { projectWebhook, event, project } = schema;

/** Welche Ereignisarten zu welcher Gruppe gehören – Gespräche, Personen, Zeiten, Budget und Einsätze nie */
export const GROUP_TYPES: Record<WebhookGroup, RegExp> = {
  tasks: /^(task|list|section|status|comment|checklist|attachment)\./,
  files: /^(file|folder)\./,
  pages: /^page\./,
  events: /^event\./,
  intake: /^intake\./,
  approvals: /^(approval|decision)\./,
};
export const matches = (groups: readonly string[], type: string) => groups.some((g) => GROUP_TYPES[g as WebhookGroup]?.test(type));

const key = () => createHash('sha256').update('werft.webhook.v1\0' + config.secret).digest();
function seal(secret: string) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([c.update(secret, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), data].map((b) => b.toString('base64')).join('.');
}
function unseal(v: string) {
  const [iv, tag, data] = v.split('.').map((x) => Buffer.from(x, 'base64'));
  const d = createDecipheriv('aes-256-gcm', key(), iv!);
  d.setAuthTag(tag!);
  return Buffer.concat([d.update(data!), d.final()]).toString('utf8');
}
/** F10: format of a workspace channel follows its address */
export const chatFormatOf = (url: string): 'teams' | 'gchat' | 'slack' => (isGoogleChatUrl(url) ? 'gchat' : isSlackUrl(url) ? 'slack' : 'teams');
export { seal, headSeq, checkUrl, isGoogleChatUrl };
export const sign = (secret: string, timestamp: string, body: string) => `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;

type Row = typeof projectWebhook.$inferSelect;
const STOP_AFTER_MS = 24 * 3_600_000;

function state(r: Row, locked: boolean): WebhookDto['state'] {
  if (!r.active) return 'off';
  if (r.stoppedAt) return 'stopped';
  if (locked) return 'paused';
  return r.failingSince ? 'failing' : 'ok';
}
export function toDto(r: Row, locked: boolean): WebhookDto {
  return {
    id: r.id,
    // F10 (ADR 0291): the workspace channel's address stays with the workspace administration
    url: r.managed ? `https://${host(r.url)}/…` : r.url,
    groups: r.groups as WebhookGroup[],
    format: r.format,
    managed: r.managed,
    active: r.active,
    state: state(r, locked),
    failingSince: r.failingSince?.toISOString() ?? null,
    lastDeliveryAt: r.lastDeliveryAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
    createdBy: r.createdBy,
    version: r.version,
    deliveries: r.deliveries,
  };
}

export interface HookCtx {
  actor: SessionUser;
  workspaceId: string;
  projectId: string;
  role: string;
}
const requireLead = (ctx: HookCtx) => {
  if (ctx.role !== 'lead') throw forbidden('Webhooks richtet die Projektleitung ein.');
};
const lockedOf = async (q: Tx | typeof db, projectId: string) => {
  const [p] = await q.select({ s: project.settings }).from(project).where(eq(project.id, projectId));
  return !!p?.s?.externalLock;
};
const headSeq = async (q: Tx | typeof db, projectId: string) => {
  const [r] = await q.select({ n: sql<number>`coalesce(max(${event.seq}), 0)::bigint` }).from(event).where(and(eq(event.scopeType, 'project'), eq(event.scopeId, projectId)));
  return Number(r?.n ?? 0);
};

/** Adresse prüfen: https (http nur mit WERFT_WEBHOOK_ALLOW_PRIVATE), keine Zugangsdaten in der Adresse */
function checkUrl(url: string, format: WebhookFormat = 'werft') {
  if (format === 'slack' && !isSlackUrl(url)) throw unprocessable('Bitte die Adresse eines Slack-Webhooks angeben (Slack-App › Incoming Webhooks, beginnt mit https://hooks.slack.com/).', { url: ['ungültig'] });
  if (format === 'gchat' && !isGoogleChatUrl(url)) throw unprocessable('Bitte die Webhook-Adresse eines Google-Chat-Bereichs angeben (Bereich › Apps und Integrationen › Webhooks).', { url: ['ungültig'] });
  if (format === 'teams' && !isTeamsUrl(url)) throw unprocessable('Bitte die Adresse eines Teams-Workflows angeben (aus Teams › Workflows › „Beim Empfang einer Webhook-Anforderung in einem Kanal posten“).', { url: ['ungültig'] });
  const u = new URL(url);
  if (u.username || u.password) throw unprocessable('Zugangsdaten gehören nicht in die Adresse.', { url: ['ungültig'] });
  if (u.protocol !== 'https:' && !config.webhookAllowPrivate) throw unprocessable('Webhooks nur an https-Adressen.', { url: ['ungültig'] });
}

export async function list(ctx: HookCtx): Promise<WebhookDto[]> {
  requireLead(ctx);
  const locked = await lockedOf(db, ctx.projectId);
  const rows = await db.select().from(projectWebhook).where(eq(projectWebhook.projectId, ctx.projectId)).orderBy(asc(projectWebhook.createdAt));
  return rows.map((r) => toDto(r, locked));
}

const host = (url: string) => new URL(url).host;
const audit = (tx: Tx, ctx: HookCtx, opId: string, action: string, url: string) =>
  emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'project.updated', actorId: ctx.actor.id, opId, entityId: ctx.projectId, payload: { id: ctx.projectId }, meta: { action, name: host(url) } });

const checkGroups = (format: WebhookFormat, groups: readonly string[]) => {
  if (format !== 'werft' && groups.some((g) => !(TEAMS_GROUPS as readonly string[]).includes(g))) throw unprocessable('In Teams werden nur Aufgaben, Termine und Freigaben gemeldet.', { groups: ['ungültig'] });
};

export async function create(ctx: HookCtx, input: { opId: string; id: string; url: string; groups: WebhookGroup[]; format?: WebhookFormat }) {
  requireLead(ctx);
  await requirePolicy(ctx.workspaceId, 'webhooks');
  const format = input.format ?? 'werft';
  checkUrl(input.url, format);
  checkGroups(format, input.groups);
  const { opId, ...request } = input;
  return runOperation<WebhookCreatedDto>(
    { scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'webhook.create', request: { projectId: ctx.projectId, ...request } },
    201,
    async (tx) => {
      const [dup] = await tx.select({ id: projectWebhook.id }).from(projectWebhook).where(eq(projectWebhook.id, input.id));
      if (dup) throw idTaken();
      const [{ n }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(projectWebhook).where(eq(projectWebhook.projectId, ctx.projectId))) as [{ n: number }];
      if (n >= 10) throw forbidden('Höchstens 10 Webhooks je Projekt.');
      const secret = 'whsec_' + randomBytes(24).toString('base64url');
      // Kein Rückstau: zugestellt wird ab jetzt
      const [row] = await tx
        .insert(projectWebhook)
        .values({ id: input.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, url: input.url, secretSealed: seal(secret), groups: [...new Set(input.groups)], format, cursor: await headSeq(tx, ctx.projectId), createdBy: ctx.actor.id })
        .returning();
      await audit(tx, ctx, opId, 'webhook-added', input.url);
      return { webhook: toDto(row!, await lockedOf(tx, ctx.projectId)), secret: format === 'werft' ? secret : null };
    },
    (b) => ({ ...b, secret: null }),
  );
}

async function ownRow(q: Tx | typeof db, ctx: HookCtx, id: string, forUpdate = false) {
  const base = q.select().from(projectWebhook).where(and(eq(projectWebhook.id, id), eq(projectWebhook.projectId, ctx.projectId)));
  const [r] = forUpdate ? await base.for('update') : await base;
  if (!r) throw notFound();
  return r;
}

export async function update(ctx: HookCtx, id: string, input: { opId: string; expectedVersion: number; patch: Partial<{ url: string; groups: WebhookGroup[]; active: boolean }> }) {
  requireLead(ctx);
  return runOperation<WebhookDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'webhook.update', request: { id, ...input } }, 200, async (tx) => {
    const r = await ownRow(tx, ctx, id, true);
    if (r.managed && (input.patch.url !== undefined || input.patch.groups !== undefined)) throw forbidden('Adresse und Arten des Kanals der Arbeitsgruppe ändert die Administration der Arbeitsgruppe; im Projekt lässt er sich pausieren.');
    if (input.patch.url) checkUrl(input.patch.url, r.format);
    if (input.patch.groups) checkGroups(r.format, input.patch.groups);
    if (r.version !== input.expectedVersion) throw versionConflict(toDto(r, await lockedOf(tx, ctx.projectId)));
    const p = input.patch;
    // Wieder einschalten (auch nach einem Stopp): neu ab jetzt, ohne Rückstau und ohne alten Fehlerstand
    const restart = p.active === true && (!r.active || !!r.stoppedAt);
    const [row] = await tx
      .update(projectWebhook)
      .set({
        ...(p.url !== undefined ? { url: p.url } : {}),
        ...(p.groups !== undefined ? { groups: [...new Set(p.groups)] } : {}),
        ...(p.active !== undefined ? { active: p.active } : {}),
        ...(restart ? { cursor: await headSeq(tx, ctx.projectId), stoppedAt: null, failingSince: null, nextAttemptAt: null } : {}),
        version: r.version + 1,
      })
      .where(eq(projectWebhook.id, id))
      .returning();
    await audit(tx, ctx, input.opId, p.active === false ? 'webhook-paused' : 'webhook-changed', row!.url);
    return toDto(row!, await lockedOf(tx, ctx.projectId));
  });
}

export async function remove(ctx: HookCtx, id: string, opId: string) {
  requireLead(ctx);
  return runOperation<{ removed: true }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'webhook.remove', request: { id } }, 200, async (tx) => {
    const r = await ownRow(tx, ctx, id, true);
    if (r.managed) throw forbidden('Den Kanal der Arbeitsgruppe kann die Projektleitung pausieren; entfernen kann ihn die Administration der Arbeitsgruppe.');
    await tx.delete(projectWebhook).where(eq(projectWebhook.id, id));
    await audit(tx, ctx, opId, 'webhook-removed', r.url);
    return { removed: true as const };
  });
}

/** „Externe Zugriffe“: Webhook beenden (ohne Projektkontext der Route, Rechte prüft der Aufrufer) */
export async function removeTx(tx: Tx, actor: SessionUser, id: string, opId: string) {
  const [r] = await tx.select().from(projectWebhook).where(eq(projectWebhook.id, id)).for('update');
  if (!r) return false;
  await tx.delete(projectWebhook).where(eq(projectWebhook.id, id));
  await emitEvent(tx, { scope: { type: 'project', id: r.projectId }, workspaceId: r.workspaceId, type: 'project.updated', actorId: actor.id, opId, entityId: r.projectId, payload: { id: r.projectId }, meta: { action: 'webhook-removed', name: host(r.url) } });
  return true;
}

/* ---------- Zustellung ---------- */

/** ADR 0271: shared egress policy – internal means anything that is not global unicast */
const privateAddress = (ip: string) => !publicAddress(ip);

/** DNS-Auflösung mit Prüfung – die geprüfte Adresse ist die, mit der verbunden wird (kein DNS-Rebinding) */
const safeLookup = ((hostname: string, options: { all?: boolean }, cb: (err: Error | null, address: string | LookupAddress[], family?: number) => void) => {
  dnsLookup(hostname, { all: true }, (err, list) => {
    if (err) return cb(err, '');
    const addrs = list as LookupAddress[];
    if (!config.webhookAllowPrivate && (!addrs.length || addrs.some((a) => privateAddress(a.address)))) return cb(new Error('Adresse im internen Netz ist nicht erlaubt'), '');
    if (options?.all) return cb(null, addrs);
    cb(null, addrs[0]!.address, addrs[0]!.family);
  });
}) as never;

export async function post(url: string, secret: string, payload: WebhookPayload, message?: unknown): Promise<{ status: number | null; ok: boolean; error: string | null }> {
  // F10: Teams gets a message card instead of the signed notice
  const body = JSON.stringify(message ?? payload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const u = new URL(url);
  // IP-Adressen in der URL löst Node nicht auf – dann hier prüfen (Hostnamen prüft `safeLookup` beim Verbinden)
  const literal = u.hostname.replace(/^\[|\]$/g, '');
  if (isIP(literal) && privateAddress(literal) && !config.webhookAllowPrivate) return { status: null, ok: false, error: 'Adresse im internen Netz ist nicht erlaubt' };
  const send = u.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve) => {
    const req = send(
      u,
      {
        method: 'POST',
        lookup: safeLookup,
        timeout: 10_000,
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
          'user-agent': `Werft-Webhook/${config.version}`,
          'x-werft-event': payload.type,
          'x-werft-delivery': payload.id,
          'x-werft-timestamp': timestamp,
          'x-werft-signature': sign(secret, timestamp, body),
        },
      },
      (res) => {
        res.resume();
        const status = res.statusCode ?? 0;
        // Weiterleitungen werden nicht verfolgt – sie gelten als Fehler
        resolve(status >= 200 && status < 300 ? { status, ok: true, error: null } : { status, ok: false, error: status >= 300 && status < 400 ? 'Weiterleitung wird nicht verfolgt' : `Antwort ${status}` });
      },
    );
    req.on('timeout', () => req.destroy(new Error('Zeitüberschreitung (10 s)')));
    req.on('error', (e) => resolve({ status: null, ok: false, error: e.message.slice(0, 200) }));
    req.end(body);
  });
}

/** ADR 0300: the delivery log's channel for a webhook format */
const channelOf = (format: string) => (format === 'teams' || format === 'slack' || format === 'gchat' ? format : 'webhook') as 'webhook' | 'teams' | 'slack' | 'gchat';
const log = (r: Row, entry: Row['deliveries'][number]) => [entry, ...r.deliveries].slice(0, 10);
const backoff = (failingMs: number) => (failingMs < 60_000 ? 30_000 : failingMs < 10 * 60_000 ? 2 * 60_000 : failingMs < 3_600_000 ? 10 * 60_000 : 30 * 60_000);

/** Ein Durchgang: je Webhook die nächsten Ereignisse zustellen (mehrere Instanzen: Anspruch per Zeitfenster) */
export async function deliverWebhooks(now = new Date(), maxPerHook = 50): Promise<number> {
  let sent = 0;
  await syncWorkspaceTeams();
  const due = await db
    .select({ id: projectWebhook.id })
    .from(projectWebhook)
    .innerJoin(project, eq(project.id, projectWebhook.projectId))
    .where(and(eq(projectWebhook.active, true), isNull(projectWebhook.stoppedAt), isNull(project.archivedAt), sql`((${project.settings}->'externalLock') is null or (${project.settings}->'externalLock') = 'null'::jsonb)`, or(isNull(projectWebhook.nextAttemptAt), lte(projectWebhook.nextAttemptAt, now))));
  for (const { id } of due) {
    // Anspruch: zwei Minuten lang gehört dieser Webhook diesem Durchgang
    const [hook] = await db
      .update(projectWebhook)
      .set({ nextAttemptAt: new Date(now.getTime() + 120_000) })
      .where(and(eq(projectWebhook.id, id), or(isNull(projectWebhook.nextAttemptAt), lte(projectWebhook.nextAttemptAt, now))))
      .returning();
    if (!hook) continue;
    // ADR 0282: policy off = nothing leaves Werft; the cursor stays, delivery resumes when switched on again
    const [ws] = await db.select({ id: project.workspaceId }).from(project).where(eq(project.id, hook.projectId));
    if (!ws || !(await policyAllows(ws.id, 'webhooks'))) continue;
    const events = await db
      .select({
        seq: event.seq,
        type: event.type,
        entityId: event.entityId,
        createdAt: event.createdAt,
        meta: event.meta,
        actorId: event.actorId,
        // F10: Teams only gets events from areas open to the whole project
        restricted: sql<boolean>`(${event.scoped} and ${event.areaId} in (select a.id from area a where a.visibility <> 'project'))`,
        // ADR 0210: Ereignisse aus privaten Bereichen verlassen Werft nie – der Zeiger läuft darüber hinweg
        private: sql<boolean>`(${event.scoped} and ${event.areaId} in (select a.id from area a where a.visibility = 'private'))`,
      })
      .from(event)
      .where(and(eq(event.scopeType, 'project'), eq(event.scopeId, hook.projectId), gt(event.seq, hook.cursor)))
      .orderBy(asc(event.seq))
      .limit(500);
    let cursor = hook.cursor;
    let deliveries = hook.deliveries;
    let failure: string | null = null;
    let lastDeliveryAt = hook.lastDeliveryAt;
    let count = 0;
    const secret = unseal(hook.secretSealed);
    const teams = hook.format !== 'werft';
    const wanted = (e: (typeof events)[number]) => (teams ? !e.restricted && teamsPosts(hook.groups, e.type, e.meta as ActivityMeta | null) : matches(hook.groups, e.type));
    const names = teams ? await namesFor(events.filter(wanted)) : new Map<string, string>();
    const projectName = teams ? ((await db.select({ name: project.name }).from(project).where(eq(project.id, hook.projectId)))[0]?.name ?? '') : '';
    for (const e of events) {
      if (!wanted(e) || e.private) {
        cursor = e.seq ?? cursor;
        continue;
      }
      if (count >= maxPerHook) break;
      const meta = (e.meta ?? {}) as ActivityMeta;
      const message = teams
        ? teamsMessage({ type: e.type, entityId: e.entityId, meta, actorName: e.actorId ? (names.get(e.actorId) ?? null) : null, projectId: hook.projectId, projectName, added: (meta.added ?? []).map((u) => names.get(u)).filter((x): x is string => !!x) }, config.defaultLanguage, hook.format as 'teams' | 'gchat' | 'slack')
        : undefined;
      const r = await post(hook.url, secret, { id: `${hook.projectId}:${e.seq}`, type: e.type, projectId: hook.projectId, entityId: e.entityId, at: e.createdAt.toISOString() }, message);
      deliveries = log({ ...hook, deliveries }, { at: new Date().toISOString(), type: e.type, status: r.status, ok: r.ok, error: r.error });
      // ADR 0300: Versandprotokoll – jede Zustellung; ein Fehler nur beim ersten Mal (Wiederholungen alle paar Minuten fluten sonst)
      if (r.ok || !hook.failingSince) await recordDelivery(db, { channel: channelOf(hook.format), kind: meta.action ? `${e.type}:${meta.action}` : e.type, recipient: hostOf(hook.url), workspaceId: ws.id, projectId: hook.projectId, actorId: e.actorId ?? null, trigger: e.actorId ? 'person' : 'system', status: r.ok ? 'sent' : 'failed', error: r.error }).catch(() => {});
      if (!r.ok) {
        failure = r.error;
        break;
      }
      count++;
      sent++;
      cursor = e.seq ?? cursor;
      lastDeliveryAt = new Date();
    }
    const failingSince = failure ? (hook.failingSince ?? now) : null;
    const stop = !!failingSince && now.getTime() - failingSince.getTime() >= STOP_AFTER_MS;
    await db
      .update(projectWebhook)
      .set({ cursor, deliveries, lastDeliveryAt, failingSince, stoppedAt: stop ? now : null, nextAttemptAt: failure ? new Date(now.getTime() + backoff(now.getTime() - failingSince!.getTime())) : null })
      .where(eq(projectWebhook.id, id));
  }
  return sent;
}

/**
 * F10 (ADR 0291): the workspace's Teams channel reaches every live project (not templates): missing rows are added
 * (from now on, without backlog), rows follow address and kinds of the workspace. Pausing in a project stays.
 */
export async function syncWorkspaceTeams(only?: string) {
  const wss = await db
    .select({ id: schema.workspace.id, teams: sql<{ url: string; groups: string[] }>`${schema.workspace.settings}->'teams'` })
    .from(schema.workspace)
    .where(and(sql`jsonb_typeof(${schema.workspace.settings}->'teams') = 'object'`, isNull(schema.workspace.archivedAt), ...(only ? [eq(schema.workspace.id, only)] : [])));
  for (const w of wss) {
    const projects = await db
      .select({ id: project.id, hook: projectWebhook.id, url: projectWebhook.url, groups: projectWebhook.groups })
      .from(project)
      .leftJoin(projectWebhook, and(eq(projectWebhook.projectId, project.id), eq(projectWebhook.managed, true)))
      .where(and(eq(project.workspaceId, w.id), isNull(project.archivedAt), isNull(project.trashedAt), sql`coalesce((${project.settings}->>'template')::boolean, false) = false`, sql`(${project.settings}->'templateOf') is null or (${project.settings}->'templateOf') = 'null'::jsonb`));
    for (const p of projects) {
      if (!p.hook) {
        await db.transaction(async (tx) => {
          await tx.insert(projectWebhook).values({ id: randomUUID(), workspaceId: w.id, projectId: p.id, url: w.teams.url, secretSealed: seal(randomBytes(24).toString('base64url')), groups: w.teams.groups, format: chatFormatOf(w.teams.url), managed: true, cursor: await headSeq(tx, p.id) });
        });
      } else if (p.url !== w.teams.url || JSON.stringify(p.groups) !== JSON.stringify(w.teams.groups)) {
        await db.update(projectWebhook).set({ url: w.teams.url, groups: w.teams.groups, format: chatFormatOf(w.teams.url), stoppedAt: null, failingSince: null, nextAttemptAt: null, version: sql`${projectWebhook.version} + 1` }).where(eq(projectWebhook.id, p.hook));
      }
    }
  }
}

/** Names of the acting people and added assignees (for Teams messages) */
async function namesFor(events: { actorId: string | null; meta: unknown }[]) {
  const ids = new Set<string>();
  for (const e of events) {
    if (e.actorId) ids.add(e.actorId);
    for (const u of ((e.meta as ActivityMeta | null)?.added ?? [])) ids.add(u);
  }
  if (!ids.size) return new Map<string, string>();
  const rows = await db.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, [...ids]));
  return new Map(rows.map((u) => [u.id, u.name]));
}

/** „Testen“: eine Ping-Zustellung sofort, Ergebnis zurück (ändert Zeiger und Fehlerstand nicht) */
export async function ping(ctx: HookCtx, id: string) {
  requireLead(ctx);
  const r = await ownRow(db, ctx, id);
  const message = r.format !== 'werft' ? teamsPing((await db.select({ name: project.name }).from(project).where(eq(project.id, ctx.projectId)))[0]?.name ?? '', ctx.projectId, config.defaultLanguage, r.format as 'teams' | 'gchat' | 'slack') : undefined;
  const res = await post(r.url, unseal(r.secretSealed), { id: `${ctx.projectId}:ping:${Date.now()}`, type: 'ping', projectId: ctx.projectId, entityId: null, at: new Date().toISOString() }, message);
  await db.update(projectWebhook).set({ deliveries: log(r, { at: new Date().toISOString(), type: 'ping', status: res.status, ok: res.ok, error: res.error }) }).where(eq(projectWebhook.id, id));
  await recordDelivery(db, { channel: channelOf(r.format), kind: 'ping', recipient: hostOf(r.url), projectId: r.projectId, actorId: ctx.actor.id, trigger: 'person', status: res.ok ? 'sent' : 'failed', error: res.error }).catch(() => {});
  return res;
}
