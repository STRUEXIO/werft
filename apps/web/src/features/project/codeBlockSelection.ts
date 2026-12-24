import { Fragment, Slice, type Node as PMNode } from '@tiptap/pm/model';
import { TextSelection, type Command } from '@tiptap/pm/state';

/**
 * ADR 0367 (0.370.1): Codeblock nur aus den markierten Zeilen – nicht aus dem ganzen Absatz.
 * Zeilen sind durch Absätze oder weiche Umbrüche (Shift+Enter, eingefügter Text) getrennt. Ohne Markierung gilt die
 * Zeile mit dem Cursor. Der Absatz wird um den Codeblock herum aufgeteilt; Erwähnungen werden zu „@Name“-Text statt
 * verloren zu gehen. `leafText` liefert den Text für Inline-Knoten (Umbruch, Erwähnung, Bild).
 */
export function codeBlockFromSelection(leafText: (node: PMNode) => string): Command {
  return (state, dispatch) => {
    const { schema, selection } = state;
    const code = schema.nodes.codeBlock, para = schema.nodes.paragraph;
    const { $from, $to } = selection;
    if (!code || !para || !$from.parent.isTextblock || !$to.parent.isTextblock || $from.parent.type === code) return false;
    // Auf Zeilengrenzen erweitern; der Umbruch an der Grenze wird mit entfernt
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
    // Leerzeilen am Rand (mehrere Umbrüche) nicht als leere Zeilen stehen lassen – der Codeblock hat eigenen Abstand
    while (from > $from.start() && state.doc.resolve(from).nodeBefore?.type.name === 'hardBreak') from -= 1;
    while (to < $to.end() && state.doc.resolve(to).nodeAfter?.type.name === 'hardBreak') to += 1;
    if (!dispatch) return true;
    const text = state.doc.textBetween(inFrom, inTo, '\n', leafText);
    const block = code.create(null, text ? schema.text(text) : null);
    const tr = state.tr.replace(from, to, new Slice(Fragment.from([para.create(), block, para.create()]), 1, 1));
    // Leere Reste links/rechts entfernen (rechts nur, wenn danach noch etwas kommt – sonst kann man weiterschreiben)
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

/** Codeblock zurück in einen Absatz – Zeilen bleiben als Umbrüche erhalten (statt zu einer Zeile zusammenzufallen). */
export const codeBlockToParagraph: Command = (state, dispatch) => {
  const { schema, selection: { $from } } = state;
  const para = schema.nodes.paragraph, br = schema.nodes.hardBreak;
  if (!para || !br || $from.parent.type.name !== 'codeBlock') return false;
  if (!dispatch) return true;
  const lines = $from.parent.textContent.split('\n');
  const inline = lines.flatMap((line, i) => [...(i ? [br.create()] : []), ...(line ? [schema.text(line)] : [])]);
  const pos = $from.before();
  const tr = state.tr.replaceWith(pos, pos + $from.parent.nodeSize, para.create(null, inline));
  tr.setSelection(TextSelection.create(tr.doc, pos + 1 + $from.parentOffset)); // „\n“ und Umbruch sind beide 1 Zeichen lang
  dispatch(tr.scrollIntoView());
  return true;
};
