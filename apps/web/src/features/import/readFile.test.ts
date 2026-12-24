import { describe, expect, it } from 'vitest';
import { importTasksInput } from '@werft/contracts';
import { parseCsvImport, parseTableImport, toTaskPlan } from '@werft/domain';
import { readXlsx, XlsxError } from './xlsx.js';
import asana from './fixtures/asana-export.csv?raw';
import jira from './fixtures/jira-export.csv?raw';
import todoist from './fixtures/todoist-export.csv?raw';
import ticktick from './fixtures/ticktick-backup.csv?raw';

/** Excel-Testdateien im Test (Node) lesen – das Web-Paket hat keine Node-Typen, darum über einen dynamischen Import */
const bytes = async (name: string): Promise<Uint8Array> => {
  const fs = (await import(/* @vite-ignore */ ['node', 'fs'].join(':'))) as { readFileSync(p: URL): Uint8Array };
  return new Uint8Array(fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
};
const now = new Date('2026-10-21T10:00:00');
/** Der Plan muss das Server-Schema bestehen */
const valid = (plan: unknown) => importTasksInput.safeParse({ opId: 'op_test_123', source: 'csv', plan }).success;

/** 0.63 (ADR 0057): Excel-Leser und Exporte – aus KaBa übernommen, Ergebnis auf Werft-Werte umgerechnet */
describe('Aufgaben-Import: Dateien', () => {
  it('Excel lesen; Nicht-Excel wird erkannt', async () => {
    const sheets = await readXlsx(await bytes('planner-beispiel.xlsx'));
    expect(sheets.map((s) => s.name)).toEqual(['Sommerfest 2027', 'Leer']);
    await expect(readXlsx(new TextEncoder().encode('Titel;Spalte\nA;B'))).rejects.toBeInstanceOf(XlsxError);
  });

  it('Planner deutsch: Buckets als Spalten, Priorität 1–4, Checkliste, Personen, Uhrzeit fällt mit Hinweis weg', async () => {
    const [sheet] = await readXlsx(await bytes('planner-beispiel.xlsx'));
    const p = toTaskPlan(parseTableImport(sheet!.rows, now));
    expect(p.hasColumns).toBe(true);
    expect(p.plan.columns.map((c) => c.title)).toEqual(['Planung', 'Einkauf', 'Werbung']);
    const task = (x: string) => p.plan.tasks.find((t) => t.title === x)!;
    expect(task('Bühne buchen')).toMatchObject({ priority: 2, description: 'Große Bühne, 8×6 m' });
    expect(task('Bühne buchen').checklist.map((i) => i.text)).toEqual(['Angebot einholen', 'Vertrag unterschreiben']);
    expect(task('Termin festlegen')).toMatchObject({ completed: true, priority: 1 });
    expect(task('Plakat & „Flyer“ <A3>')).toMatchObject({ priority: 4, dueDate: '2027-05-20' });
    expect(p.warnings.join(' ')).toMatch(/Uhrzeit/);
    expect(p.plan.members.map((m) => m.name)).toEqual(['Anna Ängström', 'Ben Becker', 'Unbekannt Person']);
    expect(valid(p.plan)).toBe(true);
  });

  it('Planner englisch', async () => {
    const [sheet] = await readXlsx(await bytes('planner-english.xlsx'));
    const p = toTaskPlan(parseTableImport(sheet!.rows, now));
    expect(p.plan.tasks[0]).toMatchObject({ title: 'Book stage', completed: true, priority: 1 });
  });

  it('Asana, Jira, Todoist, TickTick: erkannt, Status aus der Quelle, Pläne bestehen das Schema', () => {
    const a = toTaskPlan(parseCsvImport(asana, now));
    expect(a.source).toBe('asana');
    expect(a.plan.tasks.find((x) => x.title === 'Konzept Herbstkampagne')?.startDate).toBe('2026-10-05');
    const j = toTaskPlan(parseCsvImport(jira, now));
    expect(j.source).toBe('jira');
    expect(j.plan.columns.map((c) => c.title)).toEqual(['In Progress', 'To Do', 'Done']);
    const td = toTaskPlan(parseCsvImport(todoist, now));
    expect(td.source).toBe('todoist');
    expect(td.plan.tasks.find((x) => x.title === 'Raum buchen')).toMatchObject({ priority: 1, dueDate: '2026-11-05' });
    const tt = toTaskPlan(parseCsvImport(ticktick, now));
    expect(tt.source).toBe('ticktick');
    for (const p of [a, j, td, tt]) {
      expect(p.hasColumns).toBe(true);
      expect(valid(p.plan)).toBe(true);
    }
  });
});
