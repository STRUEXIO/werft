import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { and, eq, lt } from 'drizzle-orm';
import type { ParsedMail } from 'mailparser';
import { config } from '../../app/config.js';
import { AppError, notFound } from '../../app/errors.js';
import type { SessionUser } from '../../app/context.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { enqueueMail } from '../../platform/mail.js';
import { runOperation } from '../../platform/ops.js';
import { requestContext } from '../../platform/request.js';
import { requireEntity, requireProject } from '../projects/policy.js';
import * as files from '../../platform/files.js';
import { guestMay } from '../access/guests.js';
import type { GuestAccess } from '@werft/domain';
import { cleanName } from '../attachments/service.js';
import { tr, translate, trs, type Language } from '../../platform/i18n/index.js';

/**
 * ADR 0218: Auf eine Benachrichtigungs-Mail antworten. Die Antwortadresse trägt ein Einmal-Geheimnis je Mail
 * (`<lokal>+r<24 hex>@…`); die Antwort wird – nach denselben Rechten wie in der App – als Kommentar an der Aufgabe,
 * als Antwort im Thema oder als Nachricht im Projektchat angelegt. Zitierter Verlauf und Signatur fallen weg.
 */

const { mailReply, notification, user } = schema;
const VALID_DAYS = 60;
const MAX_TEXT = 10_000;

/** Markierung oben in jeder beantwortbaren Mail: alles darunter ist Zitat */
export const REPLY_MARKER = trs('–– Bitte oberhalb dieser Zeile antworten ––');
/** ADR 0244: marker in the recipient's language; parsing accepts every language */
export const replyMarker = (lang: Language) => tr(lang, REPLY_MARKER);

export const isReplyToken = (token: string) => /^r[0-9a-f]{24}$/.test(token);

export type ReplyKind = 'task' | 'topic' | 'chat' | 'page' | 'file' | 'journal';
type Target = { kind: ReplyKind; targetId: string | null; threadId?: string | null };
type N = typeof notification.$inferSelect;
const CONVERSATION_KINDS = new Set(['comment', 'mention', 'reply']);

/**
 * Worauf lässt sich mit einer Antwort reagieren? Aufgabe, Thema, Projektchat; ADR 0220: Notiz (Kommentarfaden),
 * Datei (Rückmeldung) und Journaleintrag – dort nur bei Kommentaren und Erwähnungen. Private Chats nie.
 */
export function replyTargetOf(n: Pick<N, 'projectId' | 'conversationId' | 'journalId' | 'shiftId' | 'pollId' | 'eventId' | 'decisionId' | 'intakeId' | 'fileId' | 'pageId' | 'topicId' | 'messageId' | 'taskId' | 'targetPath' | 'kind' | 'threadId'>): Target | null {
  if (!n.projectId || n.conversationId || n.shiftId || n.pollId || n.eventId || n.decisionId || n.intakeId || n.targetPath) return null;
  const talk = CONVERSATION_KINDS.has(n.kind);
  if (n.journalId) return talk ? { kind: 'journal', targetId: n.journalId } : null;
  if (n.fileId) return talk && n.threadId ? { kind: 'file', targetId: n.fileId, threadId: n.threadId } : null;
  if (n.pageId) return talk ? { kind: 'page', targetId: n.pageId, threadId: n.threadId ?? null } : null;
  if (n.topicId) return { kind: 'topic', targetId: n.topicId };
  if (n.messageId) return { kind: 'chat', targetId: null };
  if (n.taskId) return { kind: 'task', targetId: n.taskId };
  return null;
}

/** Antwortadresse für eine Benachrichtigung anlegen – nur mit eingerichtetem Postfach und passendem Ziel */
export async function replyAddressFor(tx: Tx, n: N): Promise<string | null> {
  if (!config.imap) return null;
  const target = replyTargetOf(n);
  if (!target) return null;
  const token = `r${randomBytes(12).toString('hex')}`;
  await tx.delete(mailReply).where(and(eq(mailReply.userId, n.userId), lt(mailReply.expiresAt, new Date())));
  await tx.insert(mailReply).values({ token, userId: n.userId, workspaceId: n.workspaceId, projectId: n.projectId!, kind: target.kind, targetId: target.targetId, threadId: target.threadId ?? null, notificationId: n.id, expiresAt: new Date(Date.now() + VALID_DAYS * 86_400_000) });
  const [local, domain] = config.imap.address.split('@');
  return `${local}+${token}@${domain}`;
}

/** Hinweistext je Ziel (Mail-Fuß) */
export const REPLY_HINT_DE: Record<ReplyKind, string> = {
  task: trs('Antworte einfach auf diese Mail – deine Antwort erscheint als Kommentar an der Aufgabe.'),
  topic: trs('Antworte einfach auf diese Mail – deine Antwort erscheint im Thema.'),
  chat: trs('Antworte einfach auf diese Mail – deine Antwort erscheint im Projektchat.'),
  page: trs('Antworte einfach auf diese Mail – deine Antwort erscheint als Kommentar an der Notiz.'),
  file: trs('Antworte einfach auf diese Mail – deine Antwort erscheint als Antwort auf die Rückmeldung.'),
  journal: trs('Antworte einfach auf diese Mail – deine Antwort erscheint als Kommentar am Journaleintrag.'),
};
/** Reply hint in the recipient's language */
export const replyHint = (kind: ReplyKind, lang: Language) => tr(lang, REPLY_HINT_DE[kind]);

/**
 * Antworttext ohne Zitat, Kopfzeilen der Mailprogramme („Am … schrieb …“, „-----Ursprüngliche Nachricht-----“,
 * Outlook-Kopfblock), Signatur („-- “) und „Gesendet von meinem …“.
 */
export function replyText(raw: string): string {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  let end = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!.trim();
    const next = (lines[i + 1] ?? '').trim();
    const header = (re: RegExp) => [1, 2, 3, 4].some((k) => re.test((lines[i + k] ?? '').trim()));
    if (
      l.startsWith('>') ||
      l.includes(REPLY_MARKER) || /oberhalb dieser zeile antworten|reply above this line/i.test(l) ||
      /^-{2,}\s*(original|ursprüngliche|weitergeleitete|forwarded)\s+(message|nachricht)/i.test(l) ||
      /^_{8,}$/.test(l) ||
      /^-- ?$/.test(lines[i]!) ||
      /^(gesendet (von|mit) |sent from |von meinem .* gesendet)/i.test(l) ||
      (/^(am|on)\s.+/i.test(l) && (/(schrieb|wrote)\b.*:?$/i.test(l) || /(schrieb|wrote)\b.*:?$/i.test(next))) ||
      /^.{0,200}\s(schrieb|wrote)\s?.{0,200}:$/i.test(l) && (next.startsWith('>') || !next) ||
      (/^(von|from):\s/i.test(l) && header(/^(gesendet|sent|datum|date|an|to|betreff|subject):\s/i))
    ) {
      end = i;
      break;
    }
  }
  return lines.slice(0, end).join('\n').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_TEXT);
}

export type ReplyResult = 'reply' | 'reply_rejected';

/** Hinweis an die Person (nur an ihre hinterlegte Adresse, nie an den Absender der Mail) */
async function tellRejected(u: { email: string; name: string; language?: Language | null }, workspaceId: string, why: string) {
  const lang = u.language ?? config.defaultLanguage;
  await db.transaction((tx) =>
    enqueueMail(tx, {
      to: u.email,
      log: { kind: 'reply-rejected', workspaceId },
      lang,
      subject: tr(lang, 'Deine Antwort per Mail wurde nicht übernommen'),
      lines: [tr(lang, 'Hallo {name},', { name: u.name }), translate(why, lang), tr(lang, 'Bitte antworte direkt in Werft.')],
      button: { label: tr(lang, 'Werft öffnen'), url: config.publicUrl },
      brand: { workspaceId },
    }),
  );
}

/** Eine Antwort-Mail verarbeiten. Fremde Absender und unbekannte Tokens erfahren nichts. */
export async function ingestReply(token: string, m: ParsedMail, mailId: string, from: string): Promise<ReplyResult> {
  const [r] = await db.select().from(mailReply).where(eq(mailReply.token, token));
  if (!r) return 'reply_rejected';
  const [u] = await db.select().from(user).where(eq(user.id, r.userId));
  // Nur die Person, an die die Mail ging – andere Absender (weitergeleitet, gefälscht) werden still verworfen
  if (!u || u.email.toLowerCase() !== from) return 'reply_rejected';
  if (r.expiresAt < new Date()) {
    await tellRejected(u, r.workspaceId, trs(`Die Mail, auf die du geantwortet hast, ist älter als ${VALID_DAYS} Tage. Antworten darauf sind nicht mehr möglich.`));
    return 'reply_rejected';
  }
  const text = replyText(m.text ?? '');
  const mailFiles = attachmentsOf(m);
  if (!text && !mailFiles.ok.length) return 'reply_rejected';
  const actor: SessionUser = { id: u.id, name: u.name, email: u.email, isInstanceAdmin: u.isInstanceAdmin };
  const hash = createHash('sha256').update(`${token}:${mailId}`).digest('hex');
  const opId = `mail-${hash.slice(0, 40)}`;
  // deterministische ID: dieselbe Mail ergibt denselben Beitrag (Wiederholung = keine Dublette)
  const id = uuidFrom(hash);
  // Dateien vor der Transaktion ablegen; bei Fehler oder Wiederholung wieder entfernen
  const stored: Stored[] = [];
  for (const f of mailFiles.ok) {
    const fid = randomUUID();
    const key = `${r.workspaceId}/${fid}`;
    const res = await files.storeBuffer(f.content, key);
    stored.push({ id: fid, name: f.name, mime: f.mime, size: res.size, sha256: res.sha256, storageKey: key });
  }
  const skipped = [...mailFiles.skipped];
  // Rechte wie bei der entsprechenden Anfrage in der App (Gast-Stufen werden am Pfad geprüft)
  const asRequest = <T>(path: string, fn: () => Promise<T>) => requestContext.run({ method: 'POST', path }, fn);
  const may = (role: string, access: { guest?: GuestAccess; stage?: GuestAccess }, path: string) => {
    const level = role === 'guest' ? (access.guest ?? 'view') : access.stage;
    return !level || guestMay(level, 'POST', path);
  };
  const note = (lines: string[]) => [text, ...lines].filter(Boolean).join('\n\n').slice(0, MAX_TEXT);
  const skippedLine = () => (skipped.length ? [`(Nicht übernommen: ${skipped.join(', ')})`] : []);
  const t = r.targetId;
  let used: Stored[] = [];
  let replayed = false;
  try {
    if (r.kind === 'task' && t) {
      await asRequest(`/api/tasks/${t}/comments`, async () => {
        const { project, role, access } = await requireEntity(actor, 'task', t);
        const ctx = { actor, workspaceId: project.workspaceId, projectId: project.id, role, access };
        used = may(role, access, `/api/tasks/${t}/attachments`) ? stored : [];
        if (!used.length) skipped.push(...stored.map((f) => f.name));
        const body = note([...(used.length ? [`Angehängt: ${used.map((f) => f.name).join(', ')}`] : []), ...skippedLine()]);
        const { insertComment } = await import('../comments/service.js');
        const { insertStored } = await import('../attachments/service.js');
        const { getTaskRow } = await import('../tasks/repository.js');
        replayed = (await runOperation({ scope: ctx.workspaceId, actorId: actor.id, opId, kind: 'comment.create', request: { taskId: t, body, via: 'mail' } }, 201, async (tx) => {
          const task = await getTaskRow(tx, ctx.projectId, t, true);
          if (task) for (const f of used) await insertStored(tx, ctx, opId, { id: task.id, title: task.title }, f);
          return insertComment(tx, ctx, opId, t, { body });
        })).replayed;
      });
    } else if (r.kind === 'topic' && t) {
      await asRequest(`/api/topics/${t}/posts`, async () => {
        const { project, role, access } = await requireEntity(actor, 'topic', t);
        const ctx = { actor, workspaceId: project.workspaceId, projectId: project.id, role, access };
        used = stored.slice(0, 30);
        skipped.push(...stored.slice(30).map((f) => f.name));
        const body = note(skippedLine());
        const { insertPost } = await import('../talk/service.js');
        const { insertStoredDraft } = await import('../talk/attachments.js');
        replayed = (await runOperation({ scope: ctx.workspaceId, actorId: actor.id, opId, kind: 'talk.post.create', request: { topicId: t, id, body, via: 'mail' } }, 201, async (tx) => {
          const attachmentIds = [];
          for (const f of used) attachmentIds.push(await insertStoredDraft(tx, ctx, f));
          return insertPost(tx, ctx, opId, t, { id, body, attachmentIds });
        })).replayed;
      });
    } else if (r.kind === 'chat') {
      await asRequest(`/api/projects/${r.projectId}/chat`, async () => {
        const { project, role, access } = await requireProject(actor, r.projectId);
        if (!access.general) throw notFound();
        const ctx = { actor, workspaceId: project.workspaceId, projectId: project.id, role, access };
        used = stored.slice(0, 30);
        skipped.push(...stored.slice(30).map((f) => f.name));
        const body = note(skippedLine());
        const { insertMessage } = await import('../talk/service.js');
        const { insertStoredDraft } = await import('../talk/attachments.js');
        replayed = (await runOperation({ scope: ctx.workspaceId, actorId: actor.id, opId, kind: 'talk.message.create', request: { projectId: r.projectId, id, body, via: 'mail' } }, 201, async (tx) => {
          const attachmentIds = [];
          for (const f of used) attachmentIds.push(await insertStoredDraft(tx, ctx, f));
          return insertMessage(tx, ctx, opId, { id, body, attachmentIds });
        })).replayed;
      });
    } else if ((r.kind === 'page' || r.kind === 'file' || r.kind === 'journal') && t) {
      const path = r.kind === 'page' ? `/api/pages/${t}/comments` : r.kind === 'file' ? `/api/files/${t}/comments` : `/api/journal/${t}/comments`;
      await asRequest(path, async () => {
        const { project, role, access, areaId } = await requireEntity(actor, r.kind as 'page' | 'file' | 'journal', t);
        const ctx = { actor, workspaceId: project.workspaceId, projectId: project.id, role, access };
        // ADR 0220: dort gibt es keine Anhänge – sie gehen in die Ablage (Ordner „Per Mail“), der Kommentar verlinkt sie
        used = may(role, access, `/api/projects/${project.id}/files`) ? stored : [];
        if (!used.length) skipped.push(...stored.map((f) => f.name));
        const { insertMailFiles } = await import('../files/service.js');
        replayed = (await runOperation({ scope: ctx.workspaceId, actorId: actor.id, opId, kind: `${r.kind}.comment.create`, request: { target: t, id, text, files: used.map((f) => f.name), via: 'mail' } }, 201, async (tx) => {
          const placed = await insertMailFiles(tx, ctx, opId, areaId ?? null, used.map((f) => ({ versionId: f.id, name: f.name, mime: f.mime, size: f.size, sha256: f.sha256, storageKey: f.storageKey })));
          const links = placed.length ? [`In der Ablage (Ordner „Per Mail“):\n${placed.map((f) => `- ${f.name}: ${config.publicUrl}/p/${project.id}/dateien?datei=${f.id}`).join('\n')}`] : [];
          const body = note([...links, ...skippedLine()]) || '(Anhänge per Mail)';
          if (r.kind === 'page') {
            const { insertPageComment } = await import('../docs/service.js');
            return insertPageComment(tx, ctx, opId, t, { id, body, ...(r.threadId ? { threadId: r.threadId } : {}) });
          }
          if (r.kind === 'file') {
            const { insertComment: insertFileComment } = await import('../files/comments.js');
            return insertFileComment(tx, ctx, opId, t, { id, body, parentId: r.threadId });
          }
          const { insertJournalComment } = await import('../journal/comments.js');
          return insertJournalComment(tx, ctx, opId, t, { id, body });
        })).replayed;
      });
    } else {
      await dropStored(stored);
      return 'reply_rejected';
    }
  } catch (err) {
    await dropStored(stored);
    // technische Fehler: weiterreichen (Quarantäne „Fehler“, die Mail bleibt im Postfach)
    if (!(err instanceof AppError)) throw err;
    const status = err.status;
    const why =
      status === 409 && err.code === 'project_archived'
        ? trs('Das Projekt ist archiviert – dort lässt sich nichts mehr ändern.')
        : status === 403
          ? trs('Mit deinem Zugang darfst du hier nicht antworten.')
          : trs('Der Inhalt ist für dich nicht mehr erreichbar (gelöscht, verschoben oder dein Zugang hat sich geändert).');
    await tellRejected(u, r.workspaceId, why);
    return 'reply_rejected';
  }
  // nicht verwendete (Rechte) oder bei Wiederholung doppelt abgelegte Dateien entfernen
  await dropStored(replayed ? stored : stored.filter((f) => !used.includes(f)));
  return 'reply';
}

type Stored = { id: string; name: string; mime: string; size: number; sha256: string; storageKey: string };
const dropStored = async (list: Stored[]) => { for (const f of list) await files.remove(f.storageKey).catch(() => {}); };
const uuidFrom = (hash: string) => `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;

const MAX_FILES = 10;
const MAX_FILE_BYTES = 15 * 1024 * 1024;
/** wie der Projekteingang: ausführbare oder skriptfähige Dateien nie */
const BLOCKED = /\.(exe|com|bat|cmd|scr|pif|msi|msp|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|jar|lnk|reg|cpl|dll|iso|img|vhd|docm|xlsm|pptm|html?|svg)$/i;

/** Anhänge einer Antwort: echte Anhänge und eingefügte Bilder (kleine eingebettete Bilder = Signaturlogos, ausgelassen) */
export function attachmentsOf(m: ParsedMail): { ok: { name: string; mime: string; content: Buffer }[]; skipped: string[] } {
  const ok: { name: string; mime: string; content: Buffer }[] = [];
  const skipped: string[] = [];
  for (const a of m.attachments ?? []) {
    const inline = a.contentDisposition === 'inline' || a.related;
    if (inline && (!a.contentType?.startsWith('image/') || a.size < 20_000)) continue;
    const name = cleanName(a.filename ?? (inline ? `Bild.${(a.contentType ?? 'image/png').split('/')[1]}` : 'Anhang'));
    if (ok.length >= MAX_FILES || a.size > MAX_FILE_BYTES || BLOCKED.test(name)) { skipped.push(name); continue; }
    ok.push({ name, mime: /^[\w.+-]+\/[\w.+-]+$/.test(a.contentType ?? '') ? a.contentType!.toLowerCase() : 'application/octet-stream', content: a.content });
  }
  return { ok, skipped };
}
