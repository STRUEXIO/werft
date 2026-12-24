import { Fragment, Slice, type Node as PMNode } from '@tiptap/pm/model';
import { TextSelection, type Command } from '@tiptap/pm/state';

/**
 * ADR 0367 (0.370.1): code block only from the marked lines – not from the whole paragraph. Lines are separated
 * by paragraphs or soft wraps (Shift+Enter, pasted text). Without marking, the line with the cursor applies.
 * The paragraph is divided around the code block; mentions are transferred to “@Name” text instead of being
 * lost. `leafText` provides the text for inline nodes (wrap, mention, image).
 */
export function codeBlockFromSelection(leafText: (node: PMNode) => string): Command {
  return (state, dispatch) => {
    const { schema, selection } = state;
    const code = schema.nodes.codeBlock, para = schema.nodes.paragraph;
    const { $from, $to } = selection;
    if (!code || !para || !$from.parent.isTextblock || !$to.parent.isTextblock || $from.parent.type === code) return false;
    // Extend to line boundaries; the change at the border is removed with
    let from = $from.start(), inFrom = from;
    $from.parent.forEach((child, offset) => {
      const pos = $from.start() + offset;
      if (child.type.name === 'hardBreak' && pos < $from.pos) { from = pos; inFrom = pos + child.nodeSize; }
    });
    let to = $to.end(), inTo = to, found = false;
    $to.parent.forEach((child, offset) => {
      const pos = $to.start() + offset;
      if (!found && child.type.name === 'hardBreak' && pos >= $to.pos) { found = true; inTo = pos; to = pos + child.nodeSize; }
    });
    // Do not leave blank lines on the edge (several turns) as empty lines – the code block has its own distance
    while (from > $from.start() && state.doc.resolve(from).nodeBefore?.type.name === 'hardBreak') from -= 1;
    while (to < $to.end() && state.doc.resolve(to).nodeAfter?.type.name === 'hardBreak') to += 1;
    if (!dispatch) return true;
    const text = state.doc.textBetween(inFrom, inTo, '\n', leafText);
    const block = code.create(null, text ? schema.text(text) : null);
    const tr = state.tr.replace(from, to, new Slice(Fragment.from([para.create(), block, para.create()]), 1, 1));
    // Remove empty left/right (only if something comes afterwards – otherwise you can continue writing)
    let codePos = $from.before();
    const left = tr.doc.nodeAt(codePos);
    if (left && left.type !== code) {
      if (left.isTextblock && left.content.size === 0) tr.delete(codePos, codePos + left.nodeSize);
      else codePos += left.nodeSize;
    }
    const placed = tr.doc.nodeAt(codePos);
    if (placed?.type === code) {
      const rightPos = codePos + placed.nodeSize, right = tr.doc.nodeAt(rightPos), $right = tr.doc.resolve(rightPos);
      if (right?.type === para && right.content.size === 0 && $right.index() < $right.parent.childCount - 1) tr.delete(rightPos, rightPos + right.nodeSize);
      tr.setSelection(TextSelection.create(tr.doc, codePos + 1 + placed.content.size));
    }
    dispatch(tr.scrollIntoView());
    return true;
  };
}

/** Codeblock back to a paragraph – rows remain as wrappers (instead of coinciding to a row). */
export const codeBlockToParagraph: Command = (state, dispatch) => {
  const { schema, selection: { $from } } = state;
  const para = schema.nodes.paragraph, br = schema.nodes.hardBreak;
  if (!para || !br || $from.parent.type.name !== 'codeBlock') return false;
  if (!dispatch) return true;
  const lines = $from.parent.textContent.split('\n');
  const inline = lines.flatMap((line, i) => [...(i ? [br.create()] : []), ...(line ? [schema.text(line)] : [])]);
  const pos = $from.before();
  const tr = state.tr.replaceWith(pos, pos + $from.parent.nodeSize, para.create(null, inline));
  tr.setSelection(TextSelection.create(tr.doc, pos + 1 + $from.parentOffset)); // “\n” and upheaval are both 1 character long
  dispatch(tr.scrollIntoView());
  return true;
};
