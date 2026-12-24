import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * ADR 0102: Time zone and calendar of the workspace – default Baden-Württemberg; working days in templates skip
 * holidays; time zone is default for new dates.
 */
dbDescribe('Workspace calendar', () => {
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

  it('Default working days in Baden-Württemberg exclude Good Friday and Easter Monday in template previews', async () => {
    const w = (await as(ana.cookie).get(`/api/workspaces/${ws}`)).data;
    expect(w.holidays).toBe('DE-BW');
    expect(w.timeZone).toMatch(/\//);
    const plan = async () => (await as(ana.cookie).post(`/api/workspaces/${ws}/blueprints/T13/plan`, { anchors: { workshop: '2027-04-01' } })).data.dated as { title: string; date: string }[];
    // 5 working days before 01.04.2027: without public holidays Do 25.03., with Good Friday / East Monday (BW) Di 23.03.
    expect((await plan()).find((d) => d.title === 'Unterlagen fertigstellen')!.date).toBe('2027-03-23');
    // Members change nothing; administration switches to “no holidays”
    expect((await as(ana.cookie).patch(`/api/workspaces/${ws}`, { opId: op(), expectedVersion: w.version, patch: { holidays: 'none' } })).status).toBe(403);
    const r = await as(admin).patch(`/api/workspaces/${ws}`, { opId: op(), expectedVersion: w.version, patch: { holidays: 'none' } });
    expect(r.status).toBe(200);
    expect(r.data.holidays).toBe('none');
    expect((await plan()).find((d) => d.title === 'Unterlagen fertigstellen')!.date).toBe('2027-03-25');
    expect((await as(admin).patch(`/api/workspaces/${ws}`, { opId: op(), expectedVersion: r.data.version, patch: { holidays: 'DE-XX' } })).status).toBe(400);
  });

  it('Time zone: new events; invalid zone rejected', async () => {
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
