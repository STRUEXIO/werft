import { COMMENT_KINDS, type CommentProtocol, type CommentQuote, type JournalKind } from '@werft/contracts';
import { normalizeDescriptionLinks, validDescription, descriptionText } from '@werft/domain';
export const emptyProtocol: CommentProtocol = { kind: 'comment', expectation: '', result: '', status: 'pending' };
export const emptyQuote: CommentQuote = { contactId: null, name: '', occurredOn: null, origin: '', note: '', attachmentIds: [] };
export function commentJournalKind(kind: CommentProtocol['kind']): JournalKind {
  return kind === 'comment' ? 'update' : kind;
}
export const quoteSearchText = (q?: CommentQuote) => q ? [q.name, q.origin, q.note].join(' ') : '';
export function protocolDraft(value: string, fallback?: CommentProtocol | null): CommentProtocol {
  try { const p = JSON.parse(value); if (p && COMMENT_KINDS.includes(p.kind) && typeof p.expectation === 'string' && typeof p.result === 'string' && ['pending', 'passed', 'failed', 'blocked'].includes(p.status)) {
    for (const field of ['expectation', 'result'] as const) {
      const key = field + 'Doc';
      if (!p[key]) continue;
      const doc = normalizeDescriptionLinks(p[key]);
      if (validDescription(doc)) { p[key] = doc; p[field] = descriptionText(doc).trim(); }
      else delete p[key]; // Vorhandenen Klartext aus älteren/unvollständigen Entwürfen erhalten.
    }
    if (p.quote) {
      p.quote = { ...emptyQuote, ...p.quote };
      if (p.quote.noteDoc) {
        const doc = normalizeDescriptionLinks(p.quote.noteDoc);
        if (validDescription(doc)) { p.quote.noteDoc = doc; p.quote.note = descriptionText(doc).trim(); }
        else delete p.quote.noteDoc;
      }
    }
    return p;
  } } catch { /* leerer oder alter Entwurf */ }
  return fallback ?? emptyProtocol;
}
