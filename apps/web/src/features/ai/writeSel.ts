import type { Editor } from '@tiptap/react';

export interface WriteSel {
  from: number;
  to: number;
  text: string;
}

/** Selected passage with paragraph breaks (the editor's own `textBetween` with a block separator) */
export function writeSel(editor: Editor, whole = false): WriteSel | null {
  const { empty } = editor.state.selection;
  let { from, to } = editor.state.selection;
  if (empty && !whole) return null;
  // 0.307: nothing selected in a short text (task description) → the whole text
  if (empty) [from, to] = [0, editor.state.doc.content.size];
  const text = editor.state.doc.textBetween(from, to, '\n\n').trim();
  return text.length >= 2 ? { from, to, text: text.slice(0, 8000) } : null;
}
