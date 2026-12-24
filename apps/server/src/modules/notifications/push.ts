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
 * Web Push (P23, ADR 0026). Die VAPID-Schlüssel werden aus `WERFT_SECRET` abgeleitet: nichts zu speichern, nichts
 * einzurichten, und sie bleiben über Neustarts gleich (sonst wären alle Abos ungültig). Wer das Geheimnis wechselt,
 * muss Push auf den Geräten neu einschalten – wie bei den Sitzungen.
 *
 * Inhalt einer Push-Nachricht: nur Titel der Aufgabe/Seite, Art und Projektname – kein Kommentartext. Die Nachricht
 * läuft verschlüsselt über den Push-Dienst des Browsers (Google, Mozilla, Apple), der den Inhalt nicht lesen kann.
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
/** Für Tests: zugestellte Push-Nachrichten mitschneiden statt zu senden */
export const sentPushes: { endpoint: string; message: PushMessage }[] = [];

/** Nach `notify()`: Push für die neuen Hinweise einreihen – nur, wenn überhaupt jemand ein Gerät angemeldet hat */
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

/** ADR 0217: Art des Inhalts für die Mail („Aufgabe „…““) */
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

/** Ziel im Browser (wie der Eingang es öffnet) */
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

async function send(sub: { id: string; endpoint: string; p256dh: string; auth: string }, message: PushMessage) {
  if (process.env.WERFT_PUSH_CAPTURE === '1') {
    sentPushes.push({ endpoint: sub.endpoint, message });
    return;
  }
  const k = (keys ??= vapid());
  try {
    await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(message), {
      TTL: 24 * 3600,
      urgency: 'normal',
      topic: message.tag.slice(0, 32).replace(/[^A-Za-z0-9_-]/g, ''),
      vapidDetails: { subject: subject(), publicKey: k.publicKey, privateKey: k.privateKey },
    });
    await db.update(pushSubscription).set({ lastUsedAt: new Date() }).where(eq(pushSubscription.id, sub.id));
  } catch (e) {
    const status = (e as { statusCode?: number }).statusCode;
    // Abo abgelaufen oder abgemeldet: Gerät vergessen, kein erneuter Versuch
    if (status === 404 || status === 410) {
      await db.delete(pushSubscription).where(eq(pushSubscription.id, sub.id));
      return;
    }
    throw e;
  }
}

/**
 * Auftrag „push“: Hinweise laden, die noch ungelesen sind; je Person Stufe prüfen und an alle Geräte senden.
 * Aktuelle Quellenrechte und persönliche Kanalwahl werden unmittelbar vor dem Senden erneut geprüft.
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
    // Fehler einzelner Geräte nicht die anderen blockieren lassen
    const failed = (await Promise.allSettled(subs.map((s) => send(s, message)))).filter((x) => x.status === 'rejected');
    if (failed.length === subs.length && failed.length) throw (failed[0] as PromiseRejectedResult).reason;
  }
});

/** Erneute Quellen-/Bereichsprüfung unmittelbar vor einem externen Versand. */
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
    // ADR 0217: alles Wichtige steht in der Mail – voller Inhalt, Angaben, Dateinamen; Gestaltung des Projekts
    const lang = me.language ?? config.defaultLanguage;
    const what = kindText(n.kind, actor?.name ?? null, lang);
    const where = whereText(n, lang);
    const quote = n.detail?.text || n.excerpt || undefined;
    // ADR 0218: direkt antworten – als Kommentar, Antwort im Thema oder Chatnachricht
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
