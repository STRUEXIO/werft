import { tr } from '../../platform/i18n/index.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { and, count, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import { NOTIFICATION_KINDS, IMPORTANT_KINDS, resolveNotifyRules, type NotifyOverrides, type DigestMode, type NotifyPrefsDto, type PushMode, type ReminderDto } from '@werft/contracts';
import type { SessionUser } from '../../app/context.js';
import { config } from '../../app/config.js';
import { notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { notifyInbox } from '../../platform/events.js';
import { enqueueJob, kickJobWorker, registerJob } from '../../platform/jobs.js';
import { enqueueMail, mailEnabled } from '../../platform/mail.js';
import { runOperation } from '../../platform/ops.js';
import { accessFor, seesTask } from '../access/service.js';
import { kindText, queuePush, targetUrl, vapidPublicKey } from './push.js';
import { replyAddressFor } from './mailReply.js';
import { visible } from './service.js';
import { defaults, rulesFor } from './preferences.js';
import { isLinkGuestEmail } from '@werft/domain';

const { notifyPref, pushSubscription, reminder, notification, project, projectMember, task, user } = schema;
type Q = Tx | typeof db;

/**
 * Persönliche Benachrichtigungswege (P23, ADR 0026): Einstellungen, Push-Geräte, E-Mail-Zusammenfassung und
 * „Später erinnern“. Alles gehört genau einer Person – kein Ereignis an andere, keine Projektrechte außer beim Lesen
 * der Aufgabe.
 */

/* ---------- Einstellungen ---------- */

export const DEFAULT_DIGEST: DigestMode = 'daily';
export const DEFAULT_PUSH: PushMode = 'all';

async function prefRow(q: Q, userId: string) {
  const [row] = await q.select().from(notifyPref).where(eq(notifyPref.userId, userId));
  return row ?? { userId, digest: DEFAULT_DIGEST, push: DEFAULT_PUSH, lastDigestAt: null, overrides: {}, adminSetAt: null, adminSetBy: null, version: 0 };
}

export async function prefs(q: Q, userId: string, forAdmin = false): Promise<NotifyPrefsDto> {
  const p = await prefRow(q, userId);
  // ADR 0219: Instanz-Admins sehen keine Geräte und keinen Push-Schlüssel der Person
  const devices = forAdmin
    ? []
    : await q
        .select({ id: pushSubscription.id, label: pushSubscription.label, createdAt: pushSubscription.createdAt, lastUsedAt: pushSubscription.lastUsedAt })
        .from(pushSubscription)
        .where(eq(pushSubscription.userId, userId))
        .orderBy(desc(pushSubscription.createdAt));
  const global = await defaults(q);
  const [by] = p.adminSetBy ? await q.select({ name: user.name }).from(user).where(eq(user.id, p.adminSetBy)) : [];
  return {
    defaults: global.rules, overrides: p.overrides, effective: resolveNotifyRules(global.rules, p.overrides),
    digest: p.digest as DigestMode,
    push: p.push as PushMode,
    mailEnabled: canMail(),
    vapidKey: forAdmin ? '' : vapidPublicKey(),
    devices: devices.map((d) => ({ id: d.id, label: d.label, createdAt: d.createdAt.toISOString(), lastUsedAt: d.lastUsedAt?.toISOString() ?? null })),
    adminSet: p.adminSetAt ? { at: p.adminSetAt.toISOString(), by: by?.name ?? null } : null,
    version: p.version,
  };
}

type PrefsInput = { opId: string; expectedVersion: number; patch: { digest?: DigestMode; push?: PushMode; overrides?: NotifyOverrides } };

/** Eigene Einstellungen; `targetId` = ADR 0219: eine Instanz-Admin stellt für eine andere Person ein (Rechte prüft die Route) */
export async function setPrefs(actor: SessionUser, input: PrefsInput, targetId = actor.id) {
  const { opId, ...request } = input;
  const forAdmin = targetId !== actor.id;
  return runOperation<NotifyPrefsDto>({ scope: 'instance', actorId: actor.id, opId, kind: forAdmin ? 'notify.prefs.admin' : 'notify.prefs', request: forAdmin ? { ...request, userId: targetId } : request }, 200, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`notify:${targetId}`}, 0))`);
    if (forAdmin) {
      const [u] = await tx.select({ id: user.id }).from(user).where(eq(user.id, targetId));
      if (!u) throw notFound('Diese Person gibt es nicht.');
    }
    const cur = await prefRow(tx, targetId);
    if (cur.version !== input.expectedVersion) throw versionConflict(await prefs(tx, targetId, forAdmin));
    const overrides = input.patch.overrides ?? { ...cur.overrides };
    if (input.patch.push) for (const kind of NOTIFICATION_KINDS) overrides[kind] = { ...overrides[kind], push: input.patch.push === 'all' || (input.patch.push === 'important' && IMPORTANT_KINDS.includes(kind)) };
    const marker = forAdmin ? { adminSetAt: new Date(), adminSetBy: actor.id } : { adminSetAt: null, adminSetBy: null };
    await tx
      .insert(notifyPref)
      .values({ overrides, userId: targetId, digest: input.patch.digest ?? cur.digest, push: input.patch.push ?? cur.push, ...marker, version: cur.version + 1 })
      .onConflictDoUpdate({ target: notifyPref.userId, set: { ...input.patch, overrides, ...marker, version: cur.version + 1 } });
    return prefs(tx, targetId, forAdmin);
  });
}

/* ---------- Push-Geräte ---------- */

export async function subscribe(actor: SessionUser, input: { opId: string; endpoint: string; keys: { p256dh: string; auth: string }; label: string }) {
  const { opId, ...request } = input;
  return runOperation<NotifyPrefsDto>({ scope: 'instance', actorId: actor.id, opId, kind: 'push.subscribe', request: { label: request.label } }, 200, async (tx) => {
    // Derselbe Endpunkt (Gerät neu angemeldet, anderes Konto im selben Browser) wechselt den Besitzer
    await tx
      .insert(pushSubscription)
      .values({ userId: actor.id, endpoint: input.endpoint, p256dh: input.keys.p256dh, auth: input.keys.auth, label: input.label })
      .onConflictDoUpdate({ target: pushSubscription.endpoint, set: { userId: actor.id, p256dh: input.keys.p256dh, auth: input.keys.auth, label: input.label, createdAt: new Date() } });
    return prefs(tx, actor.id);
  });
}

export async function unsubscribe(actor: SessionUser, input: { opId: string; id?: string; endpoint?: string }) {
  const { opId, ...request } = input;
  return runOperation<NotifyPrefsDto>({ scope: 'instance', actorId: actor.id, opId, kind: 'push.unsubscribe', request: { id: request.id } }, 200, async (tx) => {
    const which = input.id ? eq(pushSubscription.id, input.id) : input.endpoint ? eq(pushSubscription.endpoint, input.endpoint) : sql`false`;
    await tx.delete(pushSubscription).where(and(eq(pushSubscription.userId, actor.id), which));
    return prefs(tx, actor.id);
  });
}

/** Abmelden: Push für diesen Browser endet mit der Sitzung (sonst bekäme das nächste Konto fremde Hinweise) */
export async function forgetEndpoint(userId: string, endpoint: string) {
  await db.delete(pushSubscription).where(and(eq(pushSubscription.userId, userId), eq(pushSubscription.endpoint, endpoint)));
}

/* ---------- E-Mail-Zusammenfassung ---------- */

/** Ab dieser Stunde (Ortszeit der Instanz) geht die Zusammenfassung raus */
export const DIGEST_HOUR = 7;
const MAX_ITEMS = 25;
const canMail = () => mailEnabled() || process.env.WERFT_MAIL_CAPTURE === '1';

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
const sameDay = (a: Date, b: Date) => dayKey(a) === dayKey(b);

/** Ist die Zusammenfassung jetzt fällig? Täglich ab 7 Uhr, wöchentlich montags ab 7 Uhr (nachgeholt nach 8 Tagen) */
export function digestDue(mode: DigestMode, last: Date | null, now: Date): boolean {
  if (mode === 'off' || now.getHours() < DIGEST_HOUR) return false;
  if (last && sameDay(last, now)) return false;
  if (mode === 'daily') return true;
  if (now.getDay() === 1) return true;
  return !!last && now.getTime() - last.getTime() > 8 * 86_400_000;
}

function unsubscribeSig(userId: string) {
  return createHmac('sha256', config.secret).update(`digest-off:${userId}`).digest('base64url');
}
export function unsubscribeUrl(userId: string) {
  return `${config.publicUrl}/api/benachrichtigungen/abbestellen?u=${encodeURIComponent(userId)}&s=${unsubscribeSig(userId)}`;
}
export function checkUnsubscribe(userId: string, sig: string) {
  const want = Buffer.from(unsubscribeSig(userId));
  const got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got);
}

/** Abbestellen ohne Anmeldung (Link aus der Mail) – setzt nur die Zusammenfassung auf „aus“ */
export async function digestOff(userId: string) {
  const [u] = await db.select({ id: user.id }).from(user).where(eq(user.id, userId));
  if (!u) return;
  await db
    .insert(notifyPref)
    .values({ userId, digest: 'off', version: 1 })
    .onConflictDoUpdate({ target: notifyPref.userId, set: { digest: 'off', version: sql`${notifyPref.version} + 1` } });
}

/**
 * Stündlich (und in Tests direkt): Zusammenfassungen verschicken. Je Person in einer eigenen Transaktion mit
 * Zeilensperre – mehrere Instanzen schicken nicht doppelt. Nur ungelesene Hinweise, die die Person noch sehen darf,
 * und nur, was seit der letzten Zusammenfassung dazukam. Ohne Neues keine Mail.
 */
export async function runDigests(now = new Date()): Promise<number> {
  if (!canMail() || now.getHours() < DIGEST_HOUR) return 0;
  // Kandidaten: wer seit einer Woche ungelesene Hinweise hat und die Zusammenfassung nicht abbestellt hat
  const candidates = await db
    .selectDistinct({ userId: notification.userId })
    .from(notification)
    .leftJoin(notifyPref, eq(notifyPref.userId, notification.userId))
    .where(and(isNull(notification.readAt), gt(notification.createdAt, new Date(now.getTime() - 8 * 86_400_000)), sql`coalesce(${notifyPref.digest}, ${DEFAULT_DIGEST}) <> 'off'`));
  let sent = 0;
  for (const { userId } of candidates) {
    sent += await db.transaction(async (tx) => {
      await tx.insert(notifyPref).values({ userId }).onConflictDoNothing();
      const [p] = await tx.select().from(notifyPref).where(eq(notifyPref.userId, userId)).for('update');
      if (!p || !digestDue(p.digest as DigestMode, p.lastDigestAt, now)) return 0;
      const since = p.lastDigestAt ?? new Date(now.getTime() - (p.digest === 'weekly' ? 7 : 1) * 86_400_000);
      const rules = await rulesFor(tx, userId);
      const kinds = NOTIFICATION_KINDS.filter(kind => rules[kind].email === 'digest');
      const where = and(await visible(tx, userId, false), isNull(notification.readAt), isNull(notification.instantMailQueuedAt), gt(notification.createdAt, since), inArray(notification.kind, kinds.length ? kinds : ['none']));
      const items = await tx
        .select({ n: notification, projectName: sql<string>`coalesce(${project.name}, ${schema.workspace.name})`, actorName: user.name })
        .from(notification)
        .leftJoin(project, eq(project.id, notification.projectId))
        .innerJoin(schema.workspace, eq(schema.workspace.id, notification.workspaceId))
        .leftJoin(user, eq(user.id, notification.actorId))
        .where(where)
        .orderBy(desc(notification.createdAt))
        .limit(MAX_ITEMS);
      await tx.update(notifyPref).set({ lastDigestAt: now }).where(eq(notifyPref.userId, userId));
      if (!items.length) return 0;
      const [total] = await tx.select({ n: count() }).from(notification).where(where);
      const [me] = await tx.select({ name: user.name, email: user.email, language: user.language }).from(user).where(eq(user.id, userId));
      if (!me || isLinkGuestEmail(me.email)) return 0;
      const n = total?.n ?? items.length;
      const weekly = p.digest === 'weekly';
      const lang = me.language ?? config.defaultLanguage;
      await enqueueMail(tx, {
        to: me.email,
        lang,
        log: { kind: 'digest' },
        subject: `${config.instanceName}: ${n === 1 ? tr(lang, 'ein neuer Hinweis') : tr(lang, '{n} neue Hinweise', { n })}`,
        lines: [tr(lang, 'Hallo {name},', { name: me.name }), tr(lang, weekly ? 'das ist in der letzten Woche für dich passiert:' : 'das ist seit gestern für dich passiert:')],
        // ADR 0217: mit Auszug, damit die Zusammenfassung ohne Wechsel ins System informiert; ADR 0220: je Hinweis „Antworten“
        items: await Promise.all(items.map(async (r) => {
          const address = await replyAddressFor(tx, r.n);
          return {
            text: `${r.projectName}: ${kindText(r.n.kind, r.actorName, lang)} – „${r.n.title}“${r.n.excerpt ? `: ${r.n.excerpt}` : ''}`,
            url: `${config.publicUrl}${targetUrl(r.n)}`,
            ...(address ? { reply: `mailto:${address}?subject=${encodeURIComponent(`Re: ${r.n.title}`.slice(0, 150))}` } : {}),
          };
        })),
        note: [
          ...(n > items.length ? [tr(lang, '… und {n} weitere.', { n: n - items.length })] : []),
          tr(lang, weekly ? 'Du bekommst diese Zusammenfassung wöchentlich. Ändern kannst du das im Eingang unter „Benachrichtigungen einstellen“.' : 'Du bekommst diese Zusammenfassung täglich. Ändern kannst du das im Eingang unter „Benachrichtigungen einstellen“.'),
        ].join(' '),
        button: { label: tr(lang, 'Im Eingang ansehen'), url: `${config.publicUrl}/?eingang=1` },
        unsubscribe: unsubscribeUrl(userId),
      });
      return 1;
    });
  }
  return sent;
}

/* ---------- Später erinnern ---------- */

export async function reminderOf(q: Q, taskId: string, userId: string): Promise<ReminderDto | null> {
  const [r] = await q
    .select()
    .from(reminder)
    .where(and(eq(reminder.taskId, taskId), eq(reminder.userId, userId), isNull(reminder.doneAt)));
  return r ? { id: r.id, taskId: r.taskId, remindAt: r.remindAt.toISOString() } : null;
}

export async function setReminder(actor: SessionUser, ctx: { workspaceId: string; projectId: string }, taskId: string, input: { opId: string; at: string | null }) {
  const { opId, ...request } = input;
  const at = input.at ? new Date(input.at) : null;
  if (at && at.getTime() < Date.now() - 60_000) throw unprocessable('Die Erinnerung muss in der Zukunft liegen.');
  if (at && at.getTime() > Date.now() + 2 * 365 * 86_400_000) throw unprocessable('Höchstens zwei Jahre im Voraus.');
  return runOperation<ReminderDto | null>({ scope: ctx.workspaceId, actorId: actor.id, opId, kind: 'task.reminder', request: { taskId, ...request } }, 200, async (tx) => {
    await tx.delete(reminder).where(and(eq(reminder.taskId, taskId), eq(reminder.userId, actor.id), isNull(reminder.doneAt)));
    if (!at) return null;
    const [r] = await tx.insert(reminder).values({ workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId, userId: actor.id, remindAt: at }).returning();
    await enqueueJob(tx, 'reminder', { id: r!.id }, { runAt: at, maxAttempts: 3 });
    queueMicrotask(kickJobWorker);
    return { id: r!.id, taskId, remindAt: at.toISOString() };
  });
}

/**
 * Auftrag „reminder“ zur Erinnerungszeit: Hinweis „Erinnerung“ in den eigenen Eingang (und per Push). Gelöscht oder
 * verschoben (neue Zeile) → nichts tun. Wer die Aufgabe nicht mehr sieht, bekommt nichts.
 */
registerJob('reminder', async (payload) => {
  const { id } = payload as { id: string };
  await db.transaction(async (tx) => {
    const [r] = await tx
      .select()
      .from(reminder)
      .where(and(eq(reminder.id, id), isNull(reminder.doneAt)))
      .for('update');
    if (!r) return;
    await tx.update(reminder).set({ doneAt: new Date() }).where(eq(reminder.id, id));
    const [t] = await tx.select({ title: task.title, areaId: task.areaId, archivedAt: task.archivedAt }).from(task).where(eq(task.id, r.taskId));
    const [m] = await tx
      .select({ role: projectMember.role })
      .from(projectMember)
      .where(and(eq(projectMember.projectId, r.projectId), eq(projectMember.userId, r.userId)));
    if (!t || t.archivedAt || !m) return;
    const access = await accessFor(tx, r.projectId, r.userId, m.role);
    if (!seesTask(access, { id: r.taskId, areaId: t.areaId })) return;
    const rule = (await rulesFor(tx, r.userId)).reminder;
    const [n] = await tx
      .insert(notification)
      .values({ inbox: rule.inbox, workspaceId: r.workspaceId, projectId: r.projectId, userId: r.userId, taskId: r.taskId, kind: 'reminder', actorId: null, title: t.title.slice(0, 500) })
      .returning({ id: notification.id });
    await notifyInbox(tx, r.userId);
    await queuePush(tx, [n!.id], [r.userId]);
  });
});
