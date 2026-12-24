import { describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { rowCount, toCsv, toHtml, toXlsx } from './formats.js';
import type { ExportModel } from '../../platform/viewExport.js';

const m: ExportModel = {
  title: 'Aufgaben',
  scope: ['Bereich: Vorstand', 'Filter: offen'],
  columns: [{ label: 'Aufgabe', width: 40 }, { label: 'Betrag', align: 'right' }],
  groups: [
    { title: 'Sitzungen', rows: [['Protokoll <schreiben>', '12,50 €'], ['=HYPERLINK("x")', '-3,00 €']] },
    { title: 'Leer', rows: [] },
  ],
  file: 'Aufgaben',
};
const meta = { project: 'Gremien & Sitzungen', stamp: '17.11.2026, 14:00' };

describe('Export formats (0.201.0)', () => {
  it('Counts rows about groups', () => expect(rowCount(m)).toBe(2));

  it('CSV: group as column, semicolon, formulas defused, negative numbers remain', () => {
    const csv = toCsv(m);
    expect(csv.startsWith('﻿"Gruppe";"Aufgabe";"Betrag"')).toBe(true);
    expect(csv).toContain(`"Sitzungen";"'=HYPERLINK(""x"")";"-3,00 €"`);
    expect(csv).toContain('"Protokoll <schreiben>"');
  });

  it('Excel: valid package with header, group column and export status', () => {
    const files = unzipSync(toXlsx(m, meta));
    const sheet = strFromU8(files['xl/worksheets/sheet1.xml']!);
    expect(sheet).toContain('<autoFilter ref="A1:C3"/>');
    expect(sheet).toContain('Protokoll &lt;schreiben&gt;');
    expect(strFromU8(files['xl/workbook.xml']!)).toContain('name="Aufgaben"');
    const info = strFromU8(files['xl/worksheets/sheet2.xml']!);
    expect(info).toContain('Gremien &amp; Sitzungen');
    expect(info).toContain('Bereich: Vorstand');
  });

  it('Print: escapt content, shows groups, empty group with hint, numbers right aligned', () => {
    const html = toHtml(m, meta);
    expect(html).toContain('Protokoll &lt;schreiben&gt;');
    expect(html).not.toContain('<schreiben>');
    expect(html).toContain('<h2>Sitzungen <span>2</span></h2>');
    expect(html).toContain('Keine Einträge');
    expect(html).toContain('<td class="r n">12,50 €</td>');
    expect(html).toContain('size:A4 portrait');
  });
});
