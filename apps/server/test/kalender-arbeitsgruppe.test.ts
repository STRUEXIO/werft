import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * ADR 0102: Zeitzone und Feiertagskalender der Arbeitsgruppe – Vorgabe Baden-Württemberg; Werktage in Vorlagen
 * überspringen Feiertage; Zeitzone ist Vorgabe für neue Termine. Nur die Administration ändert.
 */
dbDescribe('Kalender der Arbeitsgruppe', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let admin: string;
  let ana: User;
  const as = (c: string) => client(app, c);

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
  });

  it('Vorgabe Baden-Württemberg; Werktage in der Vorlagen-Vorschau überspringen Karfreitag und Ostermontag', async () => {
    const w = (await as(ana.cookie).get(`/api/workspaces/${ws}`)).data;
    expect(w.holidays).toBe('DE-BW');
    expect(w.timeZone).toMatch(/\//);
    const plan = async () => (await as(ana.cookie).post(`/api/workspaces/${ws}/blueprints/T13/plan`, { anchors: { workshop: '2027-04-01' } })).data.dated as { title: string; date: string }[];
    // 5 Werktage vor Do 01.04.2027: ohne Feiertage Do 25.03., mit Karfreitag/Ostermontag (BW) Di 23.03.
    expect((await plan()).find((d) => d.title === 'Unterlagen fertigstellen')!.date).toBe('2027-03-23');
    // Mitglieder ändern nichts; Administration schaltet auf „keine Feiertage“
    expect((await as(ana.cookie).patch(`/api/workspaces/${ws}`, { opId: op(), expectedVersion: w.version, patch: { holidays: 'none' } })).status).toBe(403);
    const r = await as(admin).patch(`/api/workspaces/${ws}`, { opId: op(), expectedVersion: w.version, patch: { holidays: 'none' } });
    expect(r.status).toBe(200);
    expect(r.data.holidays).toBe('none');
    expect((await plan()).find((d) => d.title === 'Unterlagen fertigstellen')!.date).toBe('2027-03-25');
    expect((await as(admin).patch(`/api/workspaces/${ws}`, { opId: op(), expectedVersion: r.data.version, patch: { holidays: 'DE-XX' } })).status).toBe(400);
  });

  it('Zeitzone: Vorgabe für neue Termine; ungültige Zone abgelehnt', async () => {
    const w = (await as(admin).get(`/api/workspaces/${ws}`)).data;
    expect((await as(admin).patch(`/api/workspaces/${ws}`, { opId: op(), expectedVersion: w.version, patch: { timeZone: 'Mars/Olympus' } })).status).toBe(400);
    const r = await as(admin).patch(`/api/workspaces/${ws}`, { opId: op(), expectedVersion: w.version, patch: { timeZone: 'Europe/London' } });
    expect(r.data.timeZone).toBe('Europe/London');
    const pid = (await as(ana.cookie).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'London' })).data.id;
    const p = (await as(ana.cookie).get(`/api/projects/${pid}`)).data;
    await as(ana.cookie).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['events'] } });
    expect((await as(ana.cookie).get(`/api/projects/${pid}/events`)).data.timeZone).toBe('Europe/London');
    const e = await as(ana.cookie).post(`/api/projects/${pid}/events`, { opId: op(), id: randomUUID(), title: 'Call', when: { allDay: false, startDay: '2027-01-12', startTime: '10:00', endTime: '11:00' } });
    expect(e.data).toMatchObject({ timeZone: 'Europe/London', startTime: '10:00' });
    expect(e.data.startAt).toBe('2027-01-12T10:00:00.000Z');
  });
});
