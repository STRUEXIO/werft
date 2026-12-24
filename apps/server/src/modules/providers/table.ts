import { readCsv, readXlsx } from '../../platform/xlsxRead.js';

/**
 * Provider directory from a file: a table (Excel, CSV – also the own export) or address cards (vCard, e.g. from a
 * phone or mail program). Headers are recognised by the words people use („Firma“, „Gewerk“, „Ansprechpartner“ …);
 * other columns are ignored and named in a warning.
 */
export interface ProviderRow {
  name: string;
  trade: string;
  contactName: string;
  email: string;
  phone: string;
  website: string;
  address: string;
  notes: string;
  contractUntil: string | null;
  contractNote: string;
}
type Field = keyof ProviderRow;
const HEADERS: [Field, RegExp][] = [
  ['name', /^(name|firma|firmenname|unternehmen|dienstleister|anbieter|lieferant|company|organisation|organization)$/],
  ['trade', /^(gewerk|branche|leistung|kategorie|art|trade|category)$/],
  ['contactName', /^(ansprechperson|ansprechpartner(in)?|kontakt|kontaktperson|contact|contact person)$/],
  ['email', /^(e-?mail|mail|email address|e-mail-adresse)$/],
  ['phone', /^(telefon|tel\.?|phone|mobil|handy|telefonnummer)$/],
  ['website', /^(website|webseite|internet|homepage|url|web)$/],
  ['address', /^(adresse|anschrift|address|ort)$/],
  ['notes', /^(notiz(en)?|bemerkung(en)?|hinweis(e)?|notes?)$/],
  ['contractUntil', /^(vertrag bis|vertragsende|rahmenvertrag bis|contract until)$/],
  ['contractNote', /^(vertrag|vertragsnotiz|konditionen|contract( note)?)$/],
];
const MAX: Record<Field, number> = { name: 200, trade: 80, contactName: 200, email: 254, phone: 60, website: 300, address: 500, notes: 5000, contractUntil: 10, contractNote: 1000 };
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ').replace(/:$/, '');
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function dayOf(v: string): string | null {
  const s = v.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const de = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s);
  if (de) return `${de[3]}-${de[2]!.padStart(2, '0')}-${de[1]!.padStart(2, '0')}`;
  const serial = Number(s);
  if (Number.isInteger(serial) && serial > 30000 && serial < 80000) return new Date(Date.UTC(1899, 11, 30) + serial * 86400000).toISOString().slice(0, 10);
  return null;
}

function clean(v: Partial<ProviderRow>, line: number, warnings: string[]): ProviderRow | null {
  const name = (v.name ?? '').trim().slice(0, MAX.name);
  if (!name) return null;
  let email = (v.email ?? '').trim().toLowerCase();
  if (email && !EMAIL.test(email)) {
    warnings.push(`${line}: E-Mail „${email}“ nicht übernommen.`);
    email = '';
  }
  let contractUntil: string | null = null;
  if (v.contractUntil?.trim()) {
    contractUntil = dayOf(v.contractUntil);
    if (!contractUntil) warnings.push(`${line}: Datum „${v.contractUntil.trim()}“ nicht erkannt.`);
  }
  const cut = (f: Field) => (v[f] ?? '').toString().trim().slice(0, MAX[f]);
  return { name, trade: cut('trade'), contactName: cut('contactName'), email: email.slice(0, MAX.email), phone: cut('phone'), website: cut('website'), address: cut('address'), notes: cut('notes'), contractUntil, contractNote: cut('contractNote') };
}

export function tableRows(table: string[][]): { rows: ProviderRow[]; warnings: string[] } {
  const warnings: string[] = [];
  const filled = table.filter((r) => r.some((c) => c.trim()));
  if (!filled.length) return { rows: [], warnings: ['Keine Zeilen gefunden.'] };
  const known = (c: string) => HEADERS.find(([, re]) => re.test(norm(c)))?.[0];
  const hi = filled.findIndex((r, i) => i < 10 && r.some((c) => known(c) === 'name'));
  if (hi < 0) return { rows: [], warnings: ['Keine Spalte für den Namen gefunden (z. B. „Name“ oder „Firma“).'] };
  const fields = filled[hi]!.map((h) => known(h) ?? null);
  const ignored = filled[hi]!.filter((h, i) => h.trim() && !fields[i]);
  if (ignored.length) warnings.push(`Nicht übernommen: ${ignored.map((h) => `„${h.trim()}“`).join(', ')}.`);
  const body = filled.slice(hi + 1);
  if (body.length > 500) warnings.push('Nur die ersten 500 Zeilen übernommen.');
  const rows: ProviderRow[] = [];
  body.slice(0, 500).forEach((r, i) => {
    const v: Partial<ProviderRow> = {};
    fields.forEach((f, j) => {
      if (f && r[j]?.trim() && !v[f]) (v as Record<string, string>)[f] = r[j]!;
    });
    const row = clean(v, hi + i + 2, warnings);
    if (row) rows.push(row);
  });
  return { rows, warnings };
}

/** vCard 3/4: one entry per card – the organisation is the name, the person becomes the contact */
export function vcardRows(text: string): { rows: ProviderRow[]; warnings: string[] } {
  const warnings: string[] = [];
  const lines = text.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '').split(/\r?\n/);
  const unesc = (s: string) => s.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');
  const rows: ProviderRow[] = [];
  let cur: Record<string, string[]> | null = null;
  let n = 0;
  for (const line of lines) {
    if (/^BEGIN:VCARD/i.test(line)) cur = {};
    else if (/^END:VCARD/i.test(line) && cur) {
      n++;
      const one = (k: string) => cur![k]?.[0] ?? '';
      const org = one('ORG').split(/(?<!\\);/)[0] ?? '';
      const fn = one('FN');
      const adr = one('ADR').split(/(?<!\\);/).map((x) => unesc(x).trim()).filter(Boolean).join(', ');
      const v: Partial<ProviderRow> = {
        name: unesc(org || fn),
        contactName: org && fn && unesc(fn) !== unesc(org) ? unesc(fn) : '',
        trade: unesc(one('TITLE') || one('CATEGORIES').split(',')[0] || ''),
        email: unesc(one('EMAIL')),
        phone: unesc(one('TEL')),
        website: unesc(one('URL')),
        address: adr,
        notes: (cur['NOTE'] ?? []).map(unesc).join('\n'),
      };
      const row = clean(v, n, warnings);
      if (row) rows.push(row);
      cur = null;
      if (rows.length >= 500) {
        warnings.push('Nur die ersten 500 Karten übernommen.');
        break;
      }
    } else if (cur) {
      const m = /^(?:[\w-]+\.)?([A-Za-z-]+)(?:;[^:]*)?:(.*)$/.exec(line);
      if (m) (cur[m[1]!.toUpperCase()] ??= []).push(m[2]!);
    }
  }
  if (!n) warnings.push('Keine Adresskarten gefunden.');
  return { rows, warnings };
}

export function readProviderFile(name: string, data: Uint8Array): { rows: ProviderRow[]; warnings: string[] } {
  const text = () => new TextDecoder('utf-8').decode(data).replace(/^﻿/, '');
  if (/\.vcf$/i.test(name) || /^\s*BEGIN:VCARD/i.test(text().slice(0, 200))) return vcardRows(text());
  if (/\.xlsx$/i.test(name) || (data[0] === 0x50 && data[1] === 0x4b)) {
    const sheets = readXlsx(data);
    return tableRows(sheets.find((s) => s.rows.some((r) => r.some((c) => c.trim())))?.rows ?? []);
  }
  return tableRows(readCsv(text()));
}
