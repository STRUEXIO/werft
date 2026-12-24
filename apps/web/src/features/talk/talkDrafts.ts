import type { DescriptionNode } from '@werft/domain';
import { normalizeDescriptionLinks, descriptionText, validDescription } from '@werft/domain';
import type { ProjectMemberDto, TalkAttachmentDto } from '@werft/contracts';
import { commentDocument } from '../project/commentDocuments.js';
import { toBody } from '../project/Collab.js';
import { drafts } from '../../platform/drafts.js';

const PREFIX = '\u001ewerft-talk-v1:';
export type TalkDraft = { text: string; doc: DescriptionNode | null; attachments: TalkAttachmentDto[] };
export function talkDraft(value: string, members: ProjectMemberDto[], rich: boolean): TalkDraft {
  if (value.startsWith(PREFIX)) {
    try { const d = JSON.parse(value.slice(PREFIX.length)); if (d.doc) d.doc = normalizeDescriptionLinks(d.doc); if ((!d.doc || validDescription(d.doc)) && typeof d.text === 'string' && Array.isArray(d.attachments)) return d; } catch { /* alten Text erhalten */ }
  }
  const text = toBody(value, members);
  return { text, doc: rich ? commentDocument(text) : null, attachments: [] };
}
export function encodeTalkDraft(d: TalkDraft) { return (d.doc ? descriptionText(d.doc) : d.text).trim() || d.attachments.length ? PREFIX + JSON.stringify(d) : ''; }
export function talkPayload(value: string, members: ProjectMemberDto[], rich = true) {
  const d = talkDraft(value, members, rich);
  return { body: (d.doc ? descriptionText(d.doc) : toBody(d.text, members)).trim(), bodyDoc: rich ? d.doc : undefined, attachments: d.attachments, attachmentIds: d.attachments.map(a => a.id) };
}
export function existingTalkDraft(x: { body: string; bodyDoc?: DescriptionNode | null; attachments?: TalkAttachmentDto[] }, rich: boolean) { return encodeTalkDraft({ text: x.body, doc: rich ? x.bodyDoc ?? commentDocument(x.body) : null, attachments: x.attachments ?? [] }); }
/** Abgelehnte Ausgangskorb-Einträge zurück in den passenden Entwurf, einschließlich Dateien und Formatierung. */
export function recoverTalkDraft(key: string, value: { body: string; title?: string; bodyDoc?: DescriptionNode | null; attachments?: TalkAttachmentDto[] }, rich: boolean) {
  if (value.title && key.endsWith(':new:body')) { const titleKey = key.replace(/:body$/, ':title'); if (!drafts.get<string>(titleKey)) drafts.replaceText(titleKey, value.title); }
  const current = talkDraft(drafts.get<string>(key) ?? '', [], rich);
  const incoming = talkDraft(existingTalkDraft(value, rich), [], rich);
  drafts.replaceText(key, encodeTalkDraft({ text: [current.text, incoming.text].filter(Boolean).join('\n'), doc: rich ? { type: 'doc', content: [...current.doc?.content ?? [], ...incoming.doc?.content ?? []] } : null, attachments: [...new Map([...current.attachments, ...incoming.attachments].map(a => [a.id, a])).values()] }));
}
