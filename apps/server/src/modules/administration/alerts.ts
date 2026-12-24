/*
 * ADR 0302: security alerts. Some audit entries – many failed sign-ins, new admins, new tokens, changed sign-in and
 * security settings, emergency access, probing, bulk exports – send a mail to the instance admins and further
 * recipients. Each alert (event and subject) at most once per hour; every alert is itself recorded (`alert.sent`).
 * Environment variables win: WERFT_SECURITY_ALERTS=off, WERFT_SECURITY_ALERT_TO=a@x,b@y.
 */
import { and, count, eq, gte, sql } from 'drizzle-orm';
import { SECURITY_ALERTS, type SecurityAlert, type SecurityAlertsDto, type SecurityAlertsSettings } from '@werft/contracts';
import type { z } from 'zod';
import type { securityAlertsInput } from '@werft/contracts';
import { config } from '../../app/config.js';
import type { SessionUser } from '../../app/context.js';
import type { AuditEntry } from '../../platform/audit.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { tr, type Language } from '../../platform/i18n/index.js';
import { enqueueMail, mailEnabled } from '../../platform/mail.js';
import { runOperation } from '../../platform/ops.js';
import { versionConflict } from '../../app/errors.js';
import { requireInstanceAdmin } from '../workspaces/policy.js';
import { getInstance } from './repository.js';

export const ALERT_DEFAULTS: SecurityAlertsSettings = { enabled: true, events: [...SECURITY_ALERTS], extraRecipients: [], failedThreshold: 10 };
const HOUR = 3_600_000;
const FAILED_WINDOW = 15 * 60_000;

function envEnabled(): boolean | null {
  const v = process.env.WERFT_SECURITY_ALERTS?.trim().toLowerCase();
  if (v === 'off' || v === 'false' || v === '0') return false;
  if (v === 'on' || v === 'true' || v === '1') return true;
  return null;
}
function envRecipients(): string[] | null {
  const v = process.env.WERFT_SECURITY_ALERT_TO?.trim();
  return v ? v.split(/[,;\s]+/).map((x) => x.toLowerCase()).filter((x) => /^[^@\s]+@[^@\s]+$/.test(x)) : null;
}

export function effectiveAlerts(stored: SecurityAlertsSettings | null | undefined): SecurityAlertsSettings {
  const s = { ...ALERT_DEFAULTS, ...(stored ?? {}) };
  const on = envEnabled();
  const to = envRecipients();
  return { ...s, ...(on === null ? {} : { enabled: on }), ...(to ? { extraRecipients: to } : {}) };
}

async function admins(q: Tx | typeof db) {
  return q.select({ email: schema.user.email, language: schema.user.language }).from(schema.user).where(eq(schema.user.isInstanceAdmin, true));
}

/* ---------- which entries alert ---------- */

type Hit = { event: SecurityAlert; key: string; title: string; vars?: Record<string, string | number> };
const str = (v: unknown) => (typeof v === 'string' ? v : null);

async function match(q: Tx | typeof db, e: AuditEntry, s: SecurityAlertsSettings): Promise<Hit | null> {
  const d = (e.detail ?? {}) as Record<string, unknown>;
  const a = e.action;
  if (a === 'auth.sign_in.failed') {
    const email = str(d.email);
    const since = new Date(Date.now() - FAILED_WINDOW);
    const by = email ? sql`${schema.auditLog.detail}->>'email' = ${email}` : e.ip ? eq(schema.auditLog.ip, e.ip) : null;
    if (!by) return null;
    const [r] = await q.select({ n: count() }).from(schema.auditLog).where(and(eq(schema.auditLog.action, 'auth.sign_in.failed'), gte(schema.auditLog.at, since), by));
    if ((r?.n ?? 0) < s.failedThreshold) return null;
    return { event: 'failed-sign-ins', key: `failed:${email ?? e.ip}`, title: '{n} fehlgeschlagene Anmeldungen für {who} in 15 Minuten', vars: { n: r!.n, who: email ?? e.ip ?? '?' } };
  }
  if (a === 'user.admin' && (d.isInstanceAdmin === true || (Array.isArray(d.adminScopes) && d.adminScopes.length))) return { event: 'admin-granted', key: `admin:${e.target ?? '?'}:${Date.now()}`, title: 'Verwaltungsrechte vergeben' };
  if (a === 'member.update' && (d.patch as Record<string, unknown> | undefined)?.role === 'admin') return { event: 'admin-granted', key: `ws-admin:${e.target ?? '?'}:${Date.now()}`, title: 'Admin-Rolle in einer Arbeitsgruppe vergeben' };
  if (a === 'invitation.create' && d.role === 'admin') return { event: 'admin-granted', key: `inv-admin:${e.target ?? '?'}:${Date.now()}`, title: 'Einladung mit Admin-Rolle' };
  if (a === 'api-token.create' || a === 'scim-token.create') return { event: 'token-created', key: `${a}:${Date.now()}`, title: a === 'scim-token.create' ? 'Neues SCIM-Token' : 'Neues API-Token' };
  if (/^identity\./.test(a) || a === 'instance.network' || a === 'instance.policies') return { event: 'sign-in-config', key: `${a}:${e.actorId}`, title: 'Anmelde- oder Sicherheitseinstellungen geändert' };
  if (a === 'project.emergency') return { event: 'emergency-access', key: `emergency:${e.projectId}:${e.actorId}`, title: 'Notfallzugriff auf ein Projekt' };
  if (a === 'access.denied' && Number(d.repeatsBefore ?? 0) >= 20) return { event: 'access-probing', key: `probing:${e.actorId}`, title: 'Wiederholt verweigerte Zugriffe' };
  if (/^export\./.test(a)) return { event: 'bulk-export', key: `${a}:${e.actorId}`, title: 'Umfangreicher Export' };
  return null;
}

/** Called by `audit()` after each entry (same transaction); never throws into the action that is being recorded */
export async function evaluateAlert(q: Tx | typeof db, e: AuditEntry): Promise<void> {
  if (/^(alert|mail)\./.test(e.action)) return;
  try {
    // switching alerts off or narrowing them always tells the admins (unless the environment turned alerts off)
    if (e.action === 'instance.security-alerts') {
      if (envEnabled() === false) return;
      await send(q, e, { event: 'sign-in-config', key: `settings:${Date.now()}`, title: 'Einstellungen der Sicherheitswarnungen geändert' }, effectiveAlerts((await getInstance(q))?.securityAlerts), true);
      return;
    }
    if (!/^(auth\.sign_in\.failed|user\.admin|member\.update|invitation\.create|api-token\.create|scim-token\.create|identity\.|instance\.(network|policies)|project\.emergency|access\.denied|export\.)/.test(e.action)) return;
    const s = effectiveAlerts((await getInstance(q))?.securityAlerts);
    if (!s.enabled) return;
    const hit = await match(q, e, s);
    if (!hit || !s.events.includes(hit.event)) return;
    await send(q, e, hit, s, false);
  } catch (err) {
    console.error(JSON.stringify({ level: 'warn', msg: 'Sicherheitswarnung nicht versendet', action: e.action, error: (err as Error).message }));
  }
}

async function send(q: Tx | typeof db, e: AuditEntry, hit: Hit, s: SecurityAlertsSettings, force: boolean) {
  if (!force) {
    const [recent] = await q.select({ n: count() }).from(schema.auditLog).where(and(eq(schema.auditLog.action, 'alert.sent'), eq(schema.auditLog.target, hit.key.slice(0, 200)), gte(schema.auditLog.at, new Date(Date.now() - HOUR))));
    if ((recent?.n ?? 0) > 0) return;
  }
  const people = await admins(q);
  const to = new Map<string, Language>();
  for (const p of people) to.set(p.email.toLowerCase(), (p.language as Language | null) ?? config.defaultLanguage);
  for (const x of s.extraRecipients) if (!to.has(x)) to.set(x, config.defaultLanguage);
  if (!to.size) return;
  const who = e.actorEmail ?? (e.actorId ? (await q.select({ email: schema.user.email }).from(schema.user).where(eq(schema.user.id, e.actorId)))[0]?.email : null) ?? null;
  for (const [address, lang] of to) {
    const title = tr(lang, hit.title, hit.vars);
    await enqueueMail(q, {
      to: address,
      lang,
      subject: tr(lang, 'Sicherheitshinweis: {title}', { title }),
      heading: title,
      lines: [tr(lang, 'Werft hat ein sicherheitsrelevantes Ereignis festgestellt. Prüfe im Audit-Protokoll, ob es erwartet war.')],
      facts: [
        [tr(lang, 'Zeit'), new Date().toLocaleString(lang === 'de' ? 'de-DE' : 'en-GB', { timeZone: config.timeZone ?? 'Europe/Berlin', dateStyle: 'short', timeStyle: 'medium' })],
        [tr(lang, 'Aktion'), e.action],
        ...(who ? [[tr(lang, 'Person'), who] as [string, string]] : []),
        ...(e.target ? [[tr(lang, 'Ziel'), e.target.slice(0, 120)] as [string, string]] : []),
        ...(e.ip ? [[tr(lang, 'Adresse'), e.ip] as [string, string]] : []),
      ],
      button: { label: tr(lang, 'Audit-Protokoll öffnen'), url: `${config.publicUrl}/verwaltung` },
      note: tr(lang, 'Diese Warnungen stellst du in der Administration unter Audit-Protokoll › Sicherheitswarnungen ein.'),
      log: { kind: 'security-alert', actorId: e.actorId ?? null, workspaceId: e.workspaceId ?? null, projectId: e.projectId ?? null, trigger: 'system' },
    });
  }
  await q.insert(schema.auditLog).values({ action: 'alert.sent', actorId: null, workspaceId: e.workspaceId ?? null, projectId: e.projectId ?? null, target: hit.key.slice(0, 200), via: 'system', detail: { event: hit.event, cause: e.action, recipients: to.size } });
}

/* ---------- administration ---------- */

export async function alertsDto(actor: SessionUser): Promise<SecurityAlertsDto> {
  requireInstanceAdmin(actor);
  const row = await getInstance();
  const stored = row?.securityAlerts ?? null;
  return {
    version: row?.version ?? 0,
    settings: effectiveAlerts(stored),
    enabledSource: envEnabled() !== null ? 'environment' : stored ? 'instance' : 'default',
    recipientsSource: envRecipients() ? 'environment' : 'instance',
    admins: (await admins(db)).map((a) => a.email),
    mailConfigured: mailEnabled(),
  };
}

export async function saveAlerts(actor: SessionUser, input: z.infer<typeof securityAlertsInput>): Promise<SecurityAlertsDto> {
  requireInstanceAdmin(actor);
  await runOperation({ scope: 'instance', actorId: actor.id, opId: input.opId, kind: 'instance.security-alerts', request: { settings: input.settings } }, 200, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('werft.instance'))`);
    const row = await getInstance(tx);
    if ((row?.version ?? 0) !== input.expectedVersion) throw versionConflict(await alertsDto(actor));
    await tx.insert(schema.instanceSettings).values({ id: 'instance', name: row?.name ?? config.instanceName, securityAlerts: input.settings, version: 1 }).onConflictDoUpdate({ target: schema.instanceSettings.id, set: { securityAlerts: input.settings, version: sql`${schema.instanceSettings.version} + 1` } });
    return {};
  }, () => ({}));
  return alertsDto(actor);
}

/** „Testwarnung senden“: one alert to all recipients now, without throttling */
export async function testAlert(actor: SessionUser): Promise<{ recipients: number }> {
  requireInstanceAdmin(actor);
  const s = effectiveAlerts((await getInstance())?.securityAlerts);
  const before = (await admins(db)).length + s.extraRecipients.length;
  await db.transaction((tx) => send(tx, { action: 'alert.test', actorId: actor.id, actorEmail: actor.email }, { event: 'sign-in-config', key: `test:${Date.now()}`, title: 'Testwarnung' }, s, true));
  return { recipients: before };
}
