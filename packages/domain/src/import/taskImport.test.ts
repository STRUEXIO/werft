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

describe('Multiple tasks (0.63)', () => {
  it('pastedTasks: one row remains a task, two rows and tables become list', () => {
    expect(pastedTasks('Nur eine', now)).toBeNull();
    expect(pastedTasks('Plakat\n  [ ] A3\n  [ ] Logo', now)).toBeNull();
    expect(pastedTasks('- A\n- B', now)!.plan.tasks.map((t) => t.title)).toEqual(['A', 'B']);
    expect(pastedTasks('Titel\tFällig\nZelt\t3.11.2027\nBühne\t4.11.2027', now)!.plan.tasks.map((t) => t.dueDate)).toEqual(['2027-11-03', '2027-11-04']);
  });

  it('Dates are days, times are dropped with notice; start by maturity is dropped', () => {
    const p = parseTaskText('- Zelt @15.6.2027 14:30\n- Bühne @16.6.2027', now);
    expect(p.plan.tasks.map((t) => t.dueDate)).toEqual(['2027-06-15', '2027-06-16']);
    expect(p.warnings.some((w) => /Uhrzeit/.test(w))).toBe(true);
    const csv = toTaskPlan(parseCsvImport('Titel;Start;Fällig\nA;10.7.2027;1.7.2027\n', now));
    expect(csv.plan.tasks[0]).toMatchObject({ startDate: null, dueDate: '2027-07-01' });
  });

  it('Priority: KaBa scale becomes 1 (urgent)... 4 (low)', () => {
    const p = toTaskPlan(parseCsvImport('Titel;Priorität\nA;dringend\nB;hoch\nC;mittel\nD;\n', now));
    expect(p.plan.tasks.map((t) => t.priority)).toEqual([1, 2, 3, null]);
  });

  it('hasColumns only with headings or status column', () => {
    expect(parseTaskText('- A\n- B', now).hasColumns).toBe(false);
    expect(parseTaskText('## Ideen\n- A\n## Später\n- B', now).hasColumns).toBe(true);
    expect(toTaskPlan(parseCsvImport('Titel;Status\nA;Offen\n', now)).hasColumns).toBe(true);
  });

  it('Category of new status from the name', () => {
    expect(guessStatusCategory('Done')).toBe('done');
    expect(guessStatusCategory('in progress')).toBe('active');
    expect(guessStatusCategory('Abnahme')).toBe('open');
  });

  it('Assignment: without column transfer everything to the target status; with transfer by name, missing new', () => {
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

  it('De-coded tasks keep their column; an existing completed column remains unique', () => {
    const p = parseTaskText('## Später\n[x] A\n[x] B\n## Offen\n- C\n[x] D', now).plan;
    const t = matchImportTargets(p, project, { statusId: null, useSourceColumns: true });
    expect(t.newStatuses).toEqual([{ name: 'Später', category: 'active' }]);
    expect(t.counts.map((c) => [c.name, c.tasks])).toEqual([
      ['Später', 2],
      ['Offen', 2],
    ]);
  });

  it('Labels by name, new only when used', () => {
    const p = parseTaskText('- A #einkauf #Neu\n- B #NEU', now).plan;
    const t = matchImportTargets(p, project, { statusId: null, useSourceColumns: false });
    expect(Object.values(t.labelFor)).toContainEqual({ id: 'l1' });
    expect(t.newLabels.map((l) => l.name)).toEqual(['Neu']);
  });
});

it('separates pasted deadlines and respects workspace dates and explicit times', () => {
  const calendar = { today: '2026-12-30', isHoliday: () => false };
  const input = 'Demo prüfen bis 31.12.2026\nPilot planen bis 07.01.2027\nReview by tomorrow #Team\nCall @morgen\nKeep bis 31.02.2027\nBook @2027-01-02 12:00';
  const tasks = pastedTasks(input, now, calendar)!.plan.tasks;
  expect(tasks.map(x => [x.title, x.dueDate])).toEqual([
    ['Demo prüfen', '2026-12-31'], ['Pilot planen', '2027-01-07'], ['Review', '2026-12-31'],
    ['Call', '2026-12-31'], ['Keep bis 31.02.2027', null], ['Book', '2027-01-02'],
  ]);
  expect(tasks[2]!.labelKeys).toHaveLength(1);
  expect(parseTaskText(input, now, calendar).plan.tasks).toEqual(tasks);
});

describe('CSV migration review', () => {
  it('keeps Redmine subjects, dates, closed status and a forward parent reference', () => {
    const csv = '#,Tracker,Subject,Parent task,Status,% Done,Due date,Last notes\n2,Bug,Child,1,Closed,0,2027-02-03,Note\n1,Bug,Parent,,New,0,,';
    const flat = toTaskPlan(parseCsvImport(csv, now));
    expect(flat.plan.tasks[0]?.checklist).toEqual([{ text: 'Child', done: true }]);
    expect(flat.rows?.[0]).toMatchObject({ line: 2, checklist: true, lost: expect.arrayContaining(['Due date', 'Last notes']) });
    const nested = toTaskPlan(parseCsvImport(csv, now, undefined, true));
    expect(nested.plan.tasks[0]).toMatchObject({ title: 'Child', parentKey: nested.plan.tasks[1]!.key, dueDate: '2027-02-03', completed: true });
    expect(nested.warnings.join(' ')).toContain('Closed bei 0 %');
  });

  it('resolves OpenProject parent numbers and reports unused fields', () => {
    const csv = 'id,Subject,Type,Parent,Finish date,Comments\n38,Plan,Task,,,\n39,Review,Task,Task #38: Plan,2027-02-03,Unmapped';
    const nested = toTaskPlan(parseCsvImport(csv, now, undefined, true));
    expect(nested.plan.tasks[1]).toMatchObject({ title: 'Review', parentKey: nested.plan.tasks[0]!.key, dueDate: '2027-02-03' });
    expect(nested.rows?.[1]?.lost).toContain('Comments');
  });

  it('reports unresolved dependencies by row and retains resolvable forward references', () => {
    const csv = 'Task ID,Name,Projects,Blocked by\n2,Review,Test,1|missing\n1,Plan,Test,';
    const parsed = toTaskPlan(parseCsvImport(csv, now));
    expect(parsed.plan.tasks[0]?.dependsOn).toEqual([parsed.plan.tasks[1]!.key]);
    expect(parsed.warnings.join(' ')).toMatch(/Zeile 2.*missing/);
  });
});
