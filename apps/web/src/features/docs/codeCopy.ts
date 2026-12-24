import { Extension, getMarkRange } from '@tiptap/core';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import type { Node as PMNode } from '@tiptap/pm/model';
import { copyButton, copyWithFeedback } from './codeCopyDom.js';

/**
 * ADR 0251: Copying from code blocks and inline code in notes. - Each code block has a button "Copy" (editing
 * and reading; not part of the document). - Inline code: copies a click when reading; a small button appears
 * behind the code when editing it - Click for editing remains possible. - Code is not checked for spelling.
 */
/** Text of the code block in which the decoration is written – read at click time (copy of others included) */
function blockTextAt(view: EditorView, getPos: () => number | undefined) {
  const pos = getPos();
  if (pos == null) return '';
  const parent = view.state.doc.resolve(pos).parent;
  return parent.type.name === 'codeBlock' ? parent.textContent : '';
}

const perDoc = new WeakMap<PMNode, Decoration[]>();

function decorate(state: EditorState, editable: boolean): DecorationSet {
  const codeMark = state.schema.marks.code;
  // Block and spelling decorations are attached to the document only – calculate once per version
  let base = perDoc.get(state.doc);
  if (!base) perDoc.set(state.doc, (base = blockDecorations(state)));
  const decos = [...base];
  if (editable && codeMark) {
    // When editing: button behind the inline code in which the stamp is placed
    const { $from, empty, from, to } = state.selection;
    const range = getMarkRange($from, codeMark);
    if (range && (empty || (from >= range.from && to <= range.to))) {
      const text = state.doc.textBetween(range.from, range.to);
      decos.push(Decoration.widget(range.to, () => copyButton('inline', () => text), { side: 1, ignoreSelection: true, key: `code-copy-inline-${range.from}-${text}`, stopEvent: () => true }));
    }
  }
  return DecorationSet.create(state.doc, decos);
}

function blockDecorations(state: EditorState): Decoration[] {
  const decos: Decoration[] = [];
  const codeMark = state.schema.marks.code;
  state.doc.descendants((node: PMNode, pos: number) => {
    if (node.type.name === 'codeBlock') {
      decos.push(Decoration.node(pos, pos + node.nodeSize, { spellcheck: 'false', class: 'has-code-copy' }));
      decos.push(Decoration.widget(pos + 1, (view, getPos) => copyButton('block', () => blockTextAt(view, getPos)), { side: -1, ignoreSelection: true, key: `code-copy-${pos}`, stopEvent: () => true }));
      return false;
    }
    if (node.isText && codeMark && codeMark.isInSet(node.marks)) decos.push(Decoration.inline(pos, pos + node.nodeSize, { spellcheck: 'false' }));
    return true;
  });
  return decos;
}

export const CodeCopy = Extension.create({
  name: 'werftCodeCopy',
  addProseMirrorPlugins() {
    const key = new PluginKey('werftCodeCopy');
    return [
      new Plugin({
        key,
        props: {
          decorations: (state) => decorate(state, this.editor.isEditable),
          // Read: a click on inline code copies it
          handleClick: (view, pos, event) => {
            if (view.editable) return false;
            const codeMark = view.state.schema.marks.code;
            if (!codeMark || !(event.target as HTMLElement | null)?.closest?.('code')) return false;
            const range = getMarkRange(view.state.doc.resolve(pos), codeMark);
            if (!range) return false;
            void copyWithFeedback(view.state.doc.textBetween(range.from, range.to));
            return true;
          },
        },
      }),
    ];
  },
});

