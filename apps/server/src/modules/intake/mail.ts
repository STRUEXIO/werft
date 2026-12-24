import { signal } from '../automations/signal.js';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { simpleParser, type AddressObject, type ParsedMail } from 'mailparser';
import { config } from '../../app/config.js';
import { db, schema } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import * as files from '../../platform/files.js';
import { notify } from '../notifications/service.js';
import { getProject } from '../projects/repository.js';
import { intakeLeads, newReceipt, setReplyAddress, type IntakeCtx } from './service.js';
import type { IntakeChannelDto } from '@werft/contracts';
import { runOperation } from '../../platform/ops.js';
import { unprocessable } from '../../app/errors.js';
import { areaOf, ctxSees } from '../access/service.js';
import { ingestReply, isReplyToken } from '../notifications/mailReply.js';

/**
 * Mailadapter des Projekteingangs (G04, ADR 0065). Ein Instanzpostfach wird per IMAP abgerufen; die Plus-Adresse
 * `<lokal>+<token>@<domain>` bestimmt das Projekt. Zustell-ID ist die Message-ID (doppelte Zustellung = kein zweiter
 * Vorgang), Threads über In-Reply-To/References (der Betreff ist keine Identität). Rückläufer markieren die
 * Antwort als nicht zugestellt, Abwesenheitsnotizen öffnen nichts. Unbekannte Absender erhalten nie Rechte.
 * Nicht Zuordenbares bleibt im Postfach und wird in `intake_quarantine` vermerkt – nichts geht still verloren.
 */

const { intakeChannel, intakeItem, intakeMessage, intakeReceipt, intakeAttachment, intakeQuarantine } = schema;
const MAX_ATTACHMENTS = 10;
const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;
const MAX_BODY = 20_000;
/** ausführbare oder skriptfähige Anhänge werden nie gespeichert (nur genannt) */
const BLOCKED = /\.(exe|com|bat|cmd|scr|pif|msi|msp|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|jar|lnk|reg|cpl|dll|iso|img|vhd|docm|xlsm|pptm|html?|svg)$/i;

export type IngestResult = 'stored' | 'thread' | 'duplicate' | 'unrouted' | 'paused' | 'archived' | 'bounce' | 'loop' | 'reply' | 'reply_rejected';

const addressOf = (a: string) => a.trim().toLowerCase().replace(/^.*</, '').replace(/>.*$/, '');

/** Token aus den Empfängern lesen: `<lokal>+<token>@<domain>` passend zur Instanzadresse */
export function routeToken(recipients: string[], intakeAddress: string): string | null {
  const [local, domain] = intakeAddress.toLowerCase().split('@');
  for (const r of recipients.map(addressOf)) {
    const [l, d] = r.split('@');
    if (!l || d !== domain) continue;
    const plus = l.indexOf('+');
    if (plus < 0 || l.slice(0, plus) !== local) continue;
    const token = l.slice(plus + 1);
    if (/^[a-z0-9]{8,40}$/.test(token)) return token;
  }
  return null;
}

/** Projektadresse aus einem Kanal-Token */
export const channelAddress = (token: string) => {
  if (!config.imap) return null;
  const [local, domain] = config.imap.address.split('@');
  return `${local}+${token}@${domain}`;
};
export const newChannelToken = () => randomBytes(10).toString('hex');

function addresses(a: AddressObject | AddressObject[] | undefined): string[] {
  if (!a) return [];
  return (Array.isArray(a) ? a : [a]).flatMap((x) => x.value.map((v) => v.address ?? '')).filter(Boolean);
}

function headerList(m: ParsedMail, name: string): string[] {
  const v = m.headers.get(name);
  if (!v) return [];
  const raw = typeof v === 'string' ? v : Array.isArray(v) ? v.join(',') : typeof v === 'object' && 'text' in (v as object) ? String((v as { text: string }).text) : String(v);
  return raw.split(/[,\s]+/).filter((x) => x.includes('@'));
}

/** Abwesenheits- und Automatenantworten (RFC 3834 und übliche Kennzeichen) */
export function isAutoReply(m: ParsedMail): boolean {
  const h = (k: string) => String(m.headers.get(k) ?? '').toLowerCase();
  const auto = h('auto-submitted');
  if (auto && auto !== 'no') return true;
  if (m.headers.has('x-autoreply') || m.headers.has('x-autorespond') || m.headers.has('x-auto-response-suppress')) return true;
  if (/^(auto_reply|bulk|junk|list)$/.test(h('precedence'))) return true;
  return /^(automatische antwort|abwesenheitsnotiz|out of office|autoreply|auto-reply|automatic reply)/i.test(m.subject ?? '');
}

/** Rückläufer (Zustellfehler) */
export function isBounce(m: ParsedMail, from: string): boolean {
  if (/^(mailer-daemon|postmaster)@/i.test(from)) return true;
  const ct = String(m.headers.get('content-type') ? (m.headers.get('content-type') as { value?: string }).value ?? '' : '').toLowerCase();
  return ct.includes('multipart/report');
}

function cleanBody(m: ParsedMail): string {
  const text = (m.text ?? '').replace(/\r\n/g, '\n').replace(/\n{4,}/g, '\n\n\n').trim();
  if (!text) return '(ohne Text)';
  return text.length > MAX_BODY ? `${text.slice(0, MAX_BODY)}\n\n[… gekürzt]` : text;
}

async function quarantine(mailId: string, m: ParsedMail, reason: 'unrouted' | 'paused' | 'archived' | 'reply' | 'error', detail?: string) {
  await db
    .insert(intakeQuarantine)
    .values({ mailId, fromAddress: addresses(m.from)[0] ?? null, toAddresses: [...addresses(m.to), ...addresses(m.cc)].join(', ').slice(0, 1000), subject: (m.subject ?? '').slice(0, 300), reason, detail: detail?.slice(0, 1000) ?? null })
    .onConflictDoNothing();
}

/** Eine Mail (Rohdaten) verarbeiten – idempotent über die Message-ID je Projekt */
export async function ingestMail(raw: Buffer | string): Promise<IngestResult> {
  const m = await simpleParser(raw, { skipImageLinks: true, skipTextToHtml: true });
  const mailId = (m.messageId ?? `<sha256.${createHash('sha256').update(raw).digest('hex')}@werft.invalid>`).trim();
  const from = addresses(m.from)[0]?.toLowerCase() ?? '';
  const fromName = (Array.isArray(m.from) ? m.from[0] : m.from)?.value[0]?.name || null;
  const refs = [...(m.inReplyTo ? [m.inReplyTo] : []), ...(Array.isArray(m.references) ? m.references : m.references ? [m.references] : [])].map((x) => x.trim());

  // Rückläufer: betroffene Antwort als „nicht zugestellt“ markieren – kein neuer Vorgang
  if (isBounce(m, from)) {
    const original = String(m.text ?? '').match(/<intake\.[0-9a-f-]+@[^>\s]+>/g) ?? [];
    const ids = [...new Set([...refs, ...original])];
    if (ids.length) await db.update(intakeMessage).set({ delivery: 'failed' }).where(and(eq(intakeMessage.direction, 'out'), inArray(intakeMessage.mailId, ids)));
    return 'bounce';
  }
  if (config.imap && from === config.imap.address) return 'loop';

  const recipients = [...addresses(m.to), ...addresses(m.cc), ...headerList(m, 'delivered-to'), ...headerList(m, 'x-original-to'), ...headerList(m, 'envelope-to')];
  const token = config.imap ? routeToken(recipients, config.imap.address) : null;
  // ADR 0218: Antwort auf eine Benachrichtigung – nie Abwesenheitsnotizen oder Automaten
  if (token && isReplyToken(token)) {
    if (isAutoReply(m)) return 'loop';
    const r = await ingestReply(token, m, mailId, from);
    if (r === 'reply_rejected') await quarantine(mailId, m, 'reply');
    return r;
  }
  const [channel] = token ? await db.select().from(intakeChannel).where(eq(intakeChannel.token, token)) : [];
  if (!channel) {
    await quarantine(mailId, m, 'unrouted');
    return 'unrouted';
  }
  if (channel.state !== 'open') {
    await quarantine(mailId, m, 'paused');
    return 'paused';
  }
  const project = await getProject(db, channel.projectId);
  if (!project || project.archivedAt || project.settings?.externalLock) {
    await quarantine(mailId, m, 'archived');
    return 'archived';
  }
  const [known] = await db.select({ id: intakeReceipt.id }).from(intakeReceipt).where(and(eq(intakeReceipt.projectId, channel.projectId), eq(intakeReceipt.source, 'mail'), eq(intakeReceipt.externalId, mailId)));
  if (known) return 'duplicate';

  // Anhänge vor der Transaktion ablegen (bei Fehler/Duplikat wieder entfernen)
  const stored: { id: string; name: string; mime: string; size: number; sha256: string; key: string }[] = [];
  const skipped: string[] = [];
  for (const a of m.attachments.filter((x) => !(x.related && x.contentDisposition === 'inline'))) {
    const name = (a.filename ?? 'anhang').replace(/[\\/\u0000-\u001f]/g, '_').slice(0, 200);
    if (stored.length >= MAX_ATTACHMENTS || a.size > MAX_ATTACHMENT_BYTES || BLOCKED.test(name)) {
      skipped.push(name);
      continue;
    }
    const id = randomUUID();
    const key = `${project.workspaceId}/${id}`;
    const r = await files.storeBuffer(a.content, key);
    stored.push({ id, name, mime: (a.contentType || 'application/octet-stream').slice(0, 100), size: r.size, sha256: r.sha256, key });
  }
  const auto = isAutoReply(m);
  const body = cleanBody(m) + (skipped.length ? `\n\n[Anhänge nicht übernommen: ${skipped.join(', ')}]` : '');
  const subject = (m.subject ?? '').trim().slice(0, 300) || '(ohne Betreff)';
  try {
    return await db.transaction(async (tx) => {
      await tx.select({ id: intakeChannel.id }).from(intakeChannel).where(eq(intakeChannel.id, channel.id)).for('update');
      const [again] = await tx.select({ id: intakeReceipt.id }).from(intakeReceipt).where(and(eq(intakeReceipt.projectId, channel.projectId), eq(intakeReceipt.source, 'mail'), eq(intakeReceipt.externalId, mailId)));
      if (again) throw new Duplicate();
      // Thread: bekannte Message-ID im selben Projekt
      const [hit] = refs.length
        ? await tx
            .select({ itemId: intakeMessage.itemId })
            .from(intakeMessage)
            .where(and(eq(intakeMessage.projectId, channel.projectId), inArray(intakeMessage.mailId, refs)))
            .limit(1)
        : [];
      const [item] = hit ? await tx.select().from(intakeItem).where(eq(intakeItem.id, hit.itemId)).for('update') : [];
      const itemId = item?.id ?? randomUUID();
      if (!item) {
        await tx.insert(intakeItem).values({ id: itemId, workspaceId: project.workspaceId, projectId: project.id, areaId: channel.areaId, source: 'mail', subject, senderName: fromName, senderEmail: from || null, receipt: newReceipt(), state: auto ? 'spam' : 'new' });
      } else {
        // Antwort auf einen abgeschlossenen Vorgang: nur „Rückfrage offen“ – nie automatisch wieder öffnen
        await tx
          .update(intakeItem)
          .set({ updatedAt: new Date(), version: sql`${intakeItem.version} + 1`, ...(!auto && item.state !== 'spam' ? { needsReply: true } : {}) })
          .where(eq(intakeItem.id, itemId));
      }
      const messageId = randomUUID();
      await tx.insert(intakeMessage).values({ id: messageId, workspaceId: project.workspaceId, projectId: project.id, itemId, direction: 'in', body, fromName, fromEmail: from || null, mailId, auto });
      if (stored.length) await tx.insert(intakeAttachment).values(stored.map((a) => ({ id: a.id, workspaceId: project.workspaceId, projectId: project.id, itemId, messageId, name: a.name, mime: a.mime, size: a.size, sha256: a.sha256, storageKey: a.key })));
      await tx.insert(intakeReceipt).values({ workspaceId: project.workspaceId, projectId: project.id, source: 'mail', externalId: mailId, itemId, messageId, payload: { from, to: recipients.slice(0, 20), subject, date: m.date?.toISOString() ?? null, attachments: stored.map((a) => a.name), skipped } });
      const area = item ? item.areaId : channel.areaId;
      await emitEvent(tx, { scope: { type: 'project', id: project.id }, workspaceId: project.workspaceId, type: 'intake.changed', actorId: null, opId: null, entityId: itemId, payload: { id: itemId }, area, ...(item ? {} : { meta: { kind: 'intake.received', title: subject, source: 'mail' } }) });
      if (!auto) {
        const to = item ? (item.assigneeId ? [item.assigneeId] : await intakeLeads(tx, project.id)) : await intakeLeads(tx, project.id);
        await notify(tx, { workspaceId: project.workspaceId, projectId: project.id, taskId: null, intakeId: itemId, kind: 'intake', actorId: null, title: item ? item.subject : subject, excerpt: fromName ?? from, userIds: to });
      }
      if (!item && !auto) await signal(tx, { workspaceId: project.workspaceId, projectId: project.id, trigger: 'intake.received', target: { kind: 'intake', id: itemId }, key: itemId, actorId: null });
      return item ? 'thread' : 'stored';
    });
  } catch (err) {
    for (const a of stored) await files.remove(a.key).catch(() => {});
    if (err instanceof Duplicate) return 'duplicate';
    throw err;
  }
}

class Duplicate extends Error {}

/* ---------- Abruf ---------- */

let running = false;

/**
 * Postfach abrufen: ungelesene Mails verarbeiten und als gelesen markieren. Pausierte Projektadressen bleiben
 * ungelesen (werden beim Öffnen nachgeholt). Fehler einer Mail halten den Abruf nicht an.
 */
/** Letzter Abruf dieses Prozesses (Betriebsansicht, ADR 0068) – flüchtig, nur Zähler und Fehlermeldung */
export type PollState = { at: Date; ok: boolean; seen: number; results: Record<string, number>; error: string | null };
let lastPoll: PollState | null = null;
let lastSuccess: Date | null = null;
export function pollStatus(): { lastPoll: PollState | null; lastSuccessAt: Date | null } {
  return { lastPoll, lastSuccessAt: lastSuccess };
}

/** Fehlermeldungen kürzen; Zugangsdaten stehen nie darin, sicherheitshalber trotzdem ausblenden */
function cleanError(err: unknown): string {
  let m = config.imap ? imapProblem(err, config.imap).message : err instanceof Error ? err.message : String(err);
  if (config.imap?.password) m = m.split(config.imap.password).join('***');
  return m.slice(0, 200);
}

export async function pollMailbox(): Promise<{ seen: number; results: Record<string, number> } | null> {
  if (!config.imap || running) return null;
  running = true;
  try {
    const r = await pollOnce();
    lastPoll = { at: new Date(), ok: true, seen: r.seen, results: r.results, error: null };
    lastSuccess = lastPoll.at;
    return r;
  } catch (err) {
    lastPoll = { at: new Date(), ok: false, seen: 0, results: {}, error: cleanError(err) };
    throw err;
  } finally {
    running = false;
  }
}

/** ADR 0221: IMAP-Verbindung (TLS oder STARTTLS erzwungen) – auch für „Verbindung prüfen“ in der Verwaltung */
export function imapClient(ImapFlow: typeof import('imapflow').ImapFlow, c: { host: string; port: number; secure: boolean; starttls?: boolean; allowSelfSigned?: boolean; user: string; password: string }) {
  return new ImapFlow({ host: c.host, port: c.port, secure: c.secure, ...(c.starttls ? { doSTARTTLS: true } : {}), ...(c.allowSelfSigned ? { tls: { rejectUnauthorized: false } } : {}), auth: { user: c.user, pass: c.password }, logger: false, connectionTimeout: 15_000, greetingTimeout: 10_000, socketTimeout: 60_000 });
}

type ImapErr = { code?: string; authenticationFailed?: boolean; serverResponseCode?: string; message?: string; responseText?: string };
const TLS_CERT = /CERT|SELF_SIGNED|UNABLE_TO_(GET|VERIFY)|ALTNAME|DEPTH_ZERO|ERR_TLS/;

/**
 * ADR 0222: verständliche Ursache eines IMAP-Fehlers (Namensauflösung, Verbindung, TLS, Anmeldung, Ordner) – ohne
 * Zugangsdaten, mit technischem Code für den Support.
 */
export function imapProblem(err: unknown, c: { host: string; port: number; mailbox: string; secure: boolean }): { step: 'dns' | 'connect' | 'tls' | 'login' | 'mailbox'; message: string; code: string | null } {
  const e = (err ?? {}) as ImapErr;
  const code = e.code ?? e.serverResponseCode ?? null;
  const msg = String(e.message ?? '');
  if (e.authenticationFailed || e.serverResponseCode === 'AUTHENTICATIONFAILED' || /authenticat|login failed|invalid credentials/i.test(msg))
    return { step: 'login', code, message: `Der Server ist erreichbar, aber die Anmeldung wurde abgelehnt${e.responseText ? ` („${e.responseText.slice(0, 120)}“)` : ''}. Prüfe Benutzername (oft die volle Adresse) und Passwort; manche Anbieter verlangen ein App-Passwort oder müssen IMAP erst freischalten.` };
  if (e.code === 'NotFound' || e.serverResponseCode === 'NONEXISTENT')
    return { step: 'mailbox', code, message: `Anmeldung erfolgreich, aber den Ordner „${c.mailbox}“ gibt es nicht. Meist heißt er INBOX.` };
  if (e.code === 'ENOTFOUND' || e.code === 'EAI_AGAIN')
    return { step: 'dns', code, message: `Der Servername „${c.host}“ lässt sich ${e.code === 'EAI_AGAIN' ? 'gerade nicht auflösen (DNS antwortet nicht)' : 'nicht auflösen'}. Prüfe die Schreibweise – und ob die Installation (z. B. im App Store) ins Internet darf.` };
  if (e.code && TLS_CERT.test(e.code))
    return { step: 'tls', code, message: /SELF_SIGNED|DEPTH_ZERO/.test(e.code)
      ? 'Die Verbindung steht, aber der Server nutzt ein selbst signiertes Zertifikat. Bei einem eigenen Mailserver kannst du „Eigenes Zertifikat zulassen“ einschalten – besser ist ein gültiges Zertifikat (z. B. Let’s Encrypt).'
      : /ALTNAME/.test(e.code)
        ? `Das Zertifikat des Servers passt nicht zum Namen „${c.host}“. Trag den Servernamen ein, auf den das Zertifikat lautet (keine IP-Adresse).`
        : /EXPIRED/.test(e.code) ? 'Das Zertifikat des Mailservers ist abgelaufen.' : 'Dem Zertifikat des Mailservers wird nicht vertraut (unvollständige Zertifikatskette oder unbekannte Stelle).' };
  if (e.code === 'ERR_SSL_WRONG_VERSION_NUMBER' || /wrong version number|ssl3_get_record|packet length too long/i.test(msg))
    return { step: 'tls', code, message: c.secure ? `Am Port ${c.port} spricht der Server kein direktes TLS. Für Port 143 wähle „STARTTLS“, für TLS meist Port 993.` : 'Die Verschlüsselung passt nicht zum Port – wähle TLS mit Port 993 oder STARTTLS mit Port 143.' };
  if (/does not support STARTTLS/i.test(msg))
    return { step: 'tls', code, message: `Der Server bietet an Port ${c.port} kein STARTTLS an. Wähle „TLS“ mit Port 993.` };
  if (['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNRESET'].includes(e.code ?? ''))
    return { step: 'connect', code, message: `Keine Verbindung zu ${c.host}:${c.port} (${e.code === 'ECONNREFUSED' ? 'Verbindung abgelehnt' : e.code === 'ECONNRESET' ? 'Verbindung abgebrochen' : 'Netz nicht erreichbar'}). Prüfe Port und Firewall – App-Store- und Container-Installationen dürfen oft nur bestimmte Ziele erreichen.` };
  if (['ETIMEDOUT', 'CONNECT_TIMEOUT', 'GREETING_TIMEOUT', 'UPGRADE_TIMEOUT', 'ETIMEOUT'].includes(e.code ?? ''))
    return { step: 'connect', code, message: `${c.host}:${c.port} antwortet nicht (Zeitüberschreitung). Häufig blockiert eine Firewall den Port – oder die Installation darf keine Verbindungen nach außen aufbauen.` };
  return { step: 'connect', code, message: `Die IMAP-Verbindung ist fehlgeschlagen${code ? ` (${code})` : ''}. Prüfe Server, Port, Verschlüsselung, Zugangsdaten und Ordner.` };
}

async function pollOnce(): Promise<{ seen: number; results: Record<string, number> }> {
  if (!config.imap) return { seen: 0, results: {} };
  const results: Record<string, number> = {};
  const { ImapFlow } = await import('imapflow');
  const client = imapClient(ImapFlow, config.imap);
  try {
    await client.connect();
    const lock = await client.getMailboxLock(config.imap.mailbox);
    try {
      const batch: { uid: number; source: Buffer }[] = [];
      for await (const msg of client.fetch({ seen: false }, { uid: true, source: true }, { uid: true })) {
        if (msg.source) batch.push({ uid: msg.uid, source: msg.source });
        if (batch.length >= 50) break;
      }
      for (const { uid, source } of batch) {
        let r: IngestResult | 'error';
        try {
          r = await ingestMail(source);
        } catch (err) {
          r = 'error';
          const mid = createHash('sha256').update(source).digest('hex');
          await db.insert(intakeQuarantine).values({ mailId: `<uid.${uid}.${mid.slice(0, 16)}>`, reason: 'error', detail: err instanceof Error ? err.message : String(err) }).onConflictDoNothing();
          console.error(JSON.stringify({ level: 'error', intakeMail: uid, error: err instanceof Error ? err.message : String(err) }));
        }
        results[r] = (results[r] ?? 0) + 1;
        if (r !== 'paused') await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true });
      }
      return { seen: batch.length, results };
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
  }
}

/** Antwortadresse eines Projekts (offener Mail-Eingang) – Antworten der Absender landen im selben Vorgang */
setReplyAddress(async (projectId) => {
  if (!config.imap) return null;
  const [c] = await db.select({ token: intakeChannel.token, state: intakeChannel.state }).from(intakeChannel).where(and(eq(intakeChannel.projectId, projectId), eq(intakeChannel.kind, 'mail')));
  return c && c.state === 'open' ? channelAddress(c.token) : null;
});

/* ---------- Kanal verwalten (Projektleitung) ---------- */


export async function channelOf(projectId: string): Promise<IntakeChannelDto> {
  const [c] = await db.select().from(intakeChannel).where(and(eq(intakeChannel.projectId, projectId), eq(intakeChannel.kind, 'mail')));
  return { configured: !!config.imap, address: c ? channelAddress(c.token) : null, state: c?.state ?? null, areaId: c?.areaId ?? null, version: c?.version ?? null };
}

/** Mail-Eingang öffnen (legt die Adresse beim ersten Mal an) oder pausieren; Mails an eine pausierte Adresse bleiben liegen */
export async function setChannel(ctx: IntakeCtx, input: { opId: string; state: 'open' | 'paused'; areaId?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<IntakeChannelDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'intake.channel', request: { projectId: ctx.projectId, ...request } }, 200, async (tx) => {
    if (!config.imap) throw unprocessable('Auf dieser Installation ist kein Mail-Eingang eingerichtet.');
    const p = await getProject(tx, ctx.projectId);
    if (input.state === 'open' && p?.settings && (p.settings as { template?: boolean }).template) throw unprocessable('In einer Vorlage bleibt der Mail-Eingang aus – im daraus angelegten Projekt öffnen.');
    if (input.areaId) {
      const at = await areaOf(tx, 'area', input.areaId);
      if (!at || at.projectId !== ctx.projectId || !ctxSees(ctx, input.areaId)) throw unprocessable('Diesen Bereich gibt es nicht mehr.', { areaId: ['unbekannt'] });
    }
    const [c] = await tx.select().from(intakeChannel).where(and(eq(intakeChannel.projectId, ctx.projectId), eq(intakeChannel.kind, 'mail'))).for('update');
    if (!c) {
      await tx.insert(intakeChannel).values({ id: randomUUID(), workspaceId: ctx.workspaceId, projectId: ctx.projectId, token: newChannelToken(), state: input.state, areaId: input.areaId ?? null, createdBy: ctx.actor.id });
    } else {
      await tx
        .update(intakeChannel)
        .set({ state: input.state, ...(input.areaId !== undefined ? { areaId: input.areaId } : {}), version: c.version + 1 })
        .where(eq(intakeChannel.id, c.id));
    }
    await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'intake.form.changed', actorId: ctx.actor.id, opId, entityId: ctx.projectId, payload: { id: ctx.projectId }, area: null });
    const [n] = await tx.select().from(intakeChannel).where(and(eq(intakeChannel.projectId, ctx.projectId), eq(intakeChannel.kind, 'mail')));
    return { configured: true, address: channelAddress(n!.token), state: n!.state, areaId: n!.areaId, version: n!.version };
  });
}
