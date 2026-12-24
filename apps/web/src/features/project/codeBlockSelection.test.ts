import { describe, expect, it } from 'vitest';
import { getSchema, Node } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { codeBlockFromSelection, codeBlockToParagraph } from './codeBlockSelection.js';

const Mention = Node.create({ name: 'mention', group: 'inline', inline: true, atom: true, addAttributes: () => ({ id: { default: null } }) });
const schema = getSchema([StarterKit.configure({ underline: false }), Mention]);
const leaf = (n: { type: { name: string }; attrs: Record<string, unknown> }) => n.type.name === 'hardBreak' ? '\n' : n.type.name === 'mention' ? `@${String(n.attrs.id)}` : '';
const t = (text: string) => ({ type: 'text', text });
const br = { type: 'hardBreak' };

function run(content: unknown[], pick: (doc: EditorState['doc']) => [number, number]) {
  const doc = schema.nodeFromJSON({ type: 'doc', content });
  let state = EditorState.create({ doc });
  const [a, b] = pick(doc);
  state = state.apply(state.tr.setSelection(TextSelection.create(doc, a, b)));
  let next = state;
  expect(codeBlockFromSelection(leaf as never)(state, tr => { next = state.apply(tr); })).toBe(true);
  return next.doc.toJSON().content as { type: string; content?: { type: string; text?: string; attrs?: Record<string, unknown> }[] }[];
}
const posOf = (doc: EditorState['doc'], needle: string) => { let at = -1; doc.descendants((n, pos) => { if (at < 0 && n.isText && n.text!.includes(needle)) at = pos + n.text!.indexOf(needle); }); return at; };

describe('Codeblock aus der Markierung', () => {
  const intro = [t('Ok, gefunden. Sollten '), { type: 'mention', attrs: { id: 'cursor-peer' } }, t(' haben. Prüfung:')];
  const mixed = [{ type: 'paragraph', content: [...intro, br, br, t('root@rs1# docker exec app'), br, t('Newsletter versendet: 7 von 44')] }];

  it('wandelt nur die markierten Zeilen eines Absatzes mit Umbrüchen um – der Text davor bleibt Absatz samt Erwähnung', () => {
    const out = run(mixed, d => [posOf(d, 'root@'), posOf(d, '44') + 2]);
    expect(out.map(b => b.type)).toEqual(['paragraph', 'codeBlock', 'paragraph']);
    expect(out[0]!.content!.some(c => c.type === 'mention')).toBe(true);
    expect(out[0]!.content!.at(-1)).toEqual(t(' haben. Prüfung:')); // keine leere Zeile vor dem Codeblock
    expect(out[1]!.content).toEqual([{ type: 'text', text: 'root@rs1# docker exec app\nNewsletter versendet: 7 von 44' }]);
  });

  it('erweitert eine Teilmarkierung auf ganze Zeilen und lässt den Rest danach stehen', () => {
    const out = run([{ type: 'paragraph', content: [t('vorher'), br, t('ls -la'), br, t('nachher')] }], d => [posOf(d, '-la'), posOf(d, '-la') + 1]);
    expect(out).toEqual([
      { type: 'paragraph', content: [t('vorher')] },
      { type: 'codeBlock', attrs: { language: null }, content: [t('ls -la')] },
      { type: 'paragraph', content: [t('nachher')] },
    ]);
  });

  it('ohne Markierung: nur die Cursorzeile; ein eigener Absatz wird komplett zum Codeblock', () => {
    const out = run([{ type: 'paragraph', content: [t('Text')] }, { type: 'paragraph', content: [t('npm i')] }, { type: 'paragraph', content: [t('Ende')] }], d => [posOf(d, 'npm') + 2, posOf(d, 'npm') + 2]);
    expect(out.map(b => b.type)).toEqual(['paragraph', 'codeBlock', 'paragraph']);
    expect(out[1]!.content).toEqual([t('npm i')]);
  });

  it('über mehrere Absätze: ein Codeblock mit Zeilenumbrüchen; Erwähnungen werden zu @Name statt zu verschwinden', () => {
    const out = run([{ type: 'paragraph', content: [t('a '), { type: 'mention', attrs: { id: 'sven' } }] }, { type: 'paragraph', content: [t('b')] }], d => [1, d.content.size - 1]);
    expect(out[0]).toEqual({ type: 'codeBlock', attrs: { language: null }, content: [t('a @sven\nb')] });
  });

  it('Zurückschalten: Codeblock wird Absatz, Zeilen bleiben als Umbrüche erhalten', () => {
    const doc = schema.nodeFromJSON({ type: 'doc', content: [{ type: 'codeBlock', content: [t('a\n\nb')] }] });
    let state = EditorState.create({ doc });
    state = state.apply(state.tr.setSelection(TextSelection.create(doc, 3)));
    let next = state;
    expect(codeBlockToParagraph(state, tr => { next = state.apply(tr); })).toBe(true);
    expect(next.doc.toJSON().content).toEqual([{ type: 'paragraph', content: [t('a'), br, br, t('b')] }]);
    expect(next.selection.from).toBe(3);
  });
});
