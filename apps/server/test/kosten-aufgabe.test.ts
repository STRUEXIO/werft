import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Sums = { planCents: number; openCommittedCents: number; actualCents: number; availableCents: number };

/**
 * ADR 0116 (Nachprüfung 0.111 F05): Kosten einer Aufgabe. Zusage/Ausgabe mit `taskId` verknüpft Position und Aufgabe;
 * die Aufgabe zeigt dieselben Summen wie das Budget, eine Position an zwei Aufgaben zählt nie doppelt; wer das Budget
 * nicht sieht, sieht auch an der Aufgabe keine Beträge (404, keine Verknüpfung).
 */
dbDescribe('Kosten an der Aufgabe', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let gast: User;
  let pid: string;
  let standbau: string;
  let katalog: string;
  let lineId: string;
  const as = (u: User) => client(app, u.cookie);
  const costs = (u: User, tid: string) => as(u).get(`/api/tasks/${tid}/costs`);
  const memberVersion = async (u: User) => ((await as(ana).get(`/api/projects/${pid}/snapshot`)).data.members as { userId: string; version: number }[]).find((m) => m.userId === u.id)!.version;

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Messe' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'helfer@extern.test', access: 'edit', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Hugo Helfer', password: 'geheim-1234' });
    gast = { cookie: cookieFrom(acc.res), id: '' };
    standbau = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Standbau beauftragen' })).data.id;
    katalog = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Katalog drucken' })).data.id;
  });

  it('Plan 1000, Zusage 600 und Ausgabe 200 für die Aufgabe → Aufgabe zeigt offen 400, Ist 200, verfügbar 400', async () => {
    lineId = (await as(ana).post(`/api/projects/${pid}/budget/lines`, { opId: op(), id: randomUUID(), title: 'Standbau', category: 'Messe', planCents: 100000 })).data.id;
    const c = await as(ana).post(`/api/projects/${pid}/budget/lines/${lineId}/commitments`, { opId: op(), id: randomUUID(), title: 'Auftrag Messebau', amountCents: 60000, date: '2027-01-15', taskId: standbau });
    expect(c.status).toBe(201);
    expect(c.data.commitments[0]).toMatchObject({ taskId: standbau, taskTitle: 'Standbau beauftragen' });
    const commitmentId = c.data.commitments[0].id;
    const e = await as(ana).post(`/api/projects/${pid}/budget/lines/${lineId}/expenses`, { opId: op(), id: randomUUID(), title: 'Teilrechnung', amountCents: 20000, date: '2027-02-01', commitmentId, taskId: standbau });
    expect(e.status).toBe(201);
    const r = await costs(ana, standbau);
    expect(r.status).toBe(200);
    expect(r.data.lines).toHaveLength(1);
    expect(r.data.lines[0]).toMatchObject({ id: lineId, linked: true, tasks: [{ id: standbau, title: 'Standbau beauftragen' }] });
    expect(r.data.lines[0].sums as Sums).toMatchObject({ planCents: 100000, openCommittedCents: 40000, actualCents: 20000, availableCents: 40000 });
    // Verknüpfung erscheint an beiden Seiten mit Bedeutung
    const fromTask = (await as(ana).get(`/api/projects/${pid}/links?kind=task&id=${standbau}`)).data.items;
    expect(fromTask).toEqual([expect.objectContaining({ kind: 'budget', id: lineId, relation: 'cost' })]);
    const fromLine = (await as(ana).get(`/api/projects/${pid}/links?kind=budget&id=${lineId}`)).data.items;
    expect(fromLine).toEqual([expect.objectContaining({ kind: 'task', id: standbau, relation: 'costOf' })]);
  });

  it('eine Position an zwei Aufgaben zählt nie doppelt', async () => {
    const r = await as(ana).put(`/api/projects/${pid}/links`, { opId: op(), from: { kind: 'task', id: katalog }, to: { kind: 'budget', id: lineId }, on: true });
    expect(r.status).toBeLessThan(300);
    const k = (await costs(ana, katalog)).data;
    expect(k.lines).toHaveLength(1);
    expect(k.lines[0].sums.actualCents).toBe(20000);
    const all = (await as(ana).get(`/api/projects/${pid}/budget`)).data;
    expect(all.totals).toMatchObject({ planCents: 100000, actualCents: 20000 });
    expect(all.lines[0].tasks.map((t: { title: string }) => t.title).sort()).toEqual(['Katalog drucken', 'Standbau beauftragen']);
  });

  it('ohne Budget-Recht: 404 an der Aufgabe, keine Position unter den Verknüpfungen', async () => {
    expect((await costs(gast, standbau)).status).toBe(404);
    const gl = await as(gast).get(`/api/projects/${pid}/links?kind=task&id=${standbau}`);
    expect(gl.data.items.filter((x: { kind: string }) => x.kind === 'budget')).toEqual([]);
    await as(ana).patch(`/api/projects/${pid}/members/${ben.id}`, { opId: op(), expectedVersion: await memberVersion(ben), patch: { profile: { access: 'view', onlyAssigned: false, ownCreated: false, material: true, intake: 'all' } } });
    expect((await costs(ben, standbau)).status).toBe(404);
    expect(JSON.stringify((await as(ben).get(`/api/projects/${pid}/links?kind=task&id=${standbau}`)).data)).not.toContain('Standbau"');
    // fremde Aufgabe als taskId → 422
    expect((await as(ana).post(`/api/projects/${pid}/budget/lines/${lineId}/expenses`, { opId: op(), id: randomUUID(), title: 'x', amountCents: 1, date: '2027-02-01', taskId: randomUUID() })).status).toBe(422);
  });
});
