import type { Fragment, Node as PmNode } from '@tiptap/pm/model';

/**
 * ADR 0369 (0.371.4): note content as plain text for the AI – with structure. Plain `textBetween` turned every table
 * cell into its own paragraph, so rows and columns were lost. Here tables become Markdown tables (one row per line,
 * cells separated by „|“), headings get „#“, lists „-“ / „1.“ / „[ ]“, quotes and callouts „>“, code stays fenced.
 * Inline content (mentions, hard breaks, dates) uses the editor's own text of each node.
 */
export function fragmentText(content: Fragment): string {
  const out: string[] = [];
  content.forEach((n) => {
    const t = blockText(n, '');
    if (t.trim()) out.push(t);
  });
  return out.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
}

function inline(n: PmNode): string {
  return n.textBetween(0, n.content.size, '\n', (leaf) => (leaf.type.name === 'hardBreak' ? '\n' : (leaf.type.spec.leafText?.(leaf) ?? leaf.textContent ?? '')));
}

function cellText(cell: PmNode): string {
  const parts: string[] = [];
  cell.forEach((b) => {
    const t = blockText(b, '').replace(/\s*\n\s*/g, ' ').trim();
    if (t) parts.push(t);
  });
  return parts.join(' / ').replace(/\|/g, '\\|');
}

function tableText(table: PmNode): string {
  const rows: string[][] = [];
  let headerRow = false;
  table.forEach((row, _o, i) => {
    const cells: string[] = [];
    let allHeader = row.childCount > 0;
    row.forEach((cell) => {
      cells.push(cellText(cell));
      if (cell.type.name !== 'tableHeader') allHeader = false;
      // a spanned cell keeps its columns so the following cells stay under their headings
      for (let k = 1; k < ((cell.attrs.colspan as number | undefined) ?? 1); k++) cells.push('');
    });
    if (i === 0) headerRow = allHeader;
    rows.push(cells);
  });
  if (!rows.length) return '';
  const width = Math.max(...rows.map((r) => r.length));
  const line = (r: string[]) => `| ${[...r, ...Array<string>(width - r.length).fill('')].join(' | ')} |`;
  const lines = rows.map(line);
  // Markdown needs a separator under the first row; without a header row it stays a plain first row
  if (!headerRow) lines.unshift(line(Array<string>(width).fill('')));
  lines.splice(1, 0, `|${' --- |'.repeat(width)}`);
  return lines.join('\n');
}

function listText(list: PmNode, indent: string): string {
  const ordered = list.type.name === 'orderedList';
  const task = list.type.name === 'taskList';
  const start = (list.attrs.start as number | undefined) ?? 1;
  const items: string[] = [];
  list.forEach((item, _o, i) => {
    const mark = task ? `- [${item.attrs.checked ? 'x' : ' '}] ` : ordered ? `${start + i}. ` : '- ';
    const inner: string[] = [];
    item.forEach((b) => {
      const t = blockText(b, indent + '  ');
      if (t.trim()) inner.push(t);
    });
    const [first = '', ...rest] = inner;
    items.push(`${indent}${mark}${first.trimStart()}${rest.length ? `\n${rest.join('\n')}` : ''}`);
  });
  return items.join('\n');
}

function blockText(n: PmNode, indent: string): string {
  const name = n.type.name;
  if (name === 'table') return tableText(n);
  if (name === 'bulletList' || name === 'orderedList' || name === 'taskList') return listText(n, indent);
  if (name === 'heading') return `${'#'.repeat((n.attrs.level as number | undefined) ?? 2)} ${inline(n).trim()}`;
  if (name === 'codeBlock') return `\`\`\`\n${n.textContent}\n\`\`\``;
  if (name === 'horizontalRule') return '---';
  if (n.isTextblock) {
    const t = inline(n).trim();
    return t ? indent + t.replace(/\n/g, `\n${indent}`) : '';
  }
  if (n.isLeaf) return n.type.spec.leafText?.(n) ?? '';
  // blockquote, callout, details and other wrappers: their blocks, quoted
  const inner = fragmentText(n.content);
  if (!inner) return '';
  return name === 'blockquote' || name === 'werftCallout' ? inner.split('\n').map((l) => `> ${l}`.trimEnd()).join('\n') : inner;
}

/** The whole document */
export function docText(doc: PmNode): string {
  return fragmentText(doc.content);
}
