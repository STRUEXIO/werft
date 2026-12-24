import type { Editor } from '@tiptap/react';
import { CellSelection, findTable, TableMap } from '@tiptap/pm/tables';

/**
 * ADR 0128 (Nachprüfung 0.111 U05): Tabellenbedienung ohne Ziehen – Spaltenbreite per Menü, Breiten zurücksetzen
 * (volle Breite), Ausrichtung und Hervorhebung für die gewählten Zellen. Alles als EINE Änderung im Dokument.
 */
const STEP = 40;
const MIN = 90;

/** Spalte, in der die Auswahl steht (bei Zellauswahl: die erste) */
function columnAt(editor: Editor) {
  const { state } = editor;
  const table = findTable(state.selection.$from);
  if (!table) return null;
  const map = TableMap.get(table.node);
  const sel = state.selection;
  const cellPos = sel instanceof CellSelection ? sel.$anchorCell.pos : (() => {
    const $p = sel.$from;
    for (let d = $p.depth; d > 0; d--) if ($p.node(d).type.spec.tableRole === 'cell' || $p.node(d).type.spec.tableRole === 'header_cell') return $p.before(d);
    return null;
  })();
  if (cellPos === null) return null;
  const rect = map.findCell(cellPos - table.start);
  return { table, map, col: rect.left };
}

/** Breite der Spalte ändern (alle Zellen der Spalte); ohne bisherige Breite ab der gemessenen Breite */
export function resizeColumn(editor: Editor, dir: 1 | -1) {
  const at = columnAt(editor);
  if (!at) return;
  const { table, map, col } = at;
  const tr = editor.state.tr;
  const seen = new Set<number>();
  let current: number | null = null;
  for (let row = 0; row < map.height; row++) {
    const pos = map.map[row * map.width + col]!;
    const cell = table.node.nodeAt(pos);
    const w = (cell?.attrs.colwidth as number[] | null)?.[0];
    if (w) current = w;
  }
  if (current === null) {
    const dom = editor.view.nodeDOM(table.start + map.map[col]!) as HTMLElement | null;
    current = Math.round(dom?.getBoundingClientRect().width ?? 160);
  }
  const next = Math.max(MIN, current + dir * STEP);
  for (let row = 0; row < map.height; row++) {
    const pos = map.map[row * map.width + col]!;
    if (seen.has(pos)) continue;
    seen.add(pos);
    const cell = table.node.nodeAt(pos)!;
    const colspan = (cell.attrs.colspan as number) ?? 1;
    const widths = [...((cell.attrs.colwidth as number[] | null) ?? Array(colspan).fill(0))];
    widths[Math.max(0, col - map.findCell(pos).left)] = next;
    tr.setNodeMarkup(table.start + pos, undefined, { ...cell.attrs, colwidth: widths.map((x) => x || next) });
  }
  editor.view.dispatch(tr);
}

/** Alle Spaltenbreiten zurücksetzen – die Tabelle nimmt wieder die volle Breite ein */
export function resetWidths(editor: Editor) {
  const table = findTable(editor.state.selection.$from);
  if (!table) return;
  const tr = editor.state.tr;
  table.node.descendants((node, pos) => {
    if (node.attrs.colwidth) tr.setNodeMarkup(table.start + pos, undefined, { ...node.attrs, colwidth: null });
    return node.type.spec.tableRole !== 'cell' && node.type.spec.tableRole !== 'header_cell';
  });
  editor.view.dispatch(tr);
}

export const setAlign = (editor: Editor, align: 'left' | 'center' | 'right' | null) => editor.chain().focus().setCellAttribute('align', align).run();
export const toggleHighlight = (editor: Editor) => {
  const sel = editor.state.selection;
  const $p = sel.$from;
  let on = false;
  for (let d = $p.depth; d > 0; d--) if ($p.node(d).type.spec.tableRole?.includes('cell')) on = !!$p.node(d).attrs.highlight;
  return editor.chain().focus().setCellAttribute('highlight', !on).run();
};
