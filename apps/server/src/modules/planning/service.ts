import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { and, eq, gt, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  calculatePlanDay,
  planAddDays,
  planLocal,
  planMidnight,
  planItemInterval,
  type PlanTimeline,
  type PlanItem,
  type PlanProvider,
  type PlanOccurrence,
} from '@werft/domain';
import {
  db,
  plannerEnv,
  plannerInternal,
  plannerMutation,
  plannerLockTask,
  plannerNotify,
  plannerSecret,
  plannerSecretConfigured,
  plannerUrl,
  type Tx,
} from './bridge.js';
import { planAccount, planBlock, planConnection, planSource, planOAuth } from './schema.js';
import { accountOf, bumpPlan, connectionOf, expectVersion, lockPlan, sourceOf } from './repository.js';
import { blockInput, prefsInput, connectInput, connectionInput, sourceInput, oauthInput } from './input.js';
import { googleApp, microsoftApp } from '../../platform/oauthApps.js';
import { openPlan, sealPlan, planHash, planEqual, planningKey, planningFail } from './security.js';
import {
  discoverCalendar,
  calendarIdentity,
  exchangeCalendar,
  oauthConfig,
  type CalendarRuntime,
  type CalendarSecret,
  type CalendarApplication,
} from './adapters.js';

export const calendarRuntime = (oauth?: CalendarApplication): CalendarRuntime => ({
  oauth,
  googleId: googleApp()?.clientId,
  googleSecret: googleApp()?.clientSecret,
  // F10 (ADR 0290): environment first, then the app saved in the administration
  microsoftId: microsoftApp()?.clientId,
  microsoftSecret: microsoftApp()?.clientSecret,
  allowHosts: (plannerEnv('ALLOW_HOSTS') ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
  redirectUri: plannerUrl + '/api/me/planning/oauth/callback',
});
export const calendarKey = () => planningKey(plannerEnv('KEY'), plannerSecretConfigured ? plannerSecret : undefined);
const masked = (items: PlanOccurrence[], details: boolean) =>
  details ? items : items.map((e) => ({ ...e, title: 'Belegt', location: null, url: null }));
export { masked };
export async function timeline(
  userId: string,
  from: string,
  to: string,
  zone: string,
  q: Tx | typeof db = db,
): Promise<PlanTimeline> {
  const a = await accountOf(q, userId, zone);
  zone = a.prefs.zone;
  const [connections, sources, blocks] = await Promise.all([
    q.select().from(planConnection).where(eq(planConnection.userId, userId)),
    q
      .select({ source: planSource })
      .from(planSource)
      .innerJoin(planConnection, eq(planSource.connectionId, planConnection.id))
      .where(eq(planConnection.userId, userId)),
    q
      .select()
      .from(planBlock)
      .where(
        and(
          eq(planBlock.userId, userId),
          lt(planBlock.startAt, new Date(planMidnight(to, zone))),
          gt(planBlock.endAt, new Date(planMidnight(from, zone))),
        ),
      ),
  ]);
  const internal = await plannerInternal(
    userId,
    from,
    to,
    blocks.flatMap((b) => (b.taskId ? [b.taskId] : [])),
    q,
  );
  const tasks = new Map(internal.candidates.map((t) => [t.id, t]));
  const items: PlanItem[] = [...internal.items];
  const warnings: string[] = [];
  let complete = true;
  for (const b of blocks) {
    const task = b.taskId ? tasks.get(b.taskId) : null;
    if (b.taskId && !task) continue;
    const inactive = !!task && !task.active && b.state === 'planned' && b.endAt.getTime() > Date.now();
    const block = {
      id: b.id,
      taskId: b.taskId,
      title: task?.title ?? b.title,
      kind: b.kind,
      start: b.startAt.toISOString(),
      end: b.endAt.toISOString(),
      zone: b.zone,
      state: inactive ? ('inactive' as const) : b.state,
      reason: inactive ? 'Aufgabe erledigt oder archiviert' : b.reason,
      version: b.version,
      context: task?.context,
      href: task?.href,
    };
    items.push({
      id: b.id,
      kind: 'block',
      title: block.title,
      start: block.start,
      end: block.end,
      startDay: null,
      endDay: null,
      busy: block.state === 'planned' || block.state === 'performed',
      hidden: false,
      context: task?.context ?? 'Persönlich',
      color: '#3a8176',
      href: task?.href,
      block,
    });
  }
  const conns = new Map(connections.map((c) => [c.id, c]));
  const noBuffer = new Set<string>();
  for (const { source: s } of sources) {
    if (!s.useBuffer) noBuffer.add(s.id);
    if (!s.enabled) continue;
    const c = conns.get(s.connectionId)!;
    const fresh =
      !c.paused &&
      s.health === 'ready' &&
      !!s.checkedAt &&
      Date.now() - s.checkedAt.getTime() < 30 * 60000 &&
      !!s.fromDay &&
      s.fromDay <= from &&
      !!s.toDay &&
      s.toDay >= to;
    if (s.blocksTime && !fresh) {
      complete = false;
      warnings.push(`${c.name} · ${s.name}: Verfügbarkeit nicht vollständig geprüft.`);
    }
    for (const e of s.occurrences) {
      if (e.cancelled || e.declined) continue;
      if (e.incomplete && s.blocksTime) {
        complete = false;
        warnings.push(`${s.name}: Ein Termin hat keine verlässliche Dauer.`);
      }
      const busy =
        s.blocksTime && (e.startDay ? s.allDayPolicy === 'busy' || (s.allDayPolicy === 'provider' && e.busy) : e.busy);
      const hidden = s.display === 'hidden',
        details = s.display === 'details';
      items.push({
        id: `external:${s.id}:${planHash(e.key).slice(0, 24)}`,
        kind: 'external',
        title: details ? e.title : 'Belegt',
        start: e.start,
        end: e.end,
        startDay: e.startDay,
        endDay: e.endDay,
        busy,
        hidden,
        context: details ? `${c.name} · ${s.name}` : 'Privater Kalender',
        sourceId: s.id,
        color: s.color,
        href: details ? (e.url ?? undefined) : undefined,
        location: details ? (e.location ?? undefined) : undefined,
      });
    }
  }
  if (items.some((i) => i.busy && !planItemInterval(i, zone))) {
    complete = false;
    warnings.push('Ein interner Termin hat keine verlässliche Dauer.');
  }
  const bounded = items.filter((i) => {
    const span = planItemInterval(i, zone);
    return span && span.start < planMidnight(to, zone) &&
      (span.start === span.end ? span.start >= planMidnight(from, zone) : span.end > planMidnight(from, zone));
  });
  const days = [];
  for (let day = from; day < to; day = planAddDays(day, 1))
    days.push(calculatePlanDay(day, a.prefs, bounded, complete, Date.now(), noBuffer));
  const runtime = calendarRuntime();
  let keyReady = false;
  try { calendarKey(); keyReady = true; } catch { /* Fehlende oder ungültige Instanzverschlüsselung. */ }
  return {
    from,
    to,
    zone,
    prefs: a.prefs,
    revision: planHash({ revision: a.revision, items: bounded, complete, prefs: a.prefs }),
    items: bounded,
    days,
    candidates: internal.candidates.filter((t) => t.active),
    warnings: [...new Set(warnings)],
    oauthRedirectUri: runtime.redirectUri,
    providers: [
      { provider: 'google', enabled: keyReady, defaultConfigured: !!runtime.googleId && !!runtime.googleSecret },
      { provider: 'microsoft', enabled: keyReady, defaultConfigured: !!runtime.microsoftId && !!runtime.microsoftSecret },
      { provider: 'caldav', enabled: keyReady },
      { provider: 'ics', enabled: keyReady },
    ],
    connections: connections.map((c) => ({
      id: c.id,
      provider: c.provider,
      name: c.name,
      account: c.account,
      paused: c.paused,
      version: c.version,
      sources: sources
        .filter((r) => r.source.connectionId === c.id)
        .map(({ source: s }) => ({
          id: s.id,
          connectionId: c.id,
          name: s.name,
          color: s.color,
          zone: s.zone,
          enabled: s.enabled,
          display: s.display,
          blocksTime: s.blocksTime,
          allDayPolicy: s.allDayPolicy,
          useBuffer: s.useBuffer,
          health: c.paused
            ? 'paused'
            : s.health === 'ready' && s.checkedAt && Date.now() - s.checkedAt.getTime() >= 30 * 60000
              ? 'stale'
              : s.health,
          checkedAt: s.checkedAt?.toISOString() ?? null,
          error: s.error,
          version: s.version,
        })),
    })),
  };
}

type BlockInput = z.infer<typeof blockInput>;
function previewToken(userId: string, b: BlockInput, revision: string, expires: number) {
  const { confirmation: _confirmation, opId: _opId, ...body } = b;
  return createHmac('sha256', plannerSecret)
    .update(JSON.stringify({ userId, body, revision, expires }))
    .digest('base64url');
}
async function blockPreview(userId: string, b: BlockInput, q: Tx | typeof db) {
  const from = planAddDays(planLocal(b.start, b.zone).day, -1),
    to = planAddDays(planLocal(b.end, b.zone).day, 2);
  const view = await timeline(userId, from, to, b.zone, q);
  if (b.taskId && !view.candidates.some((t) => t.id === b.taskId)) {
    const extra = await plannerInternal(userId, from, to, [b.taskId], q);
    if (!extra.candidates.some((t) => t.id === b.taskId && (t.active || b.state !== 'planned')))
      planningFail('task_unavailable', 'Diese Aufgabe ist nicht mehr verfügbar oder bereits abgeschlossen.', 409);
  }
  const start = Date.parse(b.start),
    end = Date.parse(b.end);
  const conflicts = view.items
    .filter((i) => {
      if (i.id === b.id || !i.busy) return false;
      const span = planItemInterval(i, view.zone);
      if (!span) return false;
      const source = view.connections.flatMap((c) => c.sources).find((s) => s.id === i.sourceId);
      const buffer = i.kind !== 'block' && (source?.useBuffer ?? true);
      return (
        span.start - (buffer ? view.prefs.bufferBefore * 60000 : 0) < end &&
        span.end + (buffer ? view.prefs.bufferAfter * 60000 : 0) > start
      );
    })
    .map((i) => ({ id: i.id, title: i.hidden ? 'Belegt' : i.title, start: i.start, end: i.end }));
  const incomplete = view.days.some((d) => d.availability === 'incomplete');
  const expires = Date.now() + 5 * 60000;
  const confirmation = `${expires}.${previewToken(userId, b, view.revision, expires)}`;
  return { conflicts, incomplete, confirmation, revision: view.revision };
}
export async function previewBlock(userId: string, b: BlockInput) {
  return db.transaction(async (tx) => {
    await lockPlan(tx, userId);
    return blockPreview(userId, b, tx);
  });
}
export async function saveBlock(userId: string, b: BlockInput) {
  return plannerMutation(userId, b.opId, 'block', b, async (tx) => {
    if (b.taskId) await plannerLockTask(tx, b.taskId);
    await lockPlan(tx, userId);
    const [prev] = await tx
      .select()
      .from(planBlock)
      .where(and(eq(planBlock.id, b.id), eq(planBlock.userId, userId)));
    expectVersion(prev?.version ?? 0, b.expectedVersion);
    const preview = await blockPreview(userId, b, tx);
    if (b.state === 'planned' && (preview.conflicts.length || preview.incomplete)) {
      const [expiry, token] = b.confirmation?.split('.') ?? [];
      const expires = Number(expiry);
      if (
        !token ||
        !Number.isFinite(expires) ||
        expires < Date.now() ||
        expires > Date.now() + 6 * 60000 ||
        !planEqual(token, previewToken(userId, b, preview.revision, expires))
      )
        planningFail('confirmation_required', 'Bitte die aktuellen Überschneidungen prüfen.', 409, preview);
    }
    const values = {
      taskId: b.taskId,
      title: b.taskId ? '' : b.title,
      kind: b.kind,
      startAt: new Date(b.start),
      endAt: new Date(b.end),
      zone: b.zone,
      state: b.state,
      reason: null,
      version: b.expectedVersion + 1,
    };
    if (prev)
      await tx
        .update(planBlock)
        .set(values)
        .where(and(eq(planBlock.id, b.id), eq(planBlock.userId, userId)));
    else {
      const inserted = await tx
        .insert(planBlock)
        .values({ id: b.id, userId, ...values })
        .onConflictDoNothing()
        .returning({ id: planBlock.id });
      if (!inserted.length)
        planningFail('version_conflict', 'Diese Blockkennung ist bereits vergeben. Bitte neu anlegen.', 409);
    }
    await bumpPlan(tx, userId, b.zone);
    await plannerNotify(tx, userId);
    return { id: b.id, version: values.version };
  });
}
export async function removeBlock(userId: string, id: string, opId: string, expectedVersion: number) {
  return plannerMutation(userId, opId, 'block.delete', { id, expectedVersion }, async (tx) => {
    await lockPlan(tx, userId);
    const [b] = await tx
      .select()
      .from(planBlock)
      .where(and(eq(planBlock.id, id), eq(planBlock.userId, userId)));
    if (!b) planningFail('not_found', 'Zeitblock nicht gefunden.', 404);
    expectVersion(b!.version, expectedVersion);
    await tx.delete(planBlock).where(and(eq(planBlock.id, id), eq(planBlock.userId, userId)));
    await bumpPlan(tx, userId);
    await plannerNotify(tx, userId);
    return { ok: true };
  });
}
export async function savePrefs(userId: string, input: z.infer<typeof prefsInput>) {
  return plannerMutation(userId, input.opId, 'prefs', input, async (tx) => {
    await lockPlan(tx, userId);
    const a = await accountOf(tx, userId, input.zone);
    expectVersion(a.prefs.version, input.expectedVersion);
    const { opId: _op, expectedVersion, ...p } = input;
    const prefs = { ...p, version: expectedVersion + 1 };
    await tx
      .insert(planAccount)
      .values({ userId, prefs, revision: 1 })
      .onConflictDoUpdate({ target: planAccount.userId, set: { prefs, revision: sql`${planAccount.revision}+1` } });
    await plannerNotify(tx, userId);
    return { version: prefs.version };
  });
}

async function storeConnection(
  userId: string,
  provider: PlanProvider,
  identity: string,
  name: string,
  account: string,
  secret: CalendarSecret,
  reconnectId?: string,
  reconnectGeneration?: number,
  legacyIdentity?: string,
) {
  const discovered = await discoverCalendar(provider, secret, calendarRuntime(secret.oauth));
  if (!discovered.length) planningFail('no_calendars', 'In diesem Konto wurden keine lesbaren Kalender gefunden.');
  if (discovered.length > 100)
    planningFail(
      'calendar_limit',
      'Dieses Konto enthält mehr als 100 Kalender. Bitte eine gezielte Kalenderadresse verwenden.',
    );
  return db.transaction(async (tx) => {
    await lockPlan(tx, userId);
    const all = await tx.select().from(planConnection).where(eq(planConnection.userId, userId));
    const duplicate = all.find((c) => c.provider === provider && (c.identity === identity || c.identity === legacyIdentity));
    if (reconnectId) {
      if (duplicate && duplicate.id !== reconnectId) planningFail('already_connected', 'Dieses Konto ist bereits verbunden.', 409);
      const target = await connectionOf(tx, userId, reconnectId);
      if (target.provider !== provider || (target.identity !== identity && target.identity !== legacyIdentity))
        planningFail('wrong_account', 'Bitte genau das bisher verbundene Konto auswählen.', 409);
      if (reconnectGeneration !== undefined && target.generation !== reconnectGeneration)
        planningFail('connection_changed', 'Die Verbindung wurde inzwischen geändert. Bitte die Anmeldung erneut starten.', 409);
    } else if (duplicate) planningFail('already_connected', 'Dieses Konto ist bereits verbunden.', 409);
    if (!reconnectId && all.length >= 20)
      planningFail('connection_limit', 'Maximal 20 Kalenderkonten können verbunden werden.');
    const count = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(planSource)
      .innerJoin(planConnection, eq(planSource.connectionId, planConnection.id))
      .where(eq(planConnection.userId, userId));
    if (!reconnectId && (count[0]?.n ?? 0) + discovered.length > 100)
      planningFail('calendar_limit', 'Maximal 100 Kalender können verbunden werden.');
    const id = reconnectId ?? randomUUID();
    const encrypted = sealPlan(secret, calendarKey(), userId);
    if (reconnectId)
      await tx
        .update(planConnection)
        .set({
          secret: encrypted,
          identity,
          account,
          generation: sql`${planConnection.generation}+1`,
          version: sql`${planConnection.version}+1`,
        })
        .where(eq(planConnection.id, id));
    else await tx.insert(planConnection).values({ id, userId, provider, identity, name, account, secret: encrypted });
    for (const c of discovered)
      await tx
        .insert(planSource)
        .values({ id: randomUUID(), connectionId: id, externalId: c.id, name: c.name, color: c.color, zone: c.zone })
        .onConflictDoUpdate({
          target: [planSource.connectionId, planSource.externalId],
          set: {
            name: c.name,
            health: 'connecting',
            syncState: {},
            nextSyncAt: new Date(),
            generation: sql`${planSource.generation}+1`,
          },
        });
    const existing = await tx.select().from(planSource).where(eq(planSource.connectionId, id));
    for (const s of existing)
      if (!discovered.some((c) => c.id === s.externalId))
        await tx
          .update(planSource)
          .set({
            occurrences: [],
            syncState: {},
            health: 'error',
            error: 'Kalenderzugriff entzogen',
            generation: s.generation + 1,
          })
          .where(eq(planSource.id, s.id));
    await bumpPlan(tx, userId, secret.zone);
    await plannerNotify(tx, userId);
    return { id };
  });
}
export async function connectCalendar(userId: string, input: z.infer<typeof connectInput>) {
  calendarKey();
  if (input.provider === 'caldav' && (!input.username || !input.password))
    planningFail('credentials_required', 'Bitte Benutzername und Kalenderpasswort angeben.');
  const u = new URL(input.url.replace(/^webcal:/i, 'https:'));
  if (input.provider === 'caldav' && u.search)
    planningFail('invalid_url', 'Bitte eine CalDAV-Adresse ohne Zugangsdaten im Query verwenden.');
  const secret: CalendarSecret = { url: u.href, username: input.username, password: input.password, zone: input.zone };
  return storeConnection(
    userId,
    input.provider,
    planHash({ url: u.href, username: input.username ?? '' }),
    input.name,
    input.provider === 'caldav' ? input.username! : 'Kalender-Abonnement',
    secret,
  );
}
export async function updateConnection(userId: string, id: string, input: z.infer<typeof connectionInput>) {
  return plannerMutation(userId, input.opId, 'connection', { id, ...input }, async (tx) => {
    await lockPlan(tx, userId);
    const c = await connectionOf(tx, userId, id);
    expectVersion(c.version, input.expectedVersion);
    await tx
      .update(planConnection)
      .set({ name: input.name, paused: input.paused, version: c.version + 1, generation: c.generation + 1 })
      .where(eq(planConnection.id, id));
    await tx
      .update(planSource)
      .set({
        health: input.paused ? 'paused' : 'connecting',
        nextSyncAt: new Date(),
        generation: sql`${planSource.generation}+1`,
      })
      .where(eq(planSource.connectionId, id));
    await bumpPlan(tx, userId);
    await plannerNotify(tx, userId);
    return { version: c.version + 1 };
  });
}
export async function disconnectCalendar(userId: string, id: string, opId: string, expectedVersion: number) {
  return plannerMutation(userId, opId, 'connection.delete', { id, expectedVersion }, async (tx) => {
    await lockPlan(tx, userId);
    const c = await connectionOf(tx, userId, id);
    expectVersion(c.version, expectedVersion);
    await tx.delete(planConnection).where(eq(planConnection.id, id));
    await bumpPlan(tx, userId);
    await plannerNotify(tx, userId);
    return { ok: true };
  });
}
export async function updateSource(userId: string, id: string, input: z.infer<typeof sourceInput>) {
  return plannerMutation(userId, input.opId, 'source', { id, ...input }, async (tx) => {
    await lockPlan(tx, userId);
    const { source: s } = await sourceOf(tx, userId, id);
    expectVersion(s.version, input.expectedVersion);
    const { opId: _op, expectedVersion, ...values } = input;
    await tx
      .update(planSource)
      .set({
        ...values,
        version: s.version + 1,
        generation: s.generation + 1,
        health: 'connecting',
        error: null,
        syncState: {},
        occurrences: input.enabled ? masked(s.occurrences, input.display === 'details') : [],
        nextSyncAt: new Date(),
        leaseUntil: null,
        leaseId: null,
      })
      .where(eq(planSource.id, id));
    await bumpPlan(tx, userId);
    await plannerNotify(tx, userId);
    return { version: s.version + 1 };
  });
}
export async function requestSync(userId: string, from: string, to: string) {
  await db.transaction(async (tx) => {
    await lockPlan(tx, userId);
    const sources = await tx
      .select({ source: planSource, paused: planConnection.paused })
      .from(planSource)
      .innerJoin(planConnection, eq(planSource.connectionId, planConnection.id))
      .where(eq(planConnection.userId, userId));
    for (const { source: s, paused } of sources) {
      if (!s.enabled || paused) continue;
      await tx
        .update(planSource)
        .set({
          requestedFrom: s.requestedFrom && s.requestedFrom < from ? s.requestedFrom : from,
          requestedTo: s.requestedTo && s.requestedTo > to ? s.requestedTo : to,
          nextSyncAt: new Date(),
        })
        .where(eq(planSource.id, s.id));
    }
  });
  return { ok: true };
}

interface OAuthSecret {
  verifier: string;
  nonce: string;
  zone: string;
  application?: CalendarApplication;
  reconnectId?: string;
  reconnectGeneration?: number;
  returnTo: 'web' | 'native';
}

function applicationFor(provider: 'google' | 'microsoft', saved?: CalendarApplication): CalendarApplication {
  const runtime = calendarRuntime(saved), cfg = oauthConfig(provider, runtime);
  return { clientId: cfg.clientId, clientSecret: cfg.clientSecret, tenant: provider === 'microsoft' ? saved?.tenant ?? microsoftApp()?.tenant ?? 'common' : 'common' };
}

/** Nur Metadaten zum Bearbeiten; Client-Secret und Tokens verlassen den Server nie. */
export async function calendarApplication(userId: string, id: string) {
  const c = await connectionOf(db, userId, id);
  if (c.provider !== 'google' && c.provider !== 'microsoft')
    planningFail('invalid_provider', 'Diese Verbindung verwendet keine OAuth-App.');
  const secret = openPlan<CalendarSecret>(c.secret, calendarKey(), userId);
  const runtime = calendarRuntime();
  const clientId = secret.oauth?.clientId ?? (c.provider === 'google' ? runtime.googleId : runtime.microsoftId) ?? '';
  const clientSecret = secret.oauth?.clientSecret ?? (c.provider === 'google' ? runtime.googleSecret : runtime.microsoftSecret);
  return { clientId, tenant: secret.oauth?.tenant ?? (c.provider === 'microsoft' ? microsoftApp()?.tenant : undefined) ?? 'common', hasClientSecret: !!clientSecret, version: c.version };
}

export async function startOAuth(userId: string, input: z.infer<typeof oauthInput>) {
  const key = calendarKey();
  let previous: CalendarApplication | undefined, reconnectGeneration: number | undefined;
  if (input.reconnectId) {
    const c = await connectionOf(db, userId, input.reconnectId);
    if (c.provider !== input.provider) planningFail('invalid_provider', 'Anbieter und Verbindung passen nicht zusammen.');
    if (input.expectedVersion !== undefined) expectVersion(c.version, input.expectedVersion);
    reconnectGeneration = c.generation;
    const stored = openPlan<CalendarSecret>(c.secret, key, userId);
    if (stored.oauth) previous = stored.oauth;
    else {
      const runtime = calendarRuntime();
      const clientId = input.provider === 'google' ? runtime.googleId : runtime.microsoftId;
      const clientSecret = input.provider === 'google' ? runtime.googleSecret : runtime.microsoftSecret;
      if (clientId && clientSecret) previous = { clientId, clientSecret, tenant: input.provider === 'microsoft' ? microsoftApp()?.tenant ?? 'common' : 'common' };
    }
  }
  let application: CalendarApplication;
  if (input.application) {
    const clientSecret = input.application.clientSecret ??
      (previous?.clientId === input.application.clientId ? previous.clientSecret : undefined);
    if (!clientSecret) planningFail('credentials_required', 'Bitte das Client-Secret für diese Client-ID angeben.');
    application = { clientId: input.application.clientId, clientSecret: clientSecret!, tenant: input.provider === 'microsoft' ? input.application.tenant : 'common' };
  } else application = applicationFor(input.provider, previous);
  const runtime = calendarRuntime(application), cfg = oauthConfig(input.provider, runtime);
  const state = randomBytes(32).toString('base64url'),
    verifier = randomBytes(32).toString('base64url'),
    nonce = randomBytes(32).toString('base64url');
  await db.delete(planOAuth).where(lt(planOAuth.expiresAt, new Date()));
  await db.insert(planOAuth).values({
    id: planHash(state), userId, provider: input.provider,
    expiresAt: new Date(Date.now() + 600000),
    secret: sealPlan({ verifier, nonce, zone: input.zone, application, reconnectId: input.reconnectId, reconnectGeneration, returnTo: input.returnTo }, key, userId),
  });
  const url = new URL(cfg.authorize);
  for (const [k, v] of Object.entries({
    client_id: cfg.clientId, redirect_uri: runtime.redirectUri, response_type: 'code', scope: cfg.scope,
    state, nonce, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    prompt: input.provider === 'google' ? 'consent select_account' : 'select_account',
    ...(input.provider === 'google' ? { access_type: 'offline' } : {}),
  })) url.searchParams.set(k, v);
  return { url: url.href };
}

export async function finishOAuth(userId: string, state: string, code: string) {
  if (!state || state.length > 128 || !code || code.length > 4096)
    planningFail('oauth_expired', 'Kalenderverbindung abgebrochen oder abgelaufen.');
  const [flow] = await db.delete(planOAuth)
    .where(and(eq(planOAuth.id, planHash(state)), eq(planOAuth.userId, userId), gt(planOAuth.expiresAt, new Date())))
    .returning();
  if (!flow) planningFail('oauth_expired', 'Diese Kalenderanmeldung ist abgelaufen oder wurde bereits verwendet.');
  const f = flow!, secret = openPlan<OAuthSecret>(f.secret, calendarKey(), f.userId);
  const application = applicationFor(f.provider, secret.application);
  const runtime = calendarRuntime(application);
  const tokens = await exchangeCalendar(f.provider, runtime, {
    grant_type: 'authorization_code', code, redirect_uri: runtime.redirectUri, code_verifier: secret.verifier,
  });
  if (!tokens.id_token || !tokens.refresh_token)
    planningFail('oauth_incomplete', 'Der Anbieter hat keinen dauerhaften Lesezugang erteilt. Bitte erneut verbinden.');
  const identity = await calendarIdentity(f.provider, runtime, tokens.id_token!, secret.nonce);
  await storeConnection(f.userId, f.provider, identity.identity, identity.account, identity.account, {
    zone: secret.zone, oauth: application, accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token, expiresAt: Date.now() + tokens.expires_in * 1000,
  }, secret.reconnectId, secret.reconnectGeneration, identity.legacyIdentity);
  return { native: secret.returnTo === 'native' };
}
