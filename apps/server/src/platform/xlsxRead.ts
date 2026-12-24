import { strFromU8, unzipSync } from 'fflate';

/**
 * ADR 0336: read an Excel workbook (.xlsx) as plain rows of text – every sheet, shared and inline strings, numbers,
 * booleans and dates (cells whose style is a date format become YYYY-MM-DD). No formulas are evaluated; the cached
 * value Excel stored is used. Limits keep a hostile file small: entries, sheets, rows and columns.
 */
export interface Sheet {
  name: string;
  rows: string[][];
}

const LIMITS = { sheets: 20, rows: 2000, cols: 40, unzipped: 60 * 1024 * 1024 };

const decode = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&');

/** text of all <t> elements inside a fragment (rich text runs, inline strings); phonetic hints are skipped */
const texts = (xml: string) => decode((xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').match(/<t\b[^>]*>([\s\S]*?)<\/t>/g) ?? []).map((m) => m.replace(/<t\b[^>]*>|<\/t>/g, '')).join(''));

/** column letters → zero-based index */
const colIndex = (ref: string) => {
  const letters = ref.replace(/\d+/g, '');
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

const BUILTIN_DATES = new Set([14, 15, 16, 17, 22, 27, 30, 36, 50, 57]);
const isDateFormat = (code: string) => /[dmy]/i.test(code.replace(/\[[^\]]*\]|"[^"]*"|\\./g, '')) && !/^[#0.,%\s]*$/.test(code);

/** Excel serial day (1900 system) → YYYY-MM-DD */
export function serialDay(n: number): string | null {
  if (!Number.isFinite(n) || n < 1 || n > 2_958_465) return null;
  const ms = Math.round((n - 25569) * 86_400_000);
  return new Date(ms).toISOString().slice(0, 10);
}

export function readXlsx(data: Uint8Array): Sheet[] {
  let total = 0;
  const files = unzipSync(data, {
    filter: (f) => {
      if (!/^xl\/(workbook\.xml|sharedStrings\.xml|styles\.xml|worksheets\/sheet\d+\.xml|_rels\/workbook\.xml\.rels)$/.test(f.name)) return false;
      total += f.originalSize;
      if (total > LIMITS.unzipped) throw new Error('too_large');
      return true;
    },
  });
  const text = (n: string) => (files[n] ? strFromU8(files[n]!) : '');
  const shared = (text('xl/sharedStrings.xml').match(/<si\b[\s\S]*?<\/si>/g) ?? []).map(texts);

  // styles: which cellXfs index is a date
  const styles = text('xl/styles.xml');
  const custom = new Map<number, string>();
  for (const m of styles.matchAll(/<numFmt\b[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g)) custom.set(Number(m[1]), decode(m[2]!));
  const xfs = (styles.match(/<cellXfs\b[\s\S]*?<\/cellXfs>/)?.[0] ?? '').match(/<xf\b[^>]*>/g) ?? [];
  const dateStyle = xfs.map((xf) => {
    const id = Number(xf.match(/numFmtId="(\d+)"/)?.[1] ?? 0);
    return BUILTIN_DATES.has(id) || (custom.has(id) && isDateFormat(custom.get(id)!));
  });

  // sheet names in workbook order → their part via the relationships
  const rels = new Map<string, string>();
  for (const m of text('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b[^>]*>/g)) {
    const id = m[0].match(/Id="([^"]+)"/)?.[1];
    const target = m[0].match(/Target="([^"]+)"/)?.[1];
    if (id && target) rels.set(id, `xl/${target.replace(/^\/?xl\//, '').replace(/^\//, '')}`);
  }
  const sheets: Sheet[] = [];
  for (const m of text('xl/workbook.xml').matchAll(/<sheet\b[^>]*>/g)) {
    if (sheets.length >= LIMITS.sheets) break;
    if (/state="(hidden|veryHidden)"/.test(m[0])) continue;
    const name = decode(m[0].match(/name="([^"]*)"/)?.[1] ?? '');
    const rid = m[0].match(/r:id="([^"]+)"/)?.[1];
    const part = rid ? rels.get(rid) : undefined;
    if (!part || !files[part]) continue;
    const xml = strFromU8(files[part]!);
    const rows: string[][] = [];
    for (const r of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>|<row\b[^>]*\/>/g)) {
      if (rows.length >= LIMITS.rows) break;
      const row: string[] = [];
      for (const c of (r[1] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = c[1]!;
        const ref = attrs.match(/r="([A-Z]+)\d+"/)?.[1];
        const idx = ref ? colIndex(ref) : row.length;
        if (idx >= LIMITS.cols) continue;
        const type = attrs.match(/t="(\w+)"/)?.[1];
        const style = Number(attrs.match(/s="(\d+)"/)?.[1] ?? 0);
        const body = c[2] ?? '';
        const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
        let out = '';
        if (type === 's') out = shared[Number(v)] ?? '';
        else if (type === 'inlineStr') out = texts(body);
        else if (type === 'b') out = v === '1' ? 'ja' : v === '0' ? 'nein' : '';
        else if (type === 'str' || type === 'e') out = decode(v ?? '');
        else if (v !== undefined) {
          const n = Number(v);
          out = dateStyle[style] ? (serialDay(n) ?? v) : Number.isFinite(n) ? String(Math.round(n * 1e6) / 1e6) : v;
        }
        while (row.length < idx) row.push('');
        row[idx] = out.replace(/\s+/g, ' ').trim();
      }
      if (row.some((x) => x)) rows.push(row);
    }
    sheets.push({ name, rows });
  }
  return sheets;
}

/** CSV → rows (comma, semicolon or tab, quotes as in RFC 4180) */
export function readCsv(textIn: string): string[][] {
  const textCsv = textIn.replace(/^﻿/, '');
  const first = textCsv.split('\n', 1)[0] ?? '';
  const sep = [';', '\t', ','].map((s) => ({ s, n: first.split(s).length })).sort((a, b) => b.n - a.n)[0]!.s;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < textCsv.length; i++) {
    const ch = textCsv[i]!;
    if (quoted) {
      if (ch === '"' && textCsv[i + 1] === '"') (cell += '"'), i++;
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) row.push(cell), (cell = '');
    else if (ch === '\n') {
      row.push(cell);
      if (row.some((x) => x.trim())) rows.push(row.map((x) => x.replace(/\s+/g, ' ').trim()));
      row = [];
      cell = '';
      if (rows.length >= LIMITS.rows) return rows;
    } else if (ch !== '\r') cell += ch;
  }
  row.push(cell);
  if (row.some((x) => x.trim())) rows.push(row.map((x) => x.replace(/\s+/g, ' ').trim()));
  return rows;
}
