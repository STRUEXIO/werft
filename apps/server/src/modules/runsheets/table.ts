import type { RunSheetColumn, RunSheetRow } from '@werft/contracts';
import { fromMinutes, planRunSheet, toMinutes } from '@werft/domain';
import { readCsv, readXlsx } from '../../platform/xlsxRead.js';
import type { XlsxCell } from '../../platform/xlsx.js';

/**
 * ADR 0346: a run sheet as a table and back. Export: kind, start, end, duration, fixed, item, who, place, cue and the
 * own columns – the same layout imports again unchanged. Import: headers are recognised by the words people use
 * („Uhrzeit“, „Dauer“, „Programmpunkt“, „Gewerk“ …); unknown headers become own columns (up to 8). Times may be text
 * („14:00“, „14.00“, „14 Uhr“) or Excel time values; without a duration, the time to the next row is used.
 */
type Field = 'kind' | 'time' | 'end' | 'minutes' | 'fixed' | 'title' | 'who' | 'place' | 'cue';
const HEADERS: [Field, RegExp][] = [
  ['kind', /^(art|typ|zeilenart|kind|type)$/],
  ['end', /^(ende|bis|end|to)$/],
  ['time', /^(zeit|uhrzeit|beginn|start|von|time|ab)$/],
  ['minutes', /^(dauer|minuten|min|dauer \(min\)|duration|länge)$/],
  ['fixed', /^(fest|feste zeit|fixed)$/],
  ['title', /^(programmpunkt|punkt|titel|ablauf|was|programm|item|title|beschreibung|inhalt)$/],
  ['who', /^(wer|gewerk|zuständig|verantwortlich|dienstleister|who|responsible)$/],
  ['place', /^(ort|raum|location|place|wo)$/],
  ['cue', /^(ansage|hinweis|cue|bemerkung|anmerkung|notiz|note)$/],
];
const HEAD_DE: Record<Field, string> = { kind: 'Art', time: 'Beginn', end: 'Ende', minutes: 'Dauer (min)', fixed: 'Fest', title: 'Programmpunkt', who: 'Wer', place: 'Ort', cue: 'Ansage' };

export function exportRows(rows: RunSheetRow[], columns: RunSheetColumn[], start: string): XlsxCell[][] {
  const plan = planRunSheet(start, rows);
  const by = new Map(plan.rows.map((p) => [p.id, p]));
  const head: XlsxCell[] = ['kind', 'time', 'end', 'minutes', 'fixed', 'title', 'who', 'place', 'cue'].map((f) => HEAD_DE[f as Field]);
  const out: XlsxCell[][] = [[...head, ...columns.map((c) => c.name)]];
  for (const r of rows) {
    const p = by.get(r.id)!;
    const extra = columns.map((c) => r.extra?.[c.id] ?? '');
    if (r.kind === 'section') out.push(['Abschnitt', '', '', null, '', r.title, '', '', '', ...extra]);
    else out.push(['Punkt', fromMinutes(p.start!), fromMinutes(p.end!), r.minutes, r.fixed ? 'ja' : '', r.title, r.who, r.place, r.cue, ...extra]);
  }
  return out;
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[:*]$/, '');

/** „14:00“, „14.00“, „14 Uhr“, „1400“, Excel fraction 0.5833 → minutes; null if not a time */
export function timeOf(v: string): number | null {
  const s = v.trim().toLowerCase().replace(/\s*uhr$/, '');
  if (!s) return null;
  if (/^0?\.\d+$|^0,\d+$/.test(s)) {
    const f = Number(s.replace(',', '.'));
    return f >= 0 && f < 1 ? Math.round(f * 1440) : null;
  }
  let m = /^(\d{1,2})[:.](\d{2})(?::\d{2})?$/.exec(s) ?? /^(\d{2})(\d{2})$/.exec(s);
  if (m) {
    const h = Number(m[1]), mi = Number(m[2]);
    return h < 24 && mi < 60 ? h * 60 + mi : null;
  }
  m = /^(\d{1,2})$/.exec(s);
  return m && Number(m[1]) < 24 ? Number(m[1]) * 60 : null;
}
function minutesOf(v: string): number | null {
  const s = v.trim().toLowerCase();
  if (!s) return null;
  const hm = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (hm) return Number(hm[1]) * 60 + Number(hm[2]);
  const n = Number(s.replace(/\s*(min\.?|minuten|m)$/, '').replace(',', '.'));
  return Number.isFinite(n) && n >= 0 ? Math.min(1440, Math.round(n)) : null;
}
const yes = (v: string) => /^(ja|x|yes|true|1|fest)$/i.test(v.trim());

export function readTable(name: string, data: Uint8Array): string[][] {
  if (/\.xlsx$/i.test(name) || (data[0] === 0x50 && data[1] === 0x4b)) {
    const sheets = readXlsx(data);
    return sheets.find((s) => s.rows.some((r) => r.some((c) => c.trim()))) ?.rows ?? [];
  }
  return readCsv(new TextDecoder('utf-8').decode(data));
}

export function importRows(table: string[][], existing: RunSheetColumn[], newId: () => string): { rows: RunSheetRow[]; columns: RunSheetColumn[]; start: string | null; mapping: { header: string; field: string }[]; warnings: string[] } {
  const warnings: string[] = [];
  const filled = table.filter((r) => r.some((c) => c.trim()));
  if (!filled.length) return { rows: [], columns: existing, start: null, mapping: [], warnings: ['Keine Zeilen gefunden.'] };
  // header row: the first row where at least two cells are known headers; without one, guess the classic layout
  const known = (c: string) => HEADERS.find(([, re]) => re.test(norm(c)))?.[0];
  let hi = filled.findIndex((r, i) => i < 10 && r.filter((c) => known(c)).length >= 2);
  let fields: (Field | { col: string } | null)[];
  const columns = [...existing];
  const mapping: { header: string; field: string }[] = [];
  if (hi < 0) {
    hi = -1;
    // no header: time, title, who, place, cue
    fields = ['time', 'title', 'who', 'place', 'cue'];
    warnings.push('Keine Überschriften erkannt – gelesen als Zeit, Programmpunkt, Wer, Ort, Ansage.');
  } else {
    fields = filled[hi]!.map((h) => {
      const f = known(h);
      if (f) return (mapping.push({ header: h, field: f }), f);
      if (!h.trim()) return null;
      let col = columns.find((c) => c.name.toLowerCase() === h.trim().toLowerCase());
      if (!col) {
        if (columns.length >= 8) return (warnings.push(`Spalte „${h.trim()}“ übersprungen – höchstens 8 eigene Spalten.`), null);
        col = { id: newId(), name: h.trim().slice(0, 40) };
        columns.push(col);
      }
      mapping.push({ header: h, field: `col:${col.name}` });
      return { col: col.id };
    });
  }
  const body = filled.slice(hi + 1).slice(0, 200);
  if (filled.length - hi - 1 > 200) warnings.push('Nur die ersten 200 Zeilen übernommen.');
  const raw = body.map((r) => {
    const v: Partial<Record<Field, string>> & { extra: Record<string, string> } = { extra: {} };
    fields.forEach((f, i) => {
      const cell = (r[i] ?? '').trim();
      if (!f || !cell) return;
      if (typeof f === 'object') v.extra[f.col] = cell.slice(0, 300);
      else v[f] = cell;
    });
    return v;
  });
  const rows: RunSheetRow[] = [];
  raw.forEach((v, i) => {
    const t = v.time !== undefined ? timeOf(v.time) : null;
    const end = v.end !== undefined ? timeOf(v.end) : null;
    const section = v.kind ? /^(abschnitt|section|überschrift)$/i.test(v.kind.trim()) : !v.time && !v.minutes && !v.who && !v.place && !v.cue && !!v.title && !Object.keys(v.extra).length && raw.length > 1 && (raw[i + 1]?.time !== undefined || i === 0);
    if (section) return void rows.push({ id: newId(), kind: 'section', title: (v.title ?? '').slice(0, 200), minutes: 0, fixed: null, who: '', place: '', cue: '', extra: {} });
    let minutes = v.minutes !== undefined ? minutesOf(v.minutes) : null;
    if (minutes === null && t !== null && end !== null) minutes = (end - t + 1440) % 1440;
    if (minutes === null && t !== null) {
      const next = raw.slice(i + 1).map((x) => (x.time !== undefined ? timeOf(x.time) : null)).find((x) => x !== null);
      minutes = next !== undefined && next !== null ? (next - t + 1440) % 1440 : 15;
    }
    if (v.time !== undefined && t === null) warnings.push(`Zeile ${i + 1}: Zeit „${v.time}“ nicht erkannt.`);
    // a time counts as fixed when the column says so, or when the file has no durations at all (times only)
    const fixed = t !== null && (v.fixed !== undefined ? yes(v.fixed) : v.minutes === undefined) ? fromMinutes(t) : null;
    rows.push({ id: newId(), kind: 'item', title: (v.title ?? '').slice(0, 200), minutes: minutes ?? 15, fixed, who: (v.who ?? '').slice(0, 120), place: (v.place ?? '').slice(0, 200), cue: (v.cue ?? '').slice(0, 1000), extra: v.extra });
    // remember the first time as the sheet's start
    void t;
  });
  const firstTime = raw.map((x) => (x.time !== undefined ? timeOf(x.time) : null)).find((x) => x !== null);
  const used = new Set(rows.flatMap((r) => Object.keys(r.extra)));
  return { rows, columns: columns.filter((c) => existing.some((e) => e.id === c.id) || used.has(c.id)), start: firstTime !== undefined && firstTime !== null ? fromMinutes(firstTime) : null, mapping, warnings };
}
export { toMinutes };
