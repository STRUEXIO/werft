import { describe, expect, it } from 'vitest';
// Adopted from KaBa (boardImport.test.ts): the readers themselves
import { detectDelimiter, parseCsv, parseCsvImport, parseImportDate, parseTextImport } from './parse.js';

const now = new Date(2026, 9, 20, 12, 0); // 20.10.2026

describe('parseImportDate', () => {
  it('Reads German, ISO and US data', () => {
    expect(parseImportDate('3.11.2026', now)).toEqual({ iso: '2026-11-03T00:00:00.000Z', allDay: true });
    expect(parseImportDate('03.11.26', now)?.iso).toBe('2026-11-03T00:00:00.000Z');
    expect(parseImportDate('2026-11-03', now)?.iso).toBe('2026-11-03T00:00:00.000Z');
    expect(parseImportDate('11/03/2026', now)?.iso).toBe('2026-11-03T00:00:00.000Z');
    expect(parseImportDate('3.11.2026 14:30', now)).toEqual({ iso: new Date(2026, 10, 3, 14, 30).toISOString(), allDay: false });
  });
  it('without year: next occurrence', () => {
    expect(parseImportDate('3.11.', now)?.iso).toBe('2026-11-03T00:00:00.000Z');
    expect(parseImportDate('5.1.', now)?.iso).toBe('2027-01-05T00:00:00.000Z');
    expect(parseImportDate('10.10.', now)?.iso).toBe('2026-10-10T00:00:00.000Z');
  });
  it('rejects nonsense', () => {
    expect(parseImportDate('31.2.2026', now)).toBeNull();
    expect(parseImportDate('morgen', now)).toBeNull();
    expect(parseImportDate('3.11.2026 25:00', now)).toBeNull();
  });
});

describe('parseTextImport', () => {
  const text = `# Sommerfest
## Offen
- Getränke bestellen #Einkauf @3.11.
  [ ] Wasser
  [x] Saft
  Bitte beim Großhändler anfragen.
- Plakat gestalten #Werbung #Einkauf
Zelt leihen

Erledigt:
[x] Raum gebucht
`;
  it('Columns, cards, labels, deadline, checklist, description', () => {
    const { plan, warnings } = parseTextImport(text, now);
    expect(warnings).toEqual([]);
    expect(plan.title).toBe('Sommerfest');
    expect(plan.columns.map((c) => c.title)).toEqual(['Offen', 'Erledigt']);
    expect(plan.labels.map((l) => l.name)).toEqual(['Einkauf', 'Werbung']);
    expect(plan.cards.map((c) => c.title)).toEqual(['Getränke bestellen', 'Plakat gestalten', 'Zelt leihen', 'Raum gebucht']);
    const [g, p, , r] = plan.cards;
    expect(g!.dueAt).toBe('2026-11-03T00:00:00.000Z');
    expect(g!.allDay).toBe(true);
    expect(g!.checklist).toEqual([
      { text: 'Wasser', done: false },
      { text: 'Saft', done: true },
    ]);
    expect(g!.description).toBe('Bitte beim Großhändler anfragen.');
    expect(p!.labelKeys).toEqual(['l1', 'l0']);
    expect(r!.completed).toBe(true);
    expect(r!.columnKey).toBe('c1');
  });
  it('Without a headline: everything in “Open”', () => {
    const { plan } = parseTextImport('Eins\n2. Zwei\n* Drei', now);
    expect(plan.columns.map((c) => c.title)).toEqual(['Offen']);
    expect(plan.cards.map((c) => c.title)).toEqual(['Eins', 'Zwei', 'Drei']);
  });
  it('Unknown date remains in the title', () => {
    const { plan, warnings } = parseTextImport('Termin @31.2.', now);
    expect(plan.cards[0]!.title).toBe('Termin @31.2.');
    expect(warnings[0]).toMatch(/nicht erkannt/);
  });
  it('The inserted Excel table goes to the CSV reader', () => {
    const { plan, mapping } = parseTextImport('Aufgabe\tStatus\nA\tOffen\nB\tFertig', now);
    expect(mapping?.map((m) => m.field)).toEqual(['title', 'column']);
    expect(plan.columns.map((c) => c.title)).toEqual(['Offen', 'Fertig']);
  });
});

describe('CSV', () => {
  it('Separation marks and quotation marks', () => {
    expect(detectDelimiter('a;b;c\n1;2;3')).toBe(';');
    expect(detectDelimiter('a,b\n1,2')).toBe(',');
    expect(parseCsv('a;"b ""x"";y"\n"zwei\nZeilen";2\n', ';')).toEqual([
      ['a', 'b "x";y'],
      ['zwei\nZeilen', '2'],
    ]);
  });
  it('Recognizes headlines in German and English', () => {
    const csv = '﻿Titel;Spalte;Beschreibung;Labels;Fällig am;Checkliste;Erledigt\nFlyer;In Arbeit;Text fehlt;Druck, Werbung;03.11.2026;Text|[x] Bild;\nRaum;Erledigt;;;;;ja\n;Offen;leer;;;;\n';
    const { plan, mapping, warnings } = parseCsvImport(csv, now);
    expect(mapping?.map((m) => m.field)).toEqual(['title', 'column', 'description', 'labels', 'due', 'checklist', 'completed']);
    expect(plan.columns.map((c) => c.title)).toEqual(['In Arbeit', 'Erledigt']);
    expect(plan.cards).toHaveLength(2);
    expect(plan.cards[0]!.labelKeys).toHaveLength(2);
    expect(plan.cards[0]!.checklist).toEqual([
      { text: 'Text', done: false },
      { text: 'Bild', done: true },
    ]);
    expect(plan.cards[1]!.completed).toBe(true);
    expect(warnings).toEqual(['1 Zeile ohne Titel übersprungen.']);
    const en = parseCsvImport('Name,List,Due Date\nA,Doing,2026-12-01', now);
    expect(en.plan.cards[0]!.dueAt).toBe('2026-12-01T00:00:00.000Z');
  });
  it('Without headings: first column as title', () => {
    const { plan, warnings } = parseCsvImport('Einkaufen;x\nPutzen;y', now);
    expect(plan.cards.map((c) => c.title)).toEqual(['Einkaufen', 'Putzen']);
    expect(warnings[0]).toMatch(/Keine Überschriften/);
  });
});
