import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * F12 (ADR 0288): Zeiten über Projekte – Kunde/Kostenstelle am Projekt, „Meine Zeiten“ mit Woche einreichen,
 * Auswertung nach Kunde, Kostenstelle, Projekt, Person, Tätigkeit (Entwurf/eingereicht/freigegeben), CSV.
 * Sicht nach dem Insel-Prinzip: eigene geleitete Projekte oder Recht „Zeiten auswerten“ der Arbeitsgruppe.
 */
dbDescribe('Zeiten über Projekte (F12)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: User;
  let ws: string;
  let ana: User; // Leitung von beiden Projekten
  let ben: User; // Mitglied, bucht
  let cleo: User; // Buchhaltung
  let p1: string;
  let p2: string;
  let t1: string;
  const as = (u: User) => client(app, u.cookie);
  const book = (u: User, pid: string, day: string, minutes: number, extra: Record<string, unknown> = {}) =>
    as(u).post(`/api/projects/${pid}/time`, { opId: op(), id: randomUUID(), day, minutes, ...extra });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app);
    ws = s.workspaceId;
    admin = { cookie: s.cookie, id: (await client(app, s.cookie).get('/api/me')).data.user.id };
    ana = await inviteNewUser(app, s.cookie, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, s.cookie, ws, 'ben@werft.test');
    cleo = await inviteNewUser(app, s.cookie, ws, 'cleo@werft.test');
    for (const name of ['Stadtfest', 'Intern']) {
      const p = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name })).data;
      await as(ana).patch(`/api/projects/${p.id}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['time'] } });
      await as(ana).post(`/api/projects/${p.id}/members`, { opId: op(), userId: ben.id });
      if (name === 'Stadtfest') p1 = p.id;
      else p2 = p.id;
    }
    const list = (await as(ana).get(`/api/projects/${p1}/snapshot`)).data.lists[0].id;
    t1 = (await as(ana).post(`/api/projects/${p1}/tasks`, { opId: op(), title: 'Vertraulicher Aufgabentitel', listId: list })).data.id;
  });

  it('Kunde und Kostenstelle pflegt die Leitung; Mitglieder lesen', async () => {
    expect((await as(ben).put(`/api/projects/${p1}/time-billing`, { opId: op(), customer: 'X', costCenter: null, billable: true })).status).toBe(403);
    const r = await as(ana).put(`/api/projects/${p1}/time-billing`, { opId: op(), customer: 'Stadt Eberbach', costCenter: '4711', billable: true });
    expect(r.status).toBe(200);
    expect((await as(ben).get(`/api/projects/${p1}/time-billing`)).data).toMatchObject({ customer: 'Stadt Eberbach', costCenter: '4711', billable: true, suggestions: { customers: ['Stadt Eberbach'] } });
    await as(ana).put(`/api/projects/${p2}/time-billing`, { opId: op(), customer: null, costCenter: '9000', billable: false });
  });

  it('Meine Zeiten: alle Projekte einer Woche, Woche auf einmal einreichen', async () => {
    expect((await book(ben, p1, '2026-11-30', 90, { taskId: t1, activity: 'Planung' })).status).toBe(201);
    expect((await book(ben, p1, '2026-12-01', 60, { activity: 'Aufbau' })).status).toBe(201);
    expect((await book(ben, p2, '2026-12-01', 30, { activity: 'Planung' })).status).toBe(201);
    const w = (await as(ben).get('/api/me/time?from=2026-11-30&to=2026-12-06')).data;
    expect(w.entries).toHaveLength(3);
    expect(w.days).toEqual({ '2026-11-30': 90, '2026-12-01': 90 });
    expect(w.entries[0]).toMatchObject({ projectName: 'Stadtfest', taskTitle: 'Vertraulicher Aufgabentitel', canEdit: true, state: 'draft' });
    expect(w.draftMinutes).toBe(180);
    const s = await as(ben).post('/api/me/time-submit', { opId: op(), from: '2026-11-30', to: '2026-12-06' });
    expect(s.data).toEqual({ count: 3, projects: 2 });
    expect((await as(ben).get('/api/me/time?from=2026-11-30&to=2026-12-06')).data.submittedMinutes).toBe(180);
    expect((await as(ben).get('/api/me/time?from=2026-01-01&to=2026-12-31')).status).toBe(400);
  });

  it('Auswertung der Leitung: eigene Projekte, nach Kunde und Person, freigegeben getrennt', async () => {
    await book(ana, p2, '2026-12-02', 45, { activity: 'Abstimmung' });
    expect((await as(ana).post(`/api/projects/${p1}/time-reports`, { opId: op(), id: randomUUID(), from: '2026-11-01', to: '2026-12-31' })).status).toBe(201);
    const q = (g: string, extra = '') => as(ana).get(`/api/workspaces/${ws}/time-evaluation?from=2026-11-01&to=2026-12-31&group=${g}${extra}`);
    const c = (await q('customer')).data;
    expect(c).toMatchObject({ scope: 'lead', projects: 2, customers: ['Stadt Eberbach'], costCenters: ['4711', '9000'] });
    const city = c.rows.find((r: { label: string }) => r.label === 'Stadt Eberbach');
    expect(city).toMatchObject({ submittedMinutes: 150, releasedMinutes: 150, billableMinutes: 150, draftMinutes: 0 });
    const none = c.rows.find((r: { label: string }) => r.label === '—');
    expect(none).toMatchObject({ submittedMinutes: 30, draftMinutes: 45, releasedMinutes: 0, billableMinutes: 0 });
    expect(c.total).toMatchObject({ submittedMinutes: 180, draftMinutes: 45, releasedMinutes: 150 });
    const people = (await q('person')).data.rows.map((r: { label: string }) => r.label);
    expect(people).toEqual(expect.arrayContaining(['ben', 'ana']));
    expect((await q('activity', '&state=released')).data.rows.map((r: { label: string; releasedMinutes: number }) => [r.label, r.releasedMinutes])).toEqual(expect.arrayContaining([['Planung', 90], ['Aufbau', 60]]));
    expect((await q('project', '&costCenter=9000')).data.rows).toHaveLength(1);
  });

  it('Ohne Leitung und ohne Recht: leere Auswertung; mit Recht der Arbeitsgruppe: alle Projekte, CSV ohne Inhalte', async () => {
    const url = `/api/workspaces/${ws}/time-evaluation?from=2026-11-01&to=2026-12-31&group=project`;
    expect((await as(cleo).get(url)).data).toMatchObject({ scope: 'lead', projects: 0, rows: [] });
    expect((await as(ana).put(`/api/workspaces/${ws}/time-viewers/${cleo.id}`, { opId: op() })).status).toBe(403);
    const g = await as(admin).put(`/api/workspaces/${ws}/time-viewers/${cleo.id}`, { opId: op() });
    expect(g.status).toBe(200);
    expect(g.data.items.map((x: { userId: string }) => x.userId)).toEqual([cleo.id]);
    const r = (await as(cleo).get(url)).data;
    expect(r).toMatchObject({ scope: 'workspace', projects: 2 });
    expect(r.total.submittedMinutes + r.total.draftMinutes).toBe(225);
    const csv = await app.request(`${url}&format=csv`, { headers: { cookie: cleo.cookie } });
    expect(csv.headers.get('content-type')).toContain('text/csv');
    const text = await csv.text();
    expect(text).toContain('Tag;Projekt;Kürzel;Kunde;Kostenstelle;Abrechenbar;Person;Tätigkeit;Minuten;Stunden;Stand');
    expect(text).toContain('Stadt Eberbach;4711;ja;ben;Planung;90;1,50;freigegeben');
    expect(text).not.toContain('Vertraulicher Aufgabentitel');
    const { sql } = await import('../src/platform/db/index.js');
    expect((await sql`select count(*)::int as n from audit_log where action = 'export.time'`)[0]!.n).toBe(1);
    expect((await sql`select count(*)::int as n from audit_log where action = 'workspace.time-viewer.grant'`)[0]!.n).toBe(1);
    // Ende der Mitgliedschaft beendet das Recht
    await as(admin).del(`/api/workspaces/${ws}/members/${cleo.id}`, { opId: op() });
    expect((await as(admin).get(`/api/workspaces/${ws}/time-viewers`)).data.items).toEqual([]);
  });
});
