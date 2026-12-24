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

describe('Code block from the marker', () => {
  const intro = [t('Ok, gefunden. Sollten '), { type: 'mention', attrs: { id: 'cursor-peer' } }, t(' haben. Prüfung:')];
  const mixed = [{ type: 'paragraph', content: [...intro, br, br, t('root@rs1# docker exec app'), br, t('Newsletter versendet: 7 von 44')] }];

  it('converts only the marked lines of a paragraph with changes – the text before it remains the paragraph and mention', () => {
    const out = run(mixed, d => [posOf(d, 'root@'), posOf(d, '44') + 2]);
    expect(out.map(b => b.type)).toEqual(['paragraph', 'codeBlock', 'paragraph']);
    expect(out[0]!.content!.some(c => c.type === 'mention')).toBe(true);
    expect(out[0]!.content!.at(-1)).toEqual(t(' haben. Prüfung:')); // No empty line before the code block
    expect(out[1]!.content).toEqual([{ type: 'text', text: 'root@rs1# docker exec app\nNewsletter versendet: 7 von 44' }]);
  });

  it('extends a partial mark to whole lines and leaves the rest afterwards', () => {
    const out = run([{ type: 'paragraph', content: [t('vorher'), br, t('ls -la'), br, t('nachher')] }], d => [posOf(d, '-la'), posOf(d, '-la') + 1]);
    expect(out).toEqual([
      { type: 'paragraph', content: [t('vorher')] },
      { type: 'codeBlock', attrs: { language: null }, content: [t('ls -la')] },
      { type: 'paragraph', content: [t('nachher')] },
    ]);
  });

  it('without marking: only the cursor line; a separate paragraph becomes a complete code block', () => {
    const out = run([{ type: 'paragraph', content: [t('Text')] }, { type: 'paragraph', content: [t('npm i')] }, { type: 'paragraph', content: [t('Ende')] }], d => [posOf(d, 'npm') + 2, posOf(d, 'npm') + 2]);
    expect(out.map(b => b.type)).toEqual(['paragraph', 'codeBlock', 'paragraph']);
    expect(out[1]!.content).toEqual([t('npm i')]);
  });

  it('Over several paragraphs: a code block with line breaks; mentions become @Name instead of disappearing', () => {
    const out = run([{ type: 'paragraph', content: [t('a '), { type: 'mention', attrs: { id: 'sven' } }] }, { type: 'paragraph', content: [t('b')] }], d => [1, d.content.size - 1]);
    expect(out[0]).toEqual({ type: 'codeBlock', attrs: { language: null }, content: [t('a @sven\nb')] });
  });

  it('Switch back: code block becomes paragraph, lines remain as breaks', () => {
    const doc = schema.nodeFromJSON({ type: 'doc', content: [{ type: 'codeBlock', content: [t('a\n\nb')] }] });
    let state = EditorState.create({ doc });
    state = state.apply(state.tr.setSelection(TextSelection.create(doc, 3)));
    let next = state;
    expect(codeBlockToParagraph(state, tr => { next = state.apply(tr); })).toBe(true);
    expect(next.doc.toJSON().content).toEqual([{ type: 'paragraph', content: [t('a'), br, br, t('b')] }]);
    expect(next.selection.from).toBe(3);
  });
});
