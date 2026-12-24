import { isLinkGuestEmail } from '@werft/domain';
import nodemailer, { type Transporter } from 'nodemailer';
import { config } from '../app/config.js';
import type { db as Db, Tx } from './db/index.js';
import { enqueueJob, kickJobWorker, registerJob } from './jobs.js';
import { tr, translate, type Language } from './i18n/index.js';
import type { MailKind } from '@werft/contracts';
import { recordDelivery, settleDelivery } from './deliveries.js';

export interface Mail {
  /** Soforthinweise prüfen vor jedem Zustellversuch die aktuellen Rechte und Einstellungen. */
  notificationId?: string;
  to: string;
  subject: string;
  /** Absätze als reiner Text; HTML wird daraus sicher erzeugt */
  lines: string[];
  button?: { label: string; url: string };
  /** ADR 0217: Überschrift (fett), Inhalt als Zitatblock, Angaben als Tabelle, Dateinamen */
  heading?: string;
  quote?: string;
  facts?: [string, string][];
  files?: { name: string; size?: number | null }[];
  /** ADR 0217: Gestaltung – Projekt, sonst Arbeitsgruppe, sonst Instanz (Logo und Farbe beim Versand aufgelöst) */
  brand?: { projectId?: string | null; workspaceId?: string | null; name?: string | null };
  /** ADR 0220: Liste von Hinweisen (Zusammenfassung) mit „Öffnen“ und – falls möglich – „Antworten“ (mailto) */
  items?: { text: string; url?: string; reply?: string }[];
  /** kleiner Hinweis unter dem Knopf */
  note?: string;
  /** Abbestellen (P23): Link im Fuß und `List-Unsubscribe`-Kopf (Ein-Klick nach RFC 8058) */
  unsubscribe?: string;
  /** ADR 0064: Antworten aus dem Projekteingang – Thread-Kopfdaten und Antwortadresse */
  messageId?: string;
  inReplyTo?: string;
  references?: string[];
  replyTo?: string;
  /** ADR 0218: Zeile ganz oben – alles darunter gilt in der Antwort als Zitat */
  replyMarker?: string;
  /** ADR 0244: language of the fixed mail parts; the caller writes the content already in this language */
  lang?: Language;
  /** ADR 0300: entry in the delivery log – kind, origin and who triggered it (project and workspace fall back to `brand`) */
  log?: { kind: MailKind; workspaceId?: string | null; projectId?: string | null; actorId?: string | null; trigger?: 'person' | 'rule' | 'system' };
  /** ADR 0300: set by `enqueueMail` – the log row the job settles */
  deliveryId?: number;
}

/** Für Tests: zugestellte Mails mitschneiden statt zu senden */
export const sentMails: Mail[] = [];
let transport: Transporter | null = null;
let transportConfig = '';

export const mailEnabled = () => !!config.smtp;

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
}

type Brand = { color: string; onColor: string; logo: { cid: string; content: Buffer; contentType: string } | null; plate: boolean; name: string };

const size = (n?: number | null, lang: Language = 'de') => (n == null ? '' : n < 1024 * 1024 ? ` (${Math.max(1, Math.round(n / 1024))} KB)` : ` (${(n / 1024 / 1024).toLocaleString(lang === 'de' ? 'de-DE' : 'en-GB', { maximumFractionDigits: 1 })} MB)`);
const nl2br = (s: string) => esc(s).replace(/\r?\n/g, '<br>');

/** Lesbare Schrift auf der Akzentfarbe (WCAG-Leuchtdichte wie in der App) */
function onColor(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! > 0.179 ? '#18181b' : '#ffffff';
}

/** ADR 0217: Logo und Farbe auflösen; Logo als eingebettetes Bild (cid) – Mailprogramme blockieren data:-Adressen */
async function brandOf(m: Mail): Promise<Brand> {
  const fallback: Brand = { color: '#c2410c', onColor: '#ffffff', logo: null, plate: false, name: m.brand?.name || config.instanceName };
  try {
    const { mailBrand } = await import('../modules/administration/publicBrand.js');
    const b = await mailBrand(m.brand ?? {});
    const color = b.color && /^#[0-9a-f]{6}$/i.test(b.color) ? b.color : fallback.color;
    const src = b.logo ?? b.logoDark;
    const match = src ? /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(src) : null;
    return { ...fallback, color, onColor: onColor(color), plate: !b.logo && !!b.logoDark, logo: match ? { cid: 'werft-logo@werft', content: Buffer.from(match[2]!, 'base64'), contentType: match[1]! } : null };
  } catch {
    return fallback;
  }
}

export function render(m: Mail, brand: Brand = { color: '#c2410c', onColor: '#ffffff', logo: null, plate: false, name: config.instanceName }): { text: string; html: string } {
  const lang = m.lang ?? config.defaultLanguage;
  const L = { open: tr(lang, 'Öffnen'), reply: tr(lang, 'Antworten'), files: tr(lang, 'Dateien'), unsubscribe: tr(lang, 'Abbestellen'), fallback: tr(lang, 'Falls der Knopf nicht funktioniert:'), auto: tr(lang, 'automatisch versendet') };
  const text = [
    ...(m.replyMarker ? [m.replyMarker] : []),
    ...(m.heading ? [m.heading] : []),
    ...m.lines,
    ...(m.items?.length ? [m.items.map((i) => `• ${i.text}${i.url ? `\n  ${L.open}: ${i.url}` : ''}${i.reply ? `\n  ${L.reply}: ${i.reply}` : ''}`).join('\n')] : []),
    ...(m.quote ? [m.quote.split('\n').map((l) => `> ${l}`).join('\n')] : []),
    ...(m.facts?.length ? [m.facts.map(([k, v]) => `${k}: ${v}`).join('\n')] : []),
    ...(m.files?.length ? [`${L.files}:\n${m.files.map((f) => `- ${f.name}${size(f.size, lang)}`).join('\n')}`] : []),
    ...(m.button ? ['', `${m.button.label}: ${m.button.url}`] : []),
    ...(m.note ? [m.note] : []),
    ...(m.unsubscribe ? ['', `${L.unsubscribe}: ${m.unsubscribe}`] : []),
  ].join('\n\n');
  const logo = brand.logo
    ? `<img src="cid:${brand.logo.cid}" alt="${esc(brand.name)}" style="display:block;max-height:40px;max-width:200px;height:auto;${brand.plate ? 'background:#18181b;padding:4px;border-radius:6px;' : ''}">`
    : `<span style="font-weight:600;font-size:16px;color:#18181b">${esc(brand.name)}</span>`;
  const heading = m.heading ? `<p style="margin:0 0 6px;font-size:17px;font-weight:600;color:#18181b">${esc(m.heading)}</p>` : '';
  const body = m.lines.map((l) => `<p style="margin:0 0 14px">${esc(l)}</p>`).join('');
  const items = m.items?.length
    ? `<ul style="margin:0 0 18px;padding:0;list-style:none">${m.items.map((i) => `<li style="margin:0 0 10px;padding:10px 12px;border-left:3px solid ${brand.color};background:#f6f6f7;border-radius:0 8px 8px 0">${nl2br(i.text)}${i.url || i.reply ? `<br><span style="font-size:13px">${i.url ? `<a href="${esc(i.url)}" style="color:${brand.color}">${esc(L.open)}</a>` : ''}${i.url && i.reply ? ' · ' : ''}${i.reply ? `<a href="${esc(i.reply)}" style="color:${brand.color}">${esc(L.reply)}</a>` : ''}</span>` : ''}</li>`).join('')}</ul>`
    : '';
  const quote = m.quote ? `<div style="margin:4px 0 18px;padding:12px 16px;border-left:4px solid ${brand.color};background:#f6f6f7;border-radius:0 8px 8px 0;white-space:normal;color:#1d2433">${nl2br(m.quote)}</div>` : '';
  const facts = m.facts?.length
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 18px;border-collapse:collapse;font-size:14px">${m.facts.map(([k, v]) => `<tr><td style="padding:3px 16px 3px 0;color:#667;vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="padding:3px 0;color:#1d2433">${nl2br(v)}</td></tr>`).join('')}</table>`
    : '';
  const files = m.files?.length
    ? `<p style="margin:0 0 6px;font-size:13px;color:#667">${esc(L.files)}</p><ul style="margin:0 0 18px;padding-left:18px;font-size:14px">${m.files.map((f) => `<li>${esc(f.name)}<span style="color:#889">${esc(size(f.size, lang))}</span></li>`).join('')}</ul>`
    : '';
  const button = m.button
    ? `<p style="margin:22px 0"><a href="${esc(m.button.url)}" style="background:${brand.color};color:${brand.onColor};padding:11px 18px;border-radius:8px;text-decoration:none;display:inline-block;font-weight:600">${esc(m.button.label)}</a></p><p style="color:#667;font-size:13px">${esc(L.fallback)} <a href="${esc(m.button.url)}" style="color:${brand.color}">${esc(m.button.url)}</a></p>`
    : '';
  const html = `<!doctype html><html lang="${lang}"><body style="margin:0;padding:0;background:#f4f4f5"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:12px;overflow:hidden;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px;line-height:1.55;color:#1d2433">
<tr><td style="height:4px;background:${brand.color};font-size:0;line-height:0">&nbsp;</td></tr>${m.replyMarker ? `\n<tr><td style="padding:8px 28px 0;color:#999;font-size:11px">${esc(m.replyMarker)}</td></tr>` : ''}
<tr><td style="padding:18px 28px;border-bottom:1px solid #eee">${logo}</td></tr>
<tr><td style="padding:24px 28px 8px">${heading}${body}${items}${quote}${facts}${files}${button}${m.note ? `<p style="color:#889;font-size:12px;margin:0 0 14px">${esc(m.note)}</p>` : ''}</td></tr>
<tr><td style="padding:14px 28px 22px;color:#889;font-size:12px;border-top:1px solid #eee">${esc(config.instanceName)} · ${esc(L.auto)}${m.unsubscribe ? ` · <a href="${esc(m.unsubscribe)}" style="color:#889">${esc(L.unsubscribe)}</a>` : ''}</td></tr>
</table></td></tr></table></body></html>`;
  return { text, html };
}

/** Für Tests: gerenderte Fassung samt Gestaltung */
export async function renderWithBrand(m: Mail) {
  const brand = await brandOf(m);
  return { ...render(m, brand), brand };
}

export async function deliver(m: Mail): Promise<void> {
  if (process.env.WERFT_MAIL_CAPTURE === '1') {
    sentMails.push(m);
    return;
  }
  if (!config.smtp) {
    // Ohne SMTP (Entwicklung, frische Installation): Inhalt ins Log, damit Links nutzbar bleiben
    console.log(`[Mail an ${m.to}] ${m.subject}${m.button ? ` – ${m.button.url}` : ''}`);
    return;
  }
  const signature = JSON.stringify(config.smtp);
  if (signature !== transportConfig) { transport?.close(); transport = null; transportConfig = signature; }
  transport ??= nodemailer.createTransport({
    requireTLS: !config.smtp.secure,
    connectionTimeout: 15000,
    socketTimeout: 30000,
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure,
    auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.password ?? '' } : undefined,
  });
  const brand = await brandOf(m);
  const { text, html } = render(m, brand);
  await transport.sendMail({
    from: config.smtp.from,
    to: m.to,
    subject: m.subject,
    text,
    html,
    ...(m.unsubscribe ? { list: { unsubscribe: { url: m.unsubscribe, comment: tr(m.lang ?? config.defaultLanguage, 'Abbestellen') } }, headers: { 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } } : {}),
    ...(m.messageId ? { messageId: m.messageId } : {}),
    ...(m.inReplyTo ? { inReplyTo: m.inReplyTo } : {}),
    ...(m.references?.length ? { references: m.references } : {}),
    ...(m.replyTo ? { replyTo: m.replyTo } : {}),
    ...(brand.logo ? { attachments: [{ filename: `logo.${brand.logo.contentType.split('/')[1]}`, content: brand.logo.content, contentType: brand.logo.contentType, cid: brand.logo.cid }] } : {}),
  });
}

/**
 * ADR 0244: mails are written in German at their call sites (or already localized via `tr` with `lang`). Before
 * sending, the recipient's language decides: account setting, else the instance default; German texts are then
 * translated with the server catalog (patterns cover the dynamic parts).
 */
export async function localizeMail(mail: Mail): Promise<Mail> {
  let lang = mail.lang;
  if (!lang) {
    const { db } = await import('./db/index.js');
    const { user } = await import('./db/authSchema.js');
    const { eq } = await import('drizzle-orm');
    const [u] = await db.select({ language: user.language }).from(user).where(eq(user.email, mail.to.toLowerCase())).limit(1);
    lang = u?.language ?? config.defaultLanguage;
  }
  if (lang === 'de') return { ...mail, lang };
  const t = (x: string) => translate(x, lang);
  return {
    ...mail,
    lang,
    subject: t(mail.subject),
    lines: mail.lines.map(t),
    ...(mail.heading ? { heading: t(mail.heading) } : {}),
    ...(mail.button ? { button: { ...mail.button, label: t(mail.button.label) } } : {}),
    ...(mail.note ? { note: t(mail.note) } : {}),
    ...(mail.facts ? { facts: mail.facts.map(([k, v]) => [t(k), v] as [string, string]) } : {}),
  };
}

registerJob('mail', async (payload) => {
  const mail = payload as Mail;
  if (mail.notificationId && !(await (await import('../modules/notifications/push.js')).canDeliverInstant(mail.notificationId))) {
    if (mail.deliveryId) await settleDelivery(mail.deliveryId, 'skipped', 'Recht oder Einstellung hat sich vor dem Versand geändert');
    return;
  }
  await deliverLogged(await localizeMail(mail));
});

/** ADR 0300: deliver and settle the log row – failures are recorded and rethrown, so the job retries */
export async function deliverLogged(mail: Mail): Promise<void> {
  try {
    await deliver(mail);
  } catch (e) {
    if (mail.deliveryId) await settleDelivery(mail.deliveryId, 'failed', e instanceof Error ? e.message : String(e)).catch(() => {});
    throw e;
  }
  if (mail.deliveryId) await settleDelivery(mail.deliveryId, config.smtp || process.env.WERFT_MAIL_CAPTURE === '1' ? 'sent' : 'logged').catch(() => {});
}

/** ADR 0300: a log row for a mail that is sent directly (not via `enqueueMail`) */
export async function logMail(q: Tx | typeof Db, mail: Mail): Promise<number> {
  return recordDelivery(q, {
    channel: 'mail',
    kind: mail.log?.kind ?? 'other',
    recipient: mail.to,
    subject: mail.subject,
    workspaceId: mail.log?.workspaceId ?? mail.brand?.workspaceId ?? null,
    projectId: mail.log?.projectId ?? mail.brand?.projectId ?? null,
    actorId: mail.log?.actorId ?? null,
    ...(mail.log?.trigger ? { trigger: mail.log.trigger } : {}),
  });
}

/** E-Mail in der laufenden Transaktion einreihen (wird erst nach dem Commit verschickt) */
export async function enqueueMail(q: Tx | typeof Db, mail: Mail): Promise<void> {
  // N01: Linkgäste haben keine Adresse – nie an die Platzhalter-Domain senden
  if (isLinkGuestEmail(mail.to)) return;
  const deliveryId = await logMail(q, mail);
  await enqueueJob(q, 'mail', { ...mail, deliveryId });
  queueMicrotask(kickJobWorker);
}
