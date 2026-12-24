import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Basisplan und Statusbericht (G11, ADR 0091): Basisplan friert Fristen ein; Vergleich zeigt Verschiebungen, Entfallenes
 * und Neues; Bericht fasst Aufgaben, Meilensteine, Entscheidungen, Ziele, Risiken und Budget zusammen – Gäste sehen nur
 * freigegebene Ziele/Risiken, kein Budget, keinen Basisplan.
 */
dbDescribe('Basisplan und Statusbericht', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let gast: User;
  let pid: string;
  const as = (u: User) => client(app, u.cookie);
  const task = async (title: string, dueDate: string, milestone = false) => {
    const t = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title })).data;
    const r = await as(ana).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { dueDate, ...(milestone ? { milestone: true } : {}) } });
    return r.data;
  };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Relaunch' })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['goals', 'budget'] } });
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'kunde@extern.test', access: 'view', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Kim Kunde', password: 'geheim-1234' });
    gast = { cookie: cookieFrom(acc.res), id: '' };
    gast.id = (await as(gast).get('/api/me')).data.user.id;
  });

  it('Basisplan festhalten; Vergleich: später, entfallen, neu; Meilenstein mit Abweichung', async () => {
    const launch = await task('Launch', '2027-06-01', true);
    const texte = await task('Texte liefern', '2027-05-01');
    const alt = await task('Alte Seite sichern', '2027-04-01');
    expect((await as(gast).post(`/api/projects/${pid}/baselines`, { opId: op(), id: randomUUID(), name: 'x' })).status).toBe(403);
    const b = await as(ana).post(`/api/projects/${pid}/baselines`, { opId: op(), id: randomUUID(), name: 'Plan Februar' });
    expect(b.data).toMatchObject({ name: 'Plan Februar', tasks: 3 });
    await as(ana).patch(`/api/tasks/${launch.id}`, { opId: op(), expectedVersion: launch.version, patch: { dueDate: '2027-06-15' } });
    await as(ana).patch(`/api/tasks/${texte.id}`, { opId: op(), expectedVersion: texte.version, patch: { dueDate: '2027-04-25' } });
    await as(ana).del(`/api/tasks/${alt.id}`, { opId: op(), expectedVersion: alt.version });
    await task('Abnahme Kunde', '2027-05-20', true);
    const r = (await as(ana).get(`/api/projects/${pid}/report`)).data;
    expect(r.baseline.name).toBe('Plan Februar');
    const by = (t: string) => r.changes.find((x: { title: string }) => x.title === t);
    expect(by('Launch')).toMatchObject({ state: 'later', deltaDays: 14, milestone: true, planned: '2027-06-01', current: '2027-06-15' });
    expect(by('Texte liefern')).toMatchObject({ state: 'earlier', deltaDays: -6 });
    expect(by('Alte Seite sichern')).toMatchObject({ state: 'removed' });
    expect(by('Abnahme Kunde')).toMatchObject({ state: 'new', milestone: true });
    expect(r.milestones.find((m: { title: string }) => m.title === 'Launch')).toMatchObject({ planned: '2027-06-01', due: '2027-06-15', deltaDays: 14 });
  });

  it('Bericht: Gast sieht nur freigegebene Ziele/Risiken, kein Budget, keinen Basisplan', async () => {
    await as(ana).post(`/api/projects/${pid}/budget/lines`, { opId: op(), id: randomUUID(), title: 'Agentur', planCents: 500000 });
    const g1 = (await as(ana).post(`/api/projects/${pid}/goals`, { opId: op(), id: randomUUID(), title: 'Anfragen über die Website', unit: 'Anfragen', baseline: 5, target: 20 })).data;
    await as(ana).post(`/api/projects/${pid}/goals/${g1.id}/measurements`, { opId: op(), id: randomUUID(), value: 9, date: '2026-10-01' });
    await as(ana).post(`/api/projects/${pid}/goals`, { opId: op(), id: randomUUID(), title: 'Interne Kennzahl' });
    const r1 = (await as(ana).post(`/api/projects/${pid}/risks`, { opId: op(), id: randomUUID(), title: 'Inhalte zu spät', probability: 3, severity: 2 })).data;
    await as(ana).post(`/api/projects/${pid}/risks`, { opId: op(), id: randomUUID(), title: 'Internes Risiko', probability: 1, severity: 1 });
    const v = (await as(ana).get(`/api/projects/${pid}/goals`)).data.goals.find((g: { id: string }) => g.id === g1.id).version;
    await as(ana).patch(`/api/projects/${pid}/goals/${g1.id}`, { opId: op(), expectedVersion: v, patch: { shared: true } });
    await as(ana).patch(`/api/projects/${pid}/risks/${r1.id}`, { opId: op(), expectedVersion: r1.version, patch: { shared: true } });
    const lead = (await as(ana).get(`/api/projects/${pid}/report`)).data;
    expect(lead.goals.map((g: { title: string }) => g.title).sort()).toEqual(['Anfragen über die Website', 'Interne Kennzahl']);
    expect(lead.goals.find((g: { title: string }) => g.title === 'Anfragen über die Website')).toMatchObject({ current: 9, target: 20 });
    expect(lead.budget.planCents).toBe(500000);
    const g = (await as(gast).get(`/api/projects/${pid}/report`)).data;
    expect(g.guestView).toBe(true);
    expect(g.canBaseline).toBe(false);
    expect(lead.canBaseline).toBe(true);
    expect(g.goals.map((x: { title: string }) => x.title)).toEqual(['Anfragen über die Website']);
    expect(g.risks.map((x: { title: string }) => x.title)).toEqual(['Inhalte zu spät']);
    expect(g.budget).toBeNull();
    expect(g.baseline).toBeNull();
    expect(g.changes).toEqual([]);
    expect((await as(gast).get(`/api/projects/${pid}/baselines`)).data.items).toEqual([]);
    expect(JSON.stringify(g)).not.toContain('Intern');
  });
});
