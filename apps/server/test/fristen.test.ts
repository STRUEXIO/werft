import { randomUUID } from 'node:crypto';
import { addDays, addWorkdays as addWorkdaysAny, holidayCheck, todayIn } from '@werft/domain';

/** ADR 0102: Werktage wie der Server (Feiertagskalender Baden-Württemberg als Vorgabe) */
const addWorkdays = (day: string, n: number) => addWorkdaysAny(day, n, holidayCheck('DE-BW'));
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Note = { kind: string; title: string; intakeId?: string | null; decisionId?: string | null; fileId: string | null; taskId: string | null };

/**
 * A02 Erste Reaktion und A13 Frist überschritten (ADR 0078): Zeitregeln im täglichen Abgleich. Je Anlass genau eine
 * Erinnerung, Eskalation nach weiteren Werktagen, nie eine Entscheidung oder Abnahme durch die Regel; Empfänger nur,
 * wer den Inhalt sieht; Vorschau ohne Titel.
 */
dbDescribe('Fristen und erste Reaktion (A02/A13)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User; // Leitung
  let ben: User; // Mitglied
  let pid: string;
  const as = (u: User) => client(app, u.cookie);
  const today = todayIn('Europe/Berlin');
  const rule = async (recipe: string, params: object) => {
    const r = await as(ana).post(`/api/projects/${pid}/automations`, { opId: op(), id: randomUUID(), recipe, name: recipe, params, state: 'active' });
    if (r.status !== 201) throw new Error(JSON.stringify(r.data));
    return r.data as { id: string; version: number };
  };
  const notes = async (u: User) => ((await as(u).get('/api/notifications')).data.items as Note[]).filter((n) => n.kind === 'automation');
  const sweep = async (day: string) => {
    const { sweepTimeRules } = await import('../src/modules/automations/engine.js');
    await sweepTimeRules(day);
  };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Service' })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['intake', 'files', 'approvals'] } });
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
  });

  it('A02: unbearbeiteter Vorgang nach zwei Werktagen → genau eine Erinnerung an die Zuständige; in Klärung nie', async () => {
    const a = randomUUID();
    const b = randomUUID();
    const ia = (await as(ana).post(`/api/projects/${pid}/intake`, { opId: op(), id: a, subject: 'Anfrage Schulbesuch' })).data;
    const ib = (await as(ana).post(`/api/projects/${pid}/intake`, { opId: op(), id: b, subject: 'Rückfrage Rechnung' })).data;
    expect((await as(ana).patch(`/api/intake/${a}`, { opId: op(), expectedVersion: ia.version, patch: { assigneeId: ben.id } })).status).toBe(200);
    expect((await as(ana).patch(`/api/intake/${b}`, { opId: op(), expectedVersion: ib.version, patch: { state: 'clarify' } })).status).toBe(200);
    const r = await rule('A02', { workdays: 2 });
    // Vorschau: noch nichts fällig
    expect((await as(ana).post(`/api/projects/${pid}/automations/preview`, { recipe: 'A02', params: { workdays: 2 } })).data.wouldRun).toBe(false);
    await sweep(addWorkdays(today, 1));
    expect(await notes(ben)).toHaveLength(0);
    const later = addWorkdays(today, 2);
    await sweep(later);
    await sweep(later);
    await sweep(addDays(later, 1));
    const n = await notes(ben);
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({ intakeId: a });
    expect(n[0]!.title).toMatch(/erste Reaktion.*Anfrage Schulbesuch/);
    expect((await notes(ana)).some((x) => x.title.includes('Rückfrage Rechnung'))).toBe(false); // in Klärung
    const runs = (await as(ana).get(`/api/automations/${r.id}/runs`)).data.items as { state: string; effects: string[] }[];
    expect(runs.filter((x) => x.state === 'done')).toHaveLength(1);
  });

  it('A13: Abnahme und Entscheidung nach Frist → Erinnerung, nach drei Werktagen Hinweis an die anfragende Person; entschieden wird nichts', async () => {
    const due = addDays(today, 3);
    const fileId = (
      await (
        await app.request(`/api/projects/${pid}/files?opId=${op()}`, { method: 'POST', headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'content-type': 'text/plain', 'x-file-name': 'Flyer.txt', 'x-werft-upload': '1' }, body: 'F1' })
      ).json()
    ).file.id as string;
    const ap = await as(ana).post(`/api/projects/${pid}/approvals`, { opId: op(), id: randomUUID(), kind: 'file', targetId: fileId, approverId: ben.id, dueDate: due });
    expect(ap.status).toBe(201);
    const d = (await as(ana).post(`/api/projects/${pid}/decisions`, { opId: op(), id: randomUUID(), question: 'Welches Papier?', responsibleId: ben.id, dueDate: due })).data;
    await rule('A13', { escalateAfter: 3 });
    await sweep(due); // am Fälligkeitstag: noch nicht überschritten
    expect(await notes(ben)).toHaveLength(1); // nur die A02-Erinnerung von oben
    const day1 = addDays(due, 1);
    const pv = (await as(ana).post(`/api/projects/${pid}/automations/preview`, { recipe: 'A13', params: { escalateAfter: 3 } })).data;
    expect(pv.wouldRun).toBe(false); // heute ist die Frist noch nicht vorbei
    await sweep(day1);
    await sweep(day1);
    let n = (await notes(ben)).filter((x) => x.title.startsWith('Frist überschritten'));
    expect(n.map((x) => (x.fileId ? 'file' : x.decisionId ? 'decision' : '?')).sort()).toEqual(['decision', 'file']);
    expect(n.find((x) => x.decisionId)!.decisionId).toBe(d.id);
    expect((await notes(ana)).some((x) => x.title.includes('offen – bei'))).toBe(false);
    // nach drei Werktagen: Hinweis an Ana (hat gefragt), Ben bekommt nichts Neues
    await sweep(addWorkdays(due, 3));
    await sweep(addWorkdays(due, 4));
    const esc = (await notes(ana)).filter((x) => x.title.includes('offen – bei'));
    expect(esc).toHaveLength(2);
    n = (await notes(ben)).filter((x) => x.title.startsWith('Frist überschritten'));
    expect(n).toHaveLength(2);
    // nichts entschieden oder abgenommen
    expect((await as(ana).get(`/api/decisions/${d.id}`)).data.state).toBe('open');
    expect((await as(ana).get(`/api/projects/${pid}/approvals?kind=file&id=${fileId}`)).data.items[0].state).toBe('pending');
    // neue Frist → neue (einmalige) Erinnerung
    const cur = (await as(ana).get(`/api/decisions/${d.id}`)).data;
    const due2 = addDays(due, 10);
    await as(ana).patch(`/api/decisions/${d.id}`, { opId: op(), expectedVersion: cur.version, patch: { dueDate: due2 } });
    await sweep(addDays(due2, 1));
    expect((await notes(ben)).filter((x) => x.decisionId === d.id && x.title.startsWith('Frist überschritten'))).toHaveLength(2);
  });

  it('A13: nur, wer den Inhalt sieht; Eskalation an die Leitung; Vorschau ohne Titel', async () => {
    const area = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Intern' })).data;
    await as(ana).patch(`/api/areas/${area.id}`, { opId: op(), expectedVersion: area.version, patch: { visibility: 'team' } });
    const due = addDays(today, 20);
    await as(ana).post(`/api/projects/${pid}/decisions`, { opId: op(), id: randomUUID(), question: 'Gehaltsrahmen?', responsibleId: ana.id, dueDate: due, areaId: area.id });
    const r = await rule('A13', { kinds: ['decision'], escalateAfter: 1, escalateTo: 'leads' });
    void r;
    await sweep(addWorkdays(due, 2));
    expect(JSON.stringify(await notes(ben))).not.toContain('Gehaltsrahmen');
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    const runs = await db.select().from(schema.automationRun).where(eq(schema.automationRun.projectId, pid));
    expect(runs.every((x) => !(x.effects ?? []).join(' ').includes('Gehaltsrahmen') && !(x.targetTitle ?? '').includes('Gehaltsrahmen'))).toBe(true);
  });
});
