import { beforeEach, expect, it, vi } from 'vitest';
import { descriptionFromText, descriptionText } from '@werft/domain';
const values = vi.hoisted(() => new Map<string, string>());
vi.mock('../../platform/drafts.js', () => ({ drafts: { get: (key: string) => values.get(key), clear: (key: string) => values.delete(key), replaceText: (key: string, value: string) => values.set(key, value) } }));
import { clearConfirmedCommentDraft, commentDocument, commentDraft, recoverCommentDraft } from './commentDocuments.js';
import { protocolDraft, emptyQuote, commentJournalKind } from './commentProtocol.js';
beforeEach(() => values.clear());
it('stellt abgewiesene Formatierung neben einem neuen Entwurf wieder her', () => {
  values.set('comment:1', commentDraft(descriptionFromText('Neue Eingabe')));
  const failed = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Nicht gesendet', marks: [{ type: 'bold' }] }] }] };
  recoverCommentDraft('comment:1', 'Nicht gesendet', failed);
  const doc = commentDocument(values.get('comment:1')!);
  expect(descriptionText(doc)).toBe('Neue Eingabe\nNicht gesendet');
  expect(JSON.stringify(doc)).toContain('bold');
});
it('eine verspätete Bestätigung löscht keinen neueren Bearbeitungsentwurf', () => {
  values.set('comment-edit:ignored', 'x');
  values.set('comment-edit.1', commentDraft(descriptionFromText('Neu')));
  clearConfirmedCommentDraft('1', 'Alt', descriptionFromText('Alt'));
  expect(descriptionText(commentDocument(values.get('comment-edit.1')!))).toBe('Neu');
  clearConfirmedCommentDraft('1', 'Neu', descriptionFromText('Neu'));
  expect(values.has('comment-edit.1')).toBe(false);
});
it('alte Textentwürfe werden nicht als HTML oder zufälliges JSON interpretiert', () => {
  const text = '<b>Text</b> {"type":"doc"}';
  expect(descriptionText(commentDocument(text))).toBe(text);
  expect(commentDocument('Hallo <@person-1>').content?.[0]?.content?.[1]?.type).toBe('mention');
});

it('stellt einen älteren E-Mail-Entwurf als formatierten Kommentar wieder her', () => {
  const doc={type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'Website',marks:[{type:'link',attrs:{href:'https://example.org',class:'moz-txt-link-freetext',target:'_self'}}]}]}]};
  const restored=commentDocument('\u001ewerft-comment-v1:'+JSON.stringify(doc));
  expect(descriptionText(restored)).toBe('Website');
  expect(restored.content?.[0]?.content?.[0]?.marks?.[0]?.attrs?.target).toBe('_blank');
});

it('erhält Prüffelder bei abgelehnten und zwischenzeitlich weitergeschriebenen Einträgen', () => {
 const key = 'comment.1', failed = { kind: 'test', expectation: 'Erwartung alt', result: 'Ergebnis alt', status: 'failed' } as const;
 values.set(key, commentDraft(descriptionFromText('Neue Durchführung')));
 values.set(key + ':protocol', JSON.stringify({ ...failed, result: 'Ergebnis neu' }));
 recoverCommentDraft(key, 'Alte Durchführung', undefined, failed);
 expect(descriptionText(commentDocument(values.get(key)!))).toContain('Ergebnis neu');
 expect(JSON.parse(values.get(key + ':protocol')!)).toEqual(failed);
});
it('bestätigt nur die tatsächlich gesendeten Prüffelder', () => {
 const old = { kind: 'test', expectation: 'x', result: '', status: 'pending' } as const;
 values.set('comment-edit.1:protocol', JSON.stringify({ ...old, result: 'Neu' }));
 clearConfirmedCommentDraft('1', 'Alt', undefined, old);
 expect(values.get('comment-edit.1:protocol')).toContain('Neu');
});
it('erhält formatierte neue Prüffelder bei abgelehntem Versand und bereinigt alte Linkattribute', () => {
 const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Neue Beobachtung', marks: [{ type: 'bold' }, { type: 'link', attrs: { href: 'https://example.org', class: 'mail-link', target: '_self' } }] }] }] };
 const failed = { kind: 'test', expectation: 'Alt', result: '', status: 'pending' } as const;
 values.set('comment.1:protocol', JSON.stringify({ ...failed, result: 'Veraltet', resultDoc: doc }));
 const restored = protocolDraft(values.get('comment.1:protocol')!);
 expect(restored.result).toBe('Neue Beobachtung');
 expect(JSON.stringify(restored.resultDoc)).not.toContain('mail-link');
 recoverCommentDraft('comment.1', 'Abgewiesener Text', undefined, failed);
 const recovered = commentDocument(values.get('comment.1')!);
 expect(descriptionText(recovered)).toContain('Neue Beobachtung');
 expect(JSON.stringify(recovered)).toContain('bold');
});

it('bewahrt Quellen und Einordnung eines neueren Zitatentwurfs bei abgelehntem Versand', () => {
 const failed = { kind: 'quote', expectation: '', result: '', status: 'pending', quote: { ...emptyQuote, name: 'Alte Quelle', attachmentIds: ['a'] } } as const;
 const old = { ...failed, quote: { ...failed.quote, attachmentIds: ['a'] } };
 values.set('quote:1:protocol', JSON.stringify({ ...old, quote: { ...emptyQuote, name: 'Neue Quelle', note: 'Neue Einordnung', attachmentIds: ['b'] } }));
 recoverCommentDraft('quote:1', 'Alter Originaltext', undefined, old);
 expect(descriptionText(commentDocument(values.get('quote:1')!))).toContain('Neue Quelle');
 expect(descriptionText(commentDocument(values.get('quote:1')!))).toContain('Neue Einordnung');
 expect(protocolDraft(values.get('quote:1:protocol')!).quote?.attachmentIds).toEqual(['a','b']);
});
it('erhält die fachlichen Arten bei der Journalübernahme', () => {
 for (const kind of ['test','insight','quote','decision','update'] as const) expect(commentJournalKind(kind)).toBe(kind);
 expect(commentJournalKind('comment')).toBe('update');
});
