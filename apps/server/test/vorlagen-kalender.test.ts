import { beforeAll, describe, expect, it } from 'vitest';
import { nextOnDate } from '@werft/contracts';
import { todayIn } from '@werft/domain';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

describe('Kalenderdatum in Vorlagen (ADR 0345)', () => {
  it('nächster passender Tag, Monatsende, Jahreswechsel', () => {
    expect(nextOnDate('2026-12-12', { months: [3], day: 15 })).toBe('2027-03-15');
    expect(nextOnDate('2026-03-15', { months: [3], day: 15 })).toBe('2026-03-15');
    expect(nextOnDate('2026-03-16', { months: [3, 10], day: 15 })).toBe('2026-10-15');
    expect(nextOnDate('2026-01-31', { months: [2], day: 31 })).toBe('2026-02-28');
    expect(nextOnDate('2026-12-02', { months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], day: 1 })).toBe('2027-01-01');
  });
});

dbDescribe('Vorlagen mit festen Monaten', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, ws: string;
  let ana: { cookie: string; id: string };
  const c = () => client(app, ana.cookie);
  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const setup = await setupInstance(app);
    ws = setup.workspaceId;
    ana = await inviteNewUser(app, setup.cookie, ws, 'pflege@werft.test');
  });

  it('Pflegevertrag: erste Termine im Jahr gesetzt, jährlich wiederkehrend', async () => {
    const pid = (await c().post(`/api/workspaces/${ws}/blueprints/T96/install`, { opId: op(), name: 'Wohnanlage Lindenhof', anchors: {}, roles: {}, modules: [] })).data.id;
    const tasks = (await c().get(`/api/projects/${pid}/tasks?state=open`)).data.items as { title: string; dueDate: string | null; repeat: { unit: string } | null }[];
    const today = todayIn('Europe/Berlin');
    const fr = tasks.find((t) => t.title.startsWith('Frühjahrsputz'))!;
    expect(fr.dueDate).toBe(nextOnDate(today, { months: [3], day: 15 }));
    expect(fr.repeat?.unit).toBe('year');
    expect(tasks.find((t) => t.title.startsWith('Hecken'))!.dueDate!.slice(5)).toBe('06-25');
  });
});

dbDescribe('Branche der Arbeitsgruppe und Datenhinweis (ADR 0345)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, ws: string;
  let ana: { cookie: string; id: string };
  const c = () => client(app, ana.cookie);
  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const setup = await setupInstance(app);
    ws = setup.workspaceId;
    const admin = client(app, setup.cookie);
    const w = (await admin.get(`/api/workspaces/${ws}`)).data;
    const r = await admin.patch(`/api/workspaces/${ws}`, { opId: op(), expectedVersion: w.version, patch: { industry: 'healthcare' } });
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.industry).toBe('healthcare');
    expect((await admin.patch(`/api/workspaces/${ws}`, { opId: op(), expectedVersion: r.data.version, patch: { industry: 'nope' } })).status).toBe(400);
    ana = await inviteNewUser(app, setup.cookie, ws, 'praxis@werft.test');
  });

  it('Praxis-Vorlage setzt den Datenhinweis; Leitung ändert ihn', async () => {
    const pid = (await c().post(`/api/workspaces/${ws}/blueprints/T116/install`, { opId: op(), name: 'QM Praxis Dr. Muster', anchors: {}, roles: {}, modules: [] })).data.id;
    const p = (await c().get(`/api/projects/${pid}`)).data;
    const project = p.project ?? p;
    expect(project.dataNotice ?? '').toContain('Patientendaten');
    const u = await c().patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: project.version, patch: { dataNotice: null } });
    expect((u.data.project ?? u.data).dataNotice).toBeNull();
  });
});
