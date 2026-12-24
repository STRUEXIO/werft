/**
 * ADR 0339: a deliberately small PDF writer for generated records (inspection protocols): A4 pages, Helvetica /
 * Helvetica-Bold in WinAnsi (German umlauts, „“, –, €), word wrap, JPEG images (DCTDecode). No fonts to embed, no
 * dependencies. Not a layout engine – callers place blocks top to bottom.
 */
const A4 = { w: 595.28, h: 841.89 };
const MARGIN = 50;

/** Helvetica advance widths (1/1000 em) for WinAnsi 32–255; unknown → 556 */
const W: Record<number, number> = {};
const widths = '278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584'.split(',').map(Number);
widths.forEach((w, i) => (W[32 + i] = w));
const BOLD_FACTOR = 1.06;

/** Unicode → WinAnsi byte (cp1252) */
const CP1252: Record<number, number> = { 0x20ac: 0x80, 0x201a: 0x82, 0x201e: 0x84, 0x2026: 0x85, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97 };
function winAnsi(s: string): number[] {
  const out: number[] = [];
  for (const ch of s.normalize('NFC')) {
    const c = ch.codePointAt(0)!;
    if (c === 0x0a || c === 0x0d) continue;
    if (c < 0x80 || (c >= 0xa0 && c <= 0xff)) out.push(c);
    else if (CP1252[c]) out.push(CP1252[c]!);
    else if (c === 0x2192) out.push(0x2d, 0x3e); // →
    else out.push(0x3f);
  }
  return out;
}
const charW = (b: number) => W[b] ?? (b >= 0xc0 ? 667 : 556);
export function textWidth(s: string, size: number, bold = false) {
  return (winAnsi(s).reduce((n, b) => n + charW(b), 0) / 1000) * size * (bold ? BOLD_FACTOR : 1);
}
/** a string literal for a PDF text operator (WinAnsi, escaped) */
export const pdfString = (s: string) => `(${esc(winAnsi(s))})`;
function esc(bytes: number[]) {
  let s = '';
  for (const b of bytes) s += b === 0x28 || b === 0x29 || b === 0x5c ? '\\' + String.fromCharCode(b) : b < 32 || b > 126 ? '\\' + b.toString(8).padStart(3, '0') : String.fromCharCode(b);
  return s;
}
export function wrap(text: string, size: number, width: number, bold = false): string[] {
  const lines: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (textWidth(next, size, bold) <= width || !line) {
        // single overlong word: hard break
        if (!line && textWidth(word, size, bold) > width) {
          let part = '';
          for (const ch of word) {
            if (textWidth(part + ch, size, bold) > width && part) (lines.push(part), (part = ''));
            part += ch;
          }
          line = part;
        } else line = next;
      } else (lines.push(line), (line = word));
    }
    lines.push(line);
  }
  return lines;
}

export interface PdfImage { jpeg: Uint8Array; width: number; height: number }

export class PdfDoc {
  private pages: string[] = [];
  private images: PdfImage[] = [];
  private ops: string[] = [];
  y = 0;
  readonly left = MARGIN;
  readonly width: number;
  /** page size in points (A4 portrait, or landscape for plans) */
  readonly pageW: number;
  readonly pageH: number;
  constructor(
    private footer: string,
    o: { landscape?: boolean } = {},
  ) {
    this.pageW = o.landscape ? A4.h : A4.w;
    this.pageH = o.landscape ? A4.w : A4.h;
    this.width = this.pageW - 2 * MARGIN;
    this.newPage();
  }
  newPage() {
    if (this.ops.length || this.pages.length === 0) {
      if (this.pages.length || this.ops.length) this.flush();
    }
    this.ops = [];
    this.y = this.pageH - MARGIN;
  }
  private flush() {
    const n = this.pages.length + 1;
    const f = `${this.footer} · Seite ${n}`;
    this.ops.push(`BT /F1 8 Tf 0.45 g ${MARGIN} 28 Td (${esc(winAnsi(f))}) Tj ET 0 g`);
    this.pages.push(this.ops.join('\n'));
  }
  /** keep a block of `h` points together */
  need(h: number) {
    if (this.y - h < MARGIN + 20) this.newPage();
  }
  text(s: string, o: { size?: number; bold?: boolean; gray?: boolean; x?: number; width?: number; gap?: number } = {}) {
    const size = o.size ?? 10, x = o.x ?? this.left, width = o.width ?? this.width - (x - this.left);
    const lh = size * 1.3;
    for (const line of wrap(s, size, width, o.bold)) {
      this.need(lh);
      this.y -= lh;
      this.ops.push(`BT /${o.bold ? 'F2' : 'F1'} ${size} Tf ${o.gray ? '0.4 g ' : ''}${x.toFixed(2)} ${(this.y + size * 0.25).toFixed(2)} Td (${esc(winAnsi(line))}) Tj ET${o.gray ? ' 0 g' : ''}`);
    }
    this.y -= o.gap ?? 0;
  }
  /** text at a fixed position on the current line, without advancing */
  label(s: string, x: number, size = 9, bold = false, rgb?: [number, number, number], y = this.y) {
    this.ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${rgb ? `${rgb.join(' ')} rg ` : ''}${x.toFixed(2)} ${(y + size * 0.25).toFixed(2)} Td (${esc(winAnsi(s))}) Tj ET${rgb ? ' 0 g' : ''}`);
  }
  /** ADR 0342: a table row – each cell wraps in its column; the row stays on one page; optional background */
  row(cells: { text: string; x: number; width: number; bold?: boolean; gray?: boolean; rgb?: [number, number, number] }[], o: { size?: number; fill?: [number, number, number]; pad?: number } = {}) {
    const size = o.size ?? 9, lh = size * 1.3, pad = o.pad ?? 3;
    const lines = cells.map((c) => (c.text ? wrap(c.text, size, c.width, c.bold) : []));
    const h = Math.max(1, ...lines.map((l) => l.length)) * lh + 2 * pad;
    this.need(h);
    if (o.fill) this.ops.push(`${o.fill.join(' ')} rg ${this.left.toFixed(2)} ${(this.y - h).toFixed(2)} ${this.width.toFixed(2)} ${h.toFixed(2)} re f 0 g`);
    cells.forEach((c, i) => {
      let y = this.y - pad;
      for (const line of lines[i]!) {
        y -= lh;
        const color = c.rgb ? `${c.rgb.join(' ')} rg ` : c.gray ? '0.4 g ' : '';
        this.ops.push(`BT /${c.bold ? 'F2' : 'F1'} ${size} Tf ${color}${c.x.toFixed(2)} ${(y + size * 0.25).toFixed(2)} Td (${esc(winAnsi(line))}) Tj ET${color ? ' 0 g' : ''}`);
      }
    });
    this.y -= h;
  }
  /** ADR 0355: a cut box (dashed outline) with its top-left corner at (x, top) */
  box(x: number, top: number, w: number, h: number) {
    this.ops.push(`0.6 G 0.5 w [3 3] 0 d ${x.toFixed(2)} ${(top - h).toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re S [] 0 d 0 G`);
  }
  /** ADR 0355: one line centred on cx (shrinks to fit maxW) */
  centered(s: string, cx: number, y: number, size: number, maxW: number, o: { bold?: boolean; gray?: boolean } = {}) {
    let fs = size;
    while (fs > 7 && textWidth(s, fs, o.bold) > maxW) fs -= 1;
    const w = textWidth(s, fs, o.bold);
    this.ops.push(`BT /${o.bold ? 'F2' : 'F1'} ${fs} Tf ${o.gray ? '0.4 g ' : ''}${(cx - w / 2).toFixed(2)} ${y.toFixed(2)} Td (${esc(winAnsi(s))}) Tj ET${o.gray ? ' 0 g' : ''}`);
  }
  get top() {
    return this.pageH - MARGIN;
  }
  /** ADR 0357: raw drawing operators on the current page (callers keep the graphics state balanced with q … Q) */
  raw(op: string) {
    this.ops.push(op);
  }
  /** ADR 0357: an image at a fixed place (x, bottom y, size in points) */
  imageAt(img: PdfImage, x: number, y: number, w: number, h: number) {
    this.images.push(img);
    this.ops.push(`q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${x.toFixed(2)} ${y.toFixed(2)} cm /Im${this.images.length} Do Q`);
  }
  rule(gap = 6) {
    this.need(gap * 2);
    this.y -= gap;
    this.ops.push(`0.8 G 0.5 w ${this.left} ${this.y.toFixed(2)} m ${(this.left + this.width).toFixed(2)} ${this.y.toFixed(2)} l S 0 G`);
    this.y -= gap;
  }
  space(h: number) {
    this.y -= h;
  }
  /** image scaled into a box, placed at x (top at current y); returns used height */
  image(img: PdfImage, x: number, maxW: number, maxH: number, advance = true) {
    const scale = Math.min(maxW / img.width, maxH / img.height, 1);
    const w = img.width * scale, h = img.height * scale;
    if (advance) this.need(h + 4);
    this.images.push(img);
    const name = `Im${this.images.length}`;
    this.ops.push(`q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${x.toFixed(2)} ${(this.y - h).toFixed(2)} cm /${name} Do Q`);
    if (advance) this.y -= h + 4;
    return h;
  }
  /** a row of images (thumbnails) with wrapping */
  imageRow(imgs: PdfImage[], boxW: number, boxH: number, x = this.left) {
    let cx = x;
    let rowH = 0;
    for (const img of imgs) {
      if (cx + boxW > this.left + this.width + 0.1) (this.y -= rowH + 6, (cx = x), (rowH = 0));
      if (cx === x) this.need(boxH + 6);
      const h = this.image(img, cx, boxW, boxH, false);
      rowH = Math.max(rowH, h);
      cx += boxW + 6;
    }
    this.y -= rowH + 6;
  }
  bytes(meta: { title: string; author?: string }): Uint8Array {
    this.flush();
    const objs: (string | Uint8Array)[] = [];
    const add = (o: string | Uint8Array) => (objs.push(o), objs.length);
    const catalog = add('');
    const pagesObj = add('');
    const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const imgIds = this.images.map((img) => {
      const head = `<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.jpeg.length} >>\nstream\n`;
      return add(concat([ascii(head), img.jpeg, ascii('\nendstream')]));
    });
    const xobj = imgIds.length ? `/XObject << ${imgIds.map((id, i) => `/Im${i + 1} ${id} 0 R`).join(' ')} >>` : '';
    const pageIds: number[] = [];
    for (const content of this.pages) {
      const data = ascii(content);
      const c = add(concat([ascii(`<< /Length ${data.length} >>\nstream\n`), data, ascii('\nendstream')]));
      pageIds.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${this.pageW.toFixed(2)} ${this.pageH.toFixed(2)}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> ${xobj} >> /Contents ${c} 0 R >>`));
    }
    objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
    objs[pagesObj - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
    const info = add(`<< /Title (${esc(winAnsi(meta.title))}) /Producer (Werft)${meta.author ? ` /Author (${esc(winAnsi(meta.author))})` : ''} >>`);
    const parts: Uint8Array[] = [ascii('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n')];
    const offsets: number[] = [];
    let pos = parts[0]!.length;
    objs.forEach((o, i) => {
      offsets.push(pos);
      const body = typeof o === 'string' ? ascii(o) : o;
      const chunk = concat([ascii(`${i + 1} 0 obj\n`), body, ascii('\nendobj\n')]);
      parts.push(chunk);
      pos += chunk.length;
    });
    const xref = [`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`, ...offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)].join('');
    parts.push(ascii(`${xref}trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${pos}\n%%EOF\n`));
    return concat(parts);
  }
}

function ascii(s: string) {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff;
  return b;
}
function concat(parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) (out.set(p, o), (o += p.length));
  return out;
}
