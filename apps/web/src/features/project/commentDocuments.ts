import { protocolDraft } from './commentProtocol.js';
import type { CommentProtocol } from '@werft/contracts';
import { normalizeDescriptionLinks, descriptionFromText, descriptionText, serializeDescription, validDescription, type DescriptionNode } from '@werft/domain';
import { drafts } from '../../platform/drafts.js';
const PREFIX = '\u001ewerft-comment-v1:';
export function commentDocument(value: string): DescriptionNode {
  if (value.startsWith(PREFIX)) {
    try { const doc = normalizeDescriptionLinks(JSON.parse(value.slice(PREFIX.length))); if (validDescription(doc)) return doc; } catch { /* alten Entwurf als Text erhalten */ }
  }
  const doc = descriptionFromText(value);
  for (const paragraph of doc.content ?? []) {
    const text = paragraph.content?.[0]?.text ?? '';
    paragraph.content = text.split(/(<@[A-Za-z0-9_-]{1,100}>)/g).filter(Boolean).map(part => /^<@[^>]+>$/.test(part) ? { type: 'mention', attrs: { id: part.slice(2, -1) } } : { type: 'text', text: part });
  }
  return doc;
}
export const commentDraft = (doc: DescriptionNode): string => descriptionText(doc).trim() ? PREFIX + serializeDescription(doc) : '';
export function recoverCommentDraft(key: string, body: string, doc?: DescriptionNode | null, protocol?: CommentProtocol | null) {
  const previous = protocolDraft(drafts.get<string>(key + ':protocol') ?? '');
  const changed = protocol && JSON.stringify(previous) !== JSON.stringify(protocol);
  const preserved = changed ? (previous.kind === 'test'
    ? [previous.expectationDoc ?? commentDocument(previous.expectation), previous.resultDoc ?? commentDocument(previous.result)]
    : previous.kind === 'quote' && previous.quote ? [descriptionFromText([previous.quote.name, previous.quote.occurredOn, previous.quote.origin].filter(Boolean).join(' · ')), previous.quote.noteDoc ?? commentDocument(previous.quote.note)] : [])
    .flatMap(d => descriptionText(d).trim() ? d.content ?? [] : []) : [];
  const recovered = protocol?.quote && previous.quote ? { ...protocol, quote: { ...protocol.quote, attachmentIds: [...new Set([...protocol.quote.attachmentIds, ...previous.quote.attachmentIds])].slice(0, 30) } } : protocol;
  if (recovered) drafts.replaceText(key + ':protocol', JSON.stringify(recovered));
  const current = commentDocument(drafts.get<string>(key) ?? '');
  const failed = doc ?? commentDocument(body);
  drafts.replaceText(key, commentDraft({ type: 'doc', content: [...(descriptionText(current).trim() ? current.content ?? [] : []), ...preserved, ...failed.content ?? []] }));
}
export function clearConfirmedCommentDraft(id: string, body: string, doc?: DescriptionNode | null, protocol?: CommentProtocol | null) {
  const key = `comment-edit.${id}`, pending = drafts.get<string>(key);
  if (protocol && drafts.get<string>(key + ':protocol') === JSON.stringify(protocol)) drafts.clear(key + ':protocol');
  if (pending && serializeDescription(commentDocument(pending)) === serializeDescription(doc ?? commentDocument(body))) drafts.clear(key);
}
