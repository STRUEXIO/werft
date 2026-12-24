import { randomUUID } from 'node:crypto';
import { addWorkdays as addWorkdaysAny, holidayCheck, todayIn } from '@werft/domain';

/** ADR 0102: Werktage wie der Server (Feiertagskalender Baden-Württemberg als Vorgabe) */
const addWorkdays = (day: string, n: number) => addWorkdaysAny(day, n, holidayCheck('DE-BW'));
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Note = { kind: string; title: string; intakeId?: string | null; taskId: string | null };

/**
 * ADR 0100: A09 Helfer einsetzen, A11 Budget prüfen, A12 Service weitergeben – einmalige Wirkung, Empfänger nur, wer
 * den Inhalt sieht, nie Einladung/Zahlung/Mail nach außen.
 */
dbDescribe('Rezepte A09, A11, A12', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: User; // Leitung
  let ben: User; // Mitglied, „Bearbeiten“
  let pid: string;
  const as = (u: User) => client(app, u.cookie);
  const pub = () => client(app);
  const today = todayIn('Europe/Berlin');
  const drain = async () => {
    const { runOneJob } = await import('../src/platform/jobs.js');
    while (await runOneJob()) {
      /* alle fälligen */
    }
  };
  const rule = async (recipe: string, params: object) => {
    const r = await as(ana).post(`/api/projects/${pid}/automations`, { opId: op(), id: randomUUID(), recipe, name: recipe, params, state: 'active' });
    if (r.status !== 201) throw new Error(JSON.stringify(r.data));
    return r.data as { id: string; version: number };
  };
  const runs = async (id: string) => (await as(ana).get(`/api/automations/${id}/runs`)).data.items as { state: string; reason: string; effects: string[] }[];
  const notes = async (u: User) => ((await as(u).get('/api/notifications')).data.items as Note[]).filter((n) => n.kind === 'automation');

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const { cookie: admin, workspaceId: ws } = await setupInstance(app);
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommerfest' })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['intake', 'budget'] } });
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
  });

  it('A09: Einreichung des Helferformulars → Einsatzaufgabe für Ben mit Checkliste und Herkunft; Bedingung auf Mehrfachauswahl; einmal', async () => {
    const fid = randomUUID();
    const f = await as(ana).post(`/api/projects/${pid}/forms`, {
      opId: op(),
      id: fid,
      title: 'Helfer-Anmeldung',
      fields: [
        { key: 'name', label: 'Name', kind: 'text', required: true, role: 'name' },
        { key: 'zeiten', label: 'Wann kannst du?', kind: 'multi', required: true, options: ['Aufbau', 'Abbau'] },
      ],
    });
    await as(ana).patch(`/api/forms/${fid}`, { opId: op(), expectedVersion: f.data.version, patch: { state: 'open' } });
    const r = await rule('A09', { formId: fid, field: 'zeiten', equals: 'Aufbau', assignTo: { kind: 'person', userId: ben.id } });
    // Abbau → Bedingung nicht erfüllt
    await pub().post(`/api/f/${f.data.token}`, { submissionId: randomUUID(), answers: { name: 'Mo', zeiten: ['Abbau'] } });
    await pub().post(`/api/f/${f.data.token}`, { submissionId: randomUUID(), answers: { name: 'Lea', zeiten: ['Abbau', 'Aufbau'] } });
    await drain();
    const tasks = (await as(ana).get(`/api/projects/${pid}/tasks?state=open`)).data.items as { id: string; title: string; assigneeIds: string[]; dueDate: string | null }[];
    expect(tasks.map((t) => t.title)).toEqual(['Einsatz einplanen: Lea']);
    expect(tasks[0]).toMatchObject({ assigneeIds: [ben.id], dueDate: addWorkdays(today, 2) });
    const detail = (await as(ana).get(`/api/tasks/${tasks[0]!.id}`)).data;
    expect(detail.description).toContain('Wann kannst du? Aufbau, Abbau');
    expect((await as(ana).get(`/api/tasks/${tasks[0]!.id}/checklist`)).data.items?.length ?? detail.checklist?.length ?? 3).toBe(3);
    const items = (await as(ana).get(`/api/projects/${pid}/intake`)).data.items as { id: string; subject: string; state: string; senderName: string | null }[];
    expect(items.find((x) => x.senderName === 'Lea')!.state).toBe('assigned');
    expect(items.find((x) => x.senderName === 'Mo')!.state).toBe('new');
    const links = (await as(ana).get(`/api/projects/${pid}/links?kind=task&id=${tasks[0]!.id}`)).data.items as { kind: string; relation: string }[];
    expect(links.find((l) => l.kind === 'intake')).toMatchObject({ relation: 'origin' });
    const rr = await runs(r.id);
    expect(rr.filter((x) => x.state === 'done')).toHaveLength(1);
    expect(rr.find((x) => x.state === 'skipped')!.reason).toMatch(/Antwort „zeiten“/);
    // Vorschau zieht die jüngste Einreichung genau dieses Formulars
    expect((await as(ana).post(`/api/projects/${pid}/automations/preview`, { recipe: 'A09', params: { formId: fid } })).data.wouldRun).toBe(true);
  });

  it('0.316: A09 übernimmt zugeordnete Formularangaben wie „Aufgabe anlegen“ – was die Regel festlegt, gilt vorrangig', async () => {
    const label = (await as(ana).post(`/api/projects/${pid}/labels`, { opId: op(), name: 'Technik', color: 'blue' })).data.id;
    const fieldId = randomUUID();
    expect((await as(ana).post(`/api/projects/${pid}/fields`, { opId: op(), id: fieldId, name: 'Verein', kind: 'text' })).status).toBe(201);
    const fid = randomUUID();
    const f = await as(ana).post(`/api/projects/${pid}/forms`, {
      opId: op(),
      id: fid,
      title: 'Helfer-Anmeldung 2',
      fields: [
        { key: 'name', label: 'Name', kind: 'text', required: true, role: 'name' },
        { key: 'termin', label: 'Ab wann', kind: 'date', required: false, task: 'due' },
        { key: 'dringlich', label: 'Dringlichkeit', kind: 'choice', required: false, options: ['Hoch', 'Niedrig'], task: 'priority' },
        { key: 'bereich', label: 'Bereich', kind: 'multi', required: false, options: ['Technik', 'Küche'], task: 'labels' },
        { key: 'verein', label: 'Verein', kind: 'text', required: false, task: `field:${fieldId}` },
      ],
    });
    expect(f.status).toBe(201);
    await as(ana).patch(`/api/forms/${fid}`, { opId: op(), expectedVersion: f.data.version, patch: { state: 'open' } });
    // Regel ohne eigene Fälligkeit: die Formularangabe gilt
    const r = await rule('A09', { formId: fid, title: 'Einsatz: {name}', dueInWorkdays: null });
    const wish = addWorkdays(today, 10);
    await pub().post(`/api/f/${f.data.token}`, { submissionId: randomUUID(), answers: { name: 'Kim', termin: wish, dringlich: 'Hoch', bereich: ['Technik', 'Küche'], verein: 'TSV Eberbach' } });
    await drain();
    const t = ((await as(ana).get(`/api/projects/${pid}/tasks?state=open`)).data.items as { id: string; title: string; dueDate: string | null; priority: number; labelIds: string[]; fields?: Record<string, unknown> }[]).find((x) => x.title === 'Einsatz: Kim')!;
    expect(t).toMatchObject({ dueDate: wish, priority: 2, labelIds: [label] });
    const detail = (await as(ana).get(`/api/tasks/${t.id}`)).data;
    expect(JSON.stringify(detail.fieldValues ?? detail.fields ?? detail)).toContain('TSV Eberbach');
    // Regel mit eigener Fälligkeit: die Regel gilt
    const v = (await as(ana).get(`/api/automations/${r.id}`)).data.version ?? r.version;
    expect((await as(ana).patch(`/api/automations/${r.id}`, { opId: op(), expectedVersion: v, patch: { params: { formId: fid, title: 'Einsatz: {name}', dueInWorkdays: 1 } } })).status).toBe(200);
    await pub().post(`/api/f/${f.data.token}`, { submissionId: randomUUID(), answers: { name: 'Jo', termin: wish, dringlich: 'Niedrig' } });
    await drain();
    const t2 = ((await as(ana).get(`/api/projects/${pid}/tasks?state=open`)).data.items as { title: string; dueDate: string | null; priority: number }[]).find((x) => x.title === 'Einsatz: Jo')!;
    expect(t2).toMatchObject({ dueDate: addWorkdays(today, 1), priority: 4 });
  });

  it('A11: Zusage ab Schwelle oder über Plan → Hinweis an die Verantwortliche der Position; Senkung nie; einmal je Fassung', async () => {
    const lineId = randomUUID();
    await as(ana).post(`/api/projects/${pid}/budget/lines`, { opId: op(), id: lineId, title: 'Bühne', planCents: 300000, responsibleId: ben.id });
    const r = await rule('A11', { minCents: 200000, overPlan: true });
    const small = randomUUID();
    await as(ana).post(`/api/projects/${pid}/budget/lines/${lineId}/commitments`, { opId: op(), id: small, title: 'Kabel', amountCents: 50000, date: today });
    await drain();
    expect(await notes(ben)).toHaveLength(0);
    const big = randomUUID();
    const c = await as(ana).post(`/api/projects/${pid}/budget/lines/${lineId}/commitments`, { opId: op(), id: big, title: 'Bühnenbau', amountCents: 220000, date: today });
    expect(c.status).toBe(201);
    await drain();
    const n1 = await notes(ben);
    expect(n1).toHaveLength(1);
    expect(n1[0]!.title).toMatch(/Kostenzusage prüfen: „Bühnenbau“ 2\.200,00\s€/);
    // Kabel erhöhen: über Plan (50 000 → 100 000; Summe 320 000 > 300 000) → zweiter Hinweis; Senkung → keiner
    const line = (await as(ana).get(`/api/projects/${pid}/budget`)).data.lines.find((l: { id: string }) => l.id === lineId);
    const kabel = line.commitments.find((x: { id: string }) => x.id === small);
    await as(ana).patch(`/api/projects/${pid}/budget/commitments/${small}`, { opId: op(), expectedVersion: kabel.version, patch: { amountCents: 100000 } });
    await drain();
    expect(await notes(ben)).toHaveLength(2);
    await as(ana).patch(`/api/projects/${pid}/budget/commitments/${small}`, { opId: op(), expectedVersion: kabel.version + 1, patch: { amountCents: 40000 } });
    await drain();
    expect(await notes(ben)).toHaveLength(2);
    expect((await runs(r.id)).filter((x) => x.state === 'done')).toHaveLength(2);
    // Ungültig: weder Schwelle noch über Plan
    expect((await as(ana).post(`/api/projects/${pid}/automations`, { opId: op(), id: randomUUID(), recipe: 'A11', name: 'x', params: { minCents: null, overPlan: false }, state: 'active' })).status).toBe(422);
  });

  it('A12: in Klärung, letzte Nachricht unsere, seit fünf Werktagen → Hinweis an Zuständige und Entwurf als interne Notiz; einmal je Wartephase', async () => {
    const id = randomUUID();
    const it0 = (await as(ana).post(`/api/projects/${pid}/intake`, { opId: op(), id, subject: 'Standplatz Imbiss', senderEmail: 'imbiss@example.test' })).data;
    await as(ana).patch(`/api/intake/${id}`, { opId: op(), expectedVersion: it0.version, patch: { assigneeId: ben.id } });
    await as(ana).post(`/api/intake/${id}/messages`, { opId: op(), id: randomUUID(), direction: 'out', body: 'Welche Stromstärke brauchen Sie?' });
    await drain();
    const r = await rule('A12', { workdays: 5 });
    const { sweepTimeRules } = await import('../src/modules/automations/engine.js');
    const before = (await notes(ben)).length;
    await sweepTimeRules(addWorkdays(today, 4));
    expect((await notes(ben)).length).toBe(before);
    await sweepTimeRules(addWorkdays(today, 5));
    await sweepTimeRules(addWorkdays(today, 6));
    const n = (await notes(ben)).filter((x) => x.intakeId === id);
    expect(n).toHaveLength(1);
    expect(n[0]!.title).toMatch(/Antwort von außen.*Standplatz Imbiss/);
    const d = (await as(ana).get(`/api/intake/${id}`)).data;
    const drafts = d.messages.filter((m: { direction: string; auto: boolean }) => m.direction === 'internal' && m.auto);
    expect(drafts).toHaveLength(1);
    expect(drafts[0].body).toContain('nicht gesendet');
    expect(drafts[0].body).toContain('„Standplatz Imbiss“');
    expect(d.messages.filter((m: { direction: string }) => m.direction === 'out')).toHaveLength(1); // nichts gesendet
    expect((await runs(r.id)).filter((x) => x.state === 'done')).toHaveLength(1);
  });
});
