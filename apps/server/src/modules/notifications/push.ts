import { Agent } from 'node:https';
import { checkTarget, safeLookup } from '../../platform/fetchPublic.js';
import { createECDH, createHash } from 'node:crypto';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import webpush from 'web-push';
import { IMPORTANT_KINDS, type NotificationKind, type PushMode } from '@werft/contracts';
import { config } from '../../app/config.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { enqueueJob, kickJobWorker, registerJob } from '../../platform/jobs.js';
import { visible } from './service.js';
import { rulesFor } from './preferences.js';
import { isLinkGuestEmail } from '@werft/domain';
import { enqueueMail, mailEnabled } from '../../platform/mail.js';
import { replyAddressFor, replyHint, replyMarker, replyTargetOf } from './mailReply.js';
import { tr, trs, type Language } from '../../platform/i18n/index.js';

const { pushSubscription, notification, project, user } = schema;

/**
 * Web Push (P23), ADR 0026. The VAPID-Keys are made of `WERFT_SECRET` Derived: nothing to save, nothing to set
 * up, and they remain the same over restarts (otherwise all subscriptions would be invalid). If you change the
 * secret, you have to turn on Push on the devices – as in the sessions. * Content of a push message: only title
 * of the task/page, type and project name – no comment text. The message is encrypted via the push service of
 * the browser (Google, Mozilla, Apple), which cannot read the content.
 */
function vapid() {
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(createHash('sha256').update(`werft-vapid:${config.secret}`).digest());
  return { publicKey: ecdh.getPublicKey().toString('base64url'), privateKey: ecdh.getPrivateKey().toString('base64url') };
}
let keys: ReturnType<typeof vapid> | undefined;
export const vapidPublicKey = () => (keys ??= vapid()).publicKey;

function subject(): string {
  const from = config.smtp?.from?.match(/[^<\s]+@[^>\s]+/)?.[0];
  if (from) return `mailto:${from}`;
  return config.publicUrl.startsWith('https://') ? config.publicUrl : 'mailto:werft@localhost';
}

export interface PushMessage {
  title: string;
  body: string;
  url: string;
  tag: string;
}
/** For tests: Cut delivered push messages instead of sending */
export const sentPushes: { endpoint: string; message: PushMessage }[] = [];

/** After `notify()`: row push for the new information – only if someone has logged in a device at all */
export async function queuePush(tx: Tx, ids: string[], userIds: string[]) {
  if (!ids.length) return;
  if (mailEnabled() || process.env.WERFT_MAIL_CAPTURE === '1') await enqueueJob(tx, 'notification.mail', { ids }, { maxAttempts: 3 });
  queueMicrotask(kickJobWorker);
  const [any] = await tx.select({ id: pushSubscription.id }).from(pushSubscription).where(inArray(pushSubscription.userId, userIds)).limit(1);
  if (!any) return;
  await enqueueJob(tx, 'push', { ids }, { maxAttempts: 3 });
  queueMicrotask(kickJobWorker);
}

export function wantsPush(mode: PushMode, kind: NotificationKind) {
  return mode === 'all' || (mode === 'important' && IMPORTANT_KINDS.includes(kind));
}

const KIND_TEXT: Record<NotificationKind, string> = {
  member_joined: trs('{actor} hat eine Einladung angenommen'),
  chat: trs('{actor} hat eine Chatnachricht gesendet'),
  mention: trs('{actor} hat dich erwähnt'),
  comment: trs('{actor} hat kommentiert'),
  assigned: trs('{actor} hat dir eine Aufgabe zugewiesen'),
  completed: trs('{actor} hat erledigt'),
  emergency: trs('{actor} hat den Notfallzugriff genutzt'),
  topic: trs('{actor} hat ein Thema eröffnet'),
  reply: trs('{actor} hat geantwortet'),
  reminder: trs('Erinnerung'),
  unblocked: trs('Kann jetzt beginnen'),
  approval: trs('{actor} bittet dich um Abnahme'),
  approved: trs('{actor} hat abgenommen'),
  changes: trs('{actor} bittet um Änderungen'),
  intake: trs('Neuer Vorgang im Eingang'),
  agent_review: trs('Agentenergebnis bereit zur Prüfung'),
  agent_failed: trs('Agentenlauf fehlgeschlagen'),
  automation: trs('Erinnerung aus einer Projektregel'),
  intake_assigned: trs('{actor} hat dir einen Vorgang im Eingang übertragen'),
  decision: trs('{actor} bittet dich um eine Entscheidung'),
  decided: trs('{actor} hat entschieden'),
  shift: trs('{actor} hat dich für einen Einsatz eingeteilt'),
  event: trs('{actor} hat dich zu einem Termin eingeladen'),
  poll: trs('Abstimmung endet bald – du hast noch nicht abgestimmt'),
  quota: trs('Stundenkontingent: Grenze erreicht'),
};
export const kindText = (kind: string, actor: string | null, lang: Language = config.defaultLanguage) =>
  tr(lang, KIND_TEXT[kind as NotificationKind] ?? KIND_TEXT.comment, { actor: actor ?? tr(lang, 'Jemand') });

/** ADR 0217: Type of content for the mail (“task”...) */
export function whereText(n: { taskId: string | null; pageId: string | null; topicId: string | null; messageId: string | null; fileId?: string | null; intakeId?: string | null; decisionId?: string | null; shiftId?: string | null; eventId?: string | null; journalId?: string | null; conversationId?: string | null; pollId?: string | null }, lang: Language = config.defaultLanguage) {
  if (n.conversationId) return tr(lang, 'Chat');
  if (n.pollId) return tr(lang, 'Abstimmung');
  if (n.journalId) return tr(lang, 'Journaleintrag');
  if (n.shiftId) return tr(lang, 'Einsatz');
  if (n.eventId) return tr(lang, 'Termin');
  if (n.decisionId) return tr(lang, 'Entscheidung');
  if (n.intakeId) return tr(lang, 'Vorgang');
  if (n.fileId) return tr(lang, 'Datei');
  if (n.topicId) return tr(lang, 'Thema');
  if (n.messageId) return tr(lang, 'Projektchat');
  if (n.pageId) return tr(lang, 'Notiz');
  if (n.taskId) return tr(lang, 'Aufgabe');
  return '';
}

/** Destination in the browser (as the input opens it) */
export function targetUrl(n: { projectId: string | null; targetPath?: string | null; taskId: string | null; pageId: string | null; topicId: string | null; messageId: string | null; fileId?: string | null; intakeId?: string | null; decisionId?: string | null; shiftId?: string | null; eventId?: string | null; journalId?: string | null; pollId?: string | null }) {
  if (n.targetPath) return n.targetPath;
  if (n.pollId) return `/p/${n.projectId}/abstimmungen?abstimmung=${n.pollId}`;
  if (n.shiftId) return `/p/${n.projectId}/einsaetze?einsatz=${n.shiftId}`;
  if (n.journalId) return `/p/${n.projectId}/journal?eintrag=${n.journalId}`;
  if (n.eventId) return `/p/${n.projectId}/termine?termin=${n.eventId}`;
  if (n.decisionId) return `/p/${n.projectId}/freigaben?entscheidung=${n.decisionId}`;
  if (n.intakeId) return `/p/${n.projectId}/eingang?vorgang=${n.intakeId}`;
  if (n.fileId) return `/p/${n.projectId}/dateien?datei=${n.fileId}`;
  if (n.topicId) return `/p/${n.projectId}/gespraeche?thema=${n.topicId}`;
  if (n.messageId) return `/p/${n.projectId}/gespraeche?ansicht=chat&nachricht=${n.messageId}`;
  if (n.pageId) return `/p/${n.projectId}/notizen?seite=${n.pageId}`;
  return n.taskId ? `/p/${n.projectId}?aufgabe=${n.taskId}` : `/p/${n.projectId}`;
}

async function send(sub: { id: string; endpoint: string; p256dh: string; auth: string }, message: PushMessage, test = false) {
  if (process.env.WERFT_PUSH_CAPTURE === '1') {
    sentPushes.push({ endpoint: sub.endpoint, message });
    return true;
  }
  const target = checkTarget(sub.endpoint);
  const k = (keys ??= vapid());
  try {
    await webpush.sendNotification({ endpoint: target.href, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(message), {
      agent: new Agent({ lookup: safeLookup }),
      timeout: 10000,
      TTL: test ? 60 : 24 * 3600,
      urgency: 'normal',
      topic: message.tag.slice(0, 32).replace(/[^A-Za-z0-9_-]/g, ''),
      vapidDetails: { subject: subject(), publicKey: k.publicKey, privateKey: k.privateKey },
    });
    await db.update(pushSubscription).set({ lastUsedAt: new Date() }).where(eq(pushSubscription.id, sub.id));
    return true;
  } catch (e) {
    const status = (e as { statusCode?: number }).statusCode;
    // Subscription expired or logged out: Forgot device, no re-try
    if (status === 404 || status === 410) {
      await db.delete(pushSubscription).where(eq(pushSubscription.id, sub.id));
      return false;
    }
    throw e;
  }
}

export async function testPush(userId: string, endpoint: string, lang: Language) {
  const [sub] = await db.select().from(pushSubscription).where(and(
    eq(pushSubscription.userId, userId), eq(pushSubscription.endpoint, endpoint),
  ));
  if (!sub) return 'missing';
  try {
    const accepted = await send(sub, {
      title: 'Werft',
      body: lang === 'de' ? 'Test erfolgreich. Dieses Gerät empfängt Push-Nachrichten.' : 'Test successful. This device receives push notifications.',
      url: '/?eingang=1', tag: 'werft-test',
    }, true);
    return accepted ? 'accepted' : 'missing';
  } catch {
    return 'failed';
  }
}

/**
 * Task "push": loading notes that are still unread; checking the level per person and sending them to all
 * devices; current source rights and personal channel selection are checked again immediately before sending.
 */
registerJob('push', async (payload) => {
  const { ids } = payload as { ids: string[] };
  const rows = await db
    .select({ n: notification, projectName: sql<string>`coalesce(${project.name}, ${schema.workspace.name})`, actorName: user.name })
    .from(notification)
    .leftJoin(project, eq(project.id, notification.projectId))
    .innerJoin(schema.workspace, eq(schema.workspace.id, notification.workspaceId))
    .leftJoin(user, eq(user.id, notification.actorId))
    .where(and(inArray(notification.id, ids), isNull(notification.readAt)));
  for (const r of rows) {
    if (!(await rulesFor(db, r.n.userId))[r.n.kind as NotificationKind]?.push) continue;
    if (!(await canDeliver(r.n.id, r.n.userId))) continue;
    if (r.n.conversationId) {
      const [profile] = await db.select().from(schema.chatProfile).where(eq(schema.chatProfile.userId, r.n.userId));
      const [member] = await db.select().from(schema.conversationMember).where(and(eq(schema.conversationMember.workspaceId, r.n.workspaceId), eq(schema.conversationMember.conversationId, r.n.conversationId), eq(schema.conversationMember.userId, r.n.userId)));
      if (profile?.status === 'busy' || member?.muted) continue;
    }
    const subs = await db.select().from(pushSubscription).where(eq(pushSubscription.userId, r.n.userId));
    const [recipient] = await db.select({ language: user.language }).from(user).where(eq(user.id, r.n.userId));
    const lang = recipient?.language ?? config.defaultLanguage;
    const message: PushMessage = {
      title: kindText(r.n.kind, r.actorName, lang),
      body: tr(lang, '„{title}“ · {source}', { title: r.n.title, source: r.projectName }),
      url: targetUrl(r.n),
      tag: r.n.id,
    };
    // Mistakes of individual devices do not allow others to block
    const failed = (await Promise.allSettled(subs.map((s) => send(s, message)))).filter((x) => x.status === 'rejected');
    if (failed.length === subs.length && failed.length) throw (failed[0] as PromiseRejectedResult).reason;
  }
});

/** Re-source/area verification immediately prior to external shipment. */
async function canDeliver(id: string, userId: string) {
  const [row] = await db.select({ id: notification.id }).from(notification).where(and(eq(notification.id, id), await visible(db, userId, false)));
  return !!row;
}

export async function canDeliverInstant(id: string): Promise<boolean> {
  const [n] = await db.select().from(notification).where(eq(notification.id, id));
  return !!n && !n.readAt && (await rulesFor(db, n.userId))[n.kind as NotificationKind]?.email === 'instant' && await canDeliver(id, n.userId);
}

registerJob('notification.mail', async payload => {
  const { ids } = payload as { ids: string[] };
  for (const id of ids) await db.transaction(async tx => {
    const [n] = await tx.select().from(notification).where(eq(notification.id, id)).for('update');
    if (!n || n.instantMailQueuedAt || n.readAt) return;
    if (!(await canDeliverInstant(id))) return;
    const [me] = await tx.select().from(user).where(eq(user.id, n.userId));
    const [actor] = n.actorId ? await tx.select({ name: user.name }).from(user).where(eq(user.id, n.actorId)) : [];
    const [source] = n.projectId ? await tx.select({ name: project.name }).from(project).where(eq(project.id, n.projectId)) : await tx.select({ name: schema.workspace.name }).from(schema.workspace).where(eq(schema.workspace.id, n.workspaceId));
    if (!me || !source || isLinkGuestEmail(me.email)) return;
    // ADR 0217: everything important is in the mail – full content, details, file names; design of the project
    const lang = me.language ?? config.defaultLanguage;
    const what = kindText(n.kind, actor?.name ?? null, lang);
    const where = whereText(n, lang);
    const quote = n.detail?.text || n.excerpt || undefined;
    // ADR 0218: reply directly – as a comment, reply in the topic or chat message
    const replyTo = await replyAddressFor(tx, n);
    await enqueueMail(tx, {
      notificationId: id, to: me.email, lang,
      log: { kind: 'notification', workspaceId: n.workspaceId, projectId: n.projectId, actorId: n.actorId ?? null },
      subject: `${what}: ${n.title} · ${source.name}`.slice(0, 200),
      lines: [tr(lang, 'Hallo {name},', { name: me.name }), tr(lang, '{what} – {where}„{title}“ · {source}', { what, where: where ? `${where} ` : '', title: n.title, source: source.name })],
      ...(quote ? { quote } : {}),
      ...(n.detail?.facts?.length ? { facts: n.detail.facts } : {}),
      ...(n.detail?.files?.length ? { files: n.detail.files } : {}),
      button: { label: tr(lang, 'In Werft öffnen'), url: `${config.publicUrl}${targetUrl(n)}` },
      note: `${replyTo ? `${replyHint(replyTargetKind(n), lang)} ` : ''}${tr(lang, 'Deine Benachrichtigungskanäle kannst du im Profil oder über die Glocke einstellen.')}`,
      ...(replyTo ? { replyTo, replyMarker: replyMarker(lang) } : {}),
      brand: { projectId: n.projectId, workspaceId: n.workspaceId, name: source.name },
    });
    await tx.update(notification).set({ instantMailQueuedAt: new Date() }).where(eq(notification.id, id));
  });
});

const replyTargetKind = (n: Parameters<typeof replyTargetOf>[0]) => replyTargetOf(n)?.kind ?? 'task';
