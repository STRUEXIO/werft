import { describe, expect, it } from 'vitest';
import { parseCsvImport } from './parse.js';
import { guessStatusCategory, matchImportTargets, parseTaskText, pastedTasks, toTaskPlan } from './taskImport.js';

const now = new Date(2026, 9, 29, 12, 0);
const project = {
  statuses: [
    { id: 's1', name: 'Offen', category: 'open' as const },
    { id: 's2', name: 'In Arbeit', category: 'active' as const },
    { id: 's3', name: 'Erledigt', category: 'done' as const },
  ],
  labels: [{ id: 'l1', name: 'Einkauf' }],
};

describe('Mehrere Aufgaben (0.63)', () => {
  it('pastedTasks: eine Zeile bleibt eine Aufgabe, zwei Zeilen und Tabellen werden Liste', () => {
    expect(pastedTasks('Nur eine', now)).toBeNull();
    expect(pastedTasks('Plakat\n  [ ] A3\n  [ ] Logo', now)).toBeNull();
    expect(pastedTasks('- A\n- B', now)!.plan.tasks.map((t) => t.title)).toEqual(['A', 'B']);
    expect(pastedTasks('Titel\tFällig\nZelt\t3.11.2027\nBühne\t4.11.2027', now)!.plan.tasks.map((t) => t.dueDate)).toEqual(['2027-11-03', '2027-11-04']);
  });

  it('Termine werden Tage, Uhrzeiten fallen mit Hinweis weg; Start nach Fälligkeit fällt weg', () => {
    const p = parseTaskText('- Zelt @15.6.2027 14:30\n- Bühne @16.6.2027', now);
    expect(p.plan.tasks.map((t) => t.dueDate)).toEqual(['2027-06-15', '2027-06-16']);
    expect(p.warnings.some((w) => /Uhrzeit/.test(w))).toBe(true);
    const csv = toTaskPlan(parseCsvImport('Titel;Start;Fällig\nA;10.7.2027;1.7.2027\n', now));
    expect(csv.plan.tasks[0]).toMatchObject({ startDate: null, dueDate: '2027-07-01' });
  });

  it('Priorität: KaBa-Skala wird zu 1 (dringend) … 4 (niedrig)', () => {
    const p = toTaskPlan(parseCsvImport('Titel;Priorität\nA;dringend\nB;hoch\nC;mittel\nD;\n', now));
    expect(p.plan.tasks.map((t) => t.priority)).toEqual([1, 2, 3, null]);
  });

  it('hasColumns nur mit Überschriften oder Status-Spalte', () => {
    expect(parseTaskText('- A\n- B', now).hasColumns).toBe(false);
    expect(parseTaskText('## Ideen\n- A\n## Später\n- B', now).hasColumns).toBe(true);
    expect(toTaskPlan(parseCsvImport('Titel;Status\nA;Offen\n', now)).hasColumns).toBe(true);
  });

  it('Kategorie neuer Status aus dem Namen', () => {
    expect(guessStatusCategory('Done')).toBe('done');
    expect(guessStatusCategory('in progress')).toBe('active');
    expect(guessStatusCategory('Abnahme')).toBe('open');
  });

  it('Zuordnung: ohne Spaltenübernahme alles in den Zielstatus; mit Übernahme per Namen, fehlende neu', () => {
    const plain = parseTaskText('- A\n- B', now).plan;
    expect(matchImportTargets(plain, project, { statusId: 's2', useSourceColumns: false }).counts).toEqual([{ target: 's2', name: 'In Arbeit', isNew: false, tasks: 2 }]);
    expect(matchImportTargets(plain, project, { statusId: null, useSourceColumns: false }).counts[0]!.target).toBe('s1');
    const cols = parseTaskText('## in arbeit\n- A\n## Abnahme\n- B\n- C\n## Fertig\n[x] D', now).plan;
    const t = matchImportTargets(cols, project, { statusId: null, useSourceColumns: true });
    expect(t.newStatuses).toEqual([
      { name: 'Abnahme', category: 'open' },
      { name: 'Fertig', category: 'active' },
    ]);
    expect(t.counts.map((c) => [c.name, c.tasks, c.isNew])).toEqual([
      ['In Arbeit', 1, false],
      ['Abnahme', 2, true],
      ['Fertig', 1, true],
    ]);
  });

  it('Abgehakte Aufgaben behalten ihre Spalte; eine vorhandene Erledigt-Spalte bleibt eindeutig', () => {
    const p = parseTaskText('## Später\n[x] A\n[x] B\n## Offen\n- C\n[x] D', now).plan;
    const t = matchImportTargets(p, project, { statusId: null, useSourceColumns: true });
    expect(t.newStatuses).toEqual([{ name: 'Später', category: 'active' }]);
    expect(t.counts.map((c) => [c.name, c.tasks])).toEqual([
      ['Später', 2],
      ['Offen', 2],
    ]);
  });

  it('Labels per Namen, neue nur wenn benutzt', () => {
    const p = parseTaskText('- A #einkauf #Neu\n- B #NEU', now).plan;
    const t = matchImportTargets(p, project, { statusId: null, useSourceColumns: false });
    expect(Object.values(t.labelFor)).toContainEqual({ id: 'l1' });
    expect(t.newLabels.map((l) => l.name)).toEqual(['Neu']);
  });
});
