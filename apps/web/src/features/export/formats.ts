import { strToU8, zipSync } from 'fflate';
import type { ExportModel } from '../../platform/viewExport.js';
import '../../i18n/deLazy.js';
import { language, t } from '../../i18n/index.js';

/**
 * 0.201.0: Ausgabe einer Ansicht als Druck/PDF (HTML), Excel (.xlsx) und CSV – gleiche Machart wie das Projektjournal.
 * Reine Funktionen (getestet in formats.test.ts); nur Text, keine Formeln, keine fremden Inhalte.
 */
export interface ExportMeta {
  project: string;
  /** Exportstand, lesbar */
  stamp: string;
}

const xml = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Zeilen ohne Gruppenzeilen zählen */
export const rowCount = (m: ExportModel) => m.groups.reduce((n, g) => n + g.rows.length, 0);

/** CSV (Semikolon, BOM für Excel). Zellen, die wie Formeln beginnen, werden entschärft (CSV-Injection). */
export function toCsv(m: ExportModel): string {
  const cell = (v: string) => `"${(/^[\s]*[=+@-]/.test(v) && !/^-?\d/.test(v.trim()) ? "'" + v : v).replace(/"/g, '""')}"`;
  const grouped = m.groups.length > 1 || !!m.groups[0]?.title;
  const head = [...(grouped ? ['Gruppe'] : []), ...m.columns.map((c) => c.label)];
  const lines = m.groups.flatMap((g) => g.rows.map((r) => [...(grouped ? [g.title ?? ''] : []), ...r]));
  return '﻿' + [head, ...lines].map((r) => r.map(cell).join(';')).join('\r\n');
}

const colName = (i: number) => {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

/** Excel: Kopfzeile fixiert, Autofilter, Textumbruch; Gruppen als eigene Spalte; zweites Blatt „Exportstand“ */
export function toXlsx(m: ExportModel, meta: ExportMeta): Uint8Array {
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const grouped = m.groups.length > 1 || !!m.groups[0]?.title;
  const head = [...(grouped ? ['Gruppe'] : []), ...m.columns.map((c) => c.label)];
  const data = [head, ...m.groups.flatMap((g) => g.rows.map((r) => [...(grouped ? [g.title ?? ''] : []), ...r]))];
  const widths = [...(grouped ? [24] : []), ...m.columns.map((c) => c.width ?? 18)];
  const sheetRows = (rows: string[][]) =>
    rows
      .map((r, i) => `<row r="${i + 1}">${r.map((v, j) => `<c r="${colName(j)}${i + 1}" t="inlineStr" s="${i === 0 ? 1 : 0}"><is><t xml:space="preserve">${xml(v)}</t></is></c>`).join('')}</row>`)
      .join('');
  const sheetName = xml(m.title.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Export');
  const files: Record<string, string> = {
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${[1, 2].map((i) => `<Override PartName="/xl/worksheets/sheet${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`,
    '_rels/.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': `<workbook xmlns="${ns}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${sheetName}" sheetId="1" r:id="rId1"/><sheet name="Exportstand" sheetId="2" r:id="rId2"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    'xl/styles.xml': `<styleSheet xmlns="${ns}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFC2410C"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${ns}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${sheetRows(data)}</sheetData><autoFilter ref="A1:${colName(head.length - 1)}${data.length}"/></worksheet>`,
    'xl/worksheets/sheet2.xml': `<worksheet xmlns="${ns}"><cols><col min="1" max="1" width="22" customWidth="1"/><col min="2" max="2" width="100" customWidth="1"/></cols><sheetData>${sheetRows([['Angabe', 'Wert'], ['Projekt', meta.project], ['Ansicht', m.title], ['Exportstand', meta.stamp], ...m.scope.map((s) => ['Auswahl', s]), ['Zeilen', String(rowCount(m))]])}</sheetData></worksheet>`,
  };
  return zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + v)])));
}

/** Druck/PDF: A4 quer bei vielen Spalten, Kopf mit Projekt, Ansicht, Auswahl und Exportstand; Gruppen als Zwischentitel */
export function toHtml(m: ExportModel, meta: ExportMeta): string {
  const landscape = m.columns.length > 5;
  const cls = (c: ExportModel['columns'][number] | undefined) => [c?.align ? 'r' : '', c?.nowrap || c?.align ? 'n' : ''].filter(Boolean).join(' ');
  const attr = (c: ExportModel['columns'][number] | undefined) => (cls(c) ? ` class="${cls(c)}"` : '');
  const th = m.columns.map((c) => `<th${attr(c)}>${xml(c.label)}</th>`).join('');
  const body = m.groups
    .map((g) => {
      const rows = g.rows.map((r) => `<tr>${r.map((v, i) => `<td${attr(m.columns[i])}>${xml(v).replace(/\n/g, '<br />')}</td>`).join('')}</tr>`).join('');
      return `${g.title ? `<h2>${xml(g.title)} <span>${g.rows.length}</span></h2>` : ''}<table><thead><tr>${th}</tr></thead><tbody>${rows || `<tr><td colspan="${m.columns.length}" class="empty">${xml(t('export.noEntries'))}</td></tr>`}</tbody></table>`;
    })
    .join('');
  return `<!doctype html><html lang="${language}"><head><meta charset="utf-8" /><title>${xml(meta.project)} – ${xml(m.title)}</title><style>
@page { size:A4 ${landscape ? 'landscape' : 'portrait'}; margin:14mm 12mm 16mm; @bottom-right { content: "${t('export.pageOf')} " counter(page) " / " counter(pages); font:8pt sans-serif; color:#71717a; } }
*{box-sizing:border-box}body{font:9.5pt/1.45 Arial,sans-serif;color:#27272a;margin:0 auto;padding:20px;max-width:${landscape ? '273mm' : '186mm'}}
header{border-bottom:3px solid #c2410c;padding-bottom:12px;margin-bottom:16px}.eyebrow{color:#c2410c;font-size:9pt;text-transform:uppercase;letter-spacing:.12em}
h1{font-size:20pt;line-height:1.2;margin:4px 0 8px}.scope{font-size:8.5pt;color:#62626d}
h2{font-size:12pt;margin:18px 0 6px;break-after:avoid}h2 span{font-weight:normal;color:#71717a;font-size:9pt}
table{width:100%;border-collapse:collapse;margin-bottom:6px}thead{display:table-header-group}th{text-align:left;font-size:8pt;text-transform:uppercase;letter-spacing:.04em;color:#52525b;border-bottom:1.5px solid #a1a1aa;padding:5px 6px}
td{border-bottom:1px solid #e4e4e7;padding:5px 6px;vertical-align:top;overflow-wrap:break-word;hyphens:auto}tr{break-inside:avoid}.r{text-align:right;font-variant-numeric:tabular-nums}.n{white-space:nowrap}.empty{color:#71717a;font-style:italic}
footer{margin-top:16px;color:#71717a;font-size:7.5pt}@media print{body{padding:0}*{print-color-adjust:exact}}
</style></head><body><header><div class="eyebrow">${xml(m.title)}</div><h1>${xml(meta.project)}</h1>${m.scope.map((s) => `<div class="scope">${xml(s)}</div>`).join('')}<div class="scope">${xml(rowCount(m) === 1 ? t('export.row') : t('export.rows', { n: rowCount(m) }))} · ${xml(t('export.stamp', { stamp: meta.stamp }))}</div></header>${body}<footer>Werft · ${xml(meta.project)} · ${xml(t('export.footer'))}</footer></body></html>`;
}
