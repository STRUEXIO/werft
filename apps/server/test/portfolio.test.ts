import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { addDays, todayIn } from '@werft/domain';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Package P24 “Portfolio”: phase and period per project, lobby cards with delay, next milestone and lead,
 * timeline over all own projects – always only visible (access area, guest on individual tasks).
 */
dbDescribe('Portfolio: phase, period, timeline', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let tara: User;
  let pid: string;
  let other: string;
  const today = todayIn('Europe/Berlin');
  const ids: Record<string, string> = {};
  const as = (u: User) => client(app, u.cookie);
  const card = async (u: User, id: string) => ((await as(u).get(`/api/workspaces/${ws}/projects`)).data.items as { id: string }[]).find((p) => p.id === id) as Record<string, any>;

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommercamp' })).data.id;
    other = (await as(ben).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Bens Projekt' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const add = async (title: string, body: Record<string, unknown>) => {
      const t = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title })).data;
      const r = await as(ana).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: body });
      ids[title] = t.id;
      return r.data;
    };
    await add('Anmeldung schließen', { dueDate: addDays(today, 20), milestone: true });
    await add('Programm steht', { dueDate: addDays(today, 5), milestone: true });
    await add('Busse buchen', { dueDate: addDays(today, -2) });
    await add('Zelte zählen', { startDate: addDays(today, -10), dueDate: addDays(today, 40) });
    const done = await add('Kickoff', { dueDate: addDays(today, -30), milestone: true });
    const statuses = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.statuses as { id: string; category: string }[];
    await as(ana).patch(`/api/tasks/${done.id}`, { opId: op(), expectedVersion: done.version, patch: { statusId: statuses.find((s) => s.category === 'done')!.id } });
  });

  it('keeps task totals and milestones separate for populated, empty and inaccessible projects', async () => {
    expect(await card(ben, pid)).toMatchObject({
      openTasks: 4, doneTasks: 1, overdueTasks: 1, nextMilestone: { id: ids['Programm steht'] },
    });
    expect(await card(ben, other)).toMatchObject({
      openTasks: 0, doneTasks: 0, overdueTasks: 0, nextMilestone: null,
    });
    expect(await card(ana, other)).toBeUndefined();
  });

  it('Phase and period: only the line, end not before beginning, course calls the phase', async () => {
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    expect(p).toMatchObject({ phase: 'active', startDate: null, endDate: null });
    expect((await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { startDate: '2026-07-10', endDate: '2026-07-01' } })).status).toBe(422);
    expect((await as(ben).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { phase: 'done' } })).status).toBe(403);
    const r = await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { phase: 'planned', startDate: addDays(today, -14), endDate: addDays(today, 60) } });
    expect(r.data).toMatchObject({ phase: 'planned', startDate: addDays(today, -14), endDate: addDays(today, 60) });
    const act = (await as(ana).get(`/api/projects/${pid}/activity`)).data.items as { meta: { action?: string; name?: string } }[];
    expect(act.some((a) => a.meta.action === 'phase' && a.meta.name === 'planned')).toBe(true);
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: r.data.version, patch: { phase: 'active' } });
  });

  it('Lobby Card: Delay, Next Open Milestone, Lead', async () => {
    const c = await card(ana, pid);
    expect(c).toMatchObject({ phase: 'active', overdueTasks: 1, nextMilestone: { title: 'Programm steht', dueDate: addDays(today, 5) } });
    expect(c.leads).toEqual([{ userId: ana.id, name: 'ana' }]);
    expect((await card(ben, other)).leads.map((l: { name: string }) => l.name)).toEqual(['ben']);
  });

  it('Timeline: only own projects, span and milestones (even completed), no templates', async () => {
    const tpl = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Vorlage' })).data;
    await as(ana).patch(`/api/projects/${tpl.id}`, { opId: op(), expectedVersion: tpl.version, patch: { template: true } });
    const pf = (await as(ana).get(`/api/workspaces/${ws}/portfolio`)).data;
    expect(pf.today).toBe(today);
    expect(pf.items.map((x: { projectId: string }) => x.projectId)).toEqual([pid]); // Not Ben's project, not a template
    const row = pf.items[0];
    expect(row).toMatchObject({ first: addDays(today, -30), last: addDays(today, 40) });
    expect(row.milestones.map((m: { title: string; done: boolean }) => [m.title, m.done])).toEqual([
      ['Kickoff', true],
      ['Programm steht', false],
      ['Anmeldung schließen', false],
    ]);
    expect((await as(ana).get(`/api/workspaces/00000000-0000-0000-0000-000000000000/portfolio`)).status).toBe(404);
  });

  it('Guest on a task: Card and timeline show only this', async () => {
    const r = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'tara@extern.test', access: 'view', wholeProject: false, taskIds: [ids['Anmeldung schließen']] });
    const acc = await client(app).post(`/api/invitations/${r.data.acceptUrl.split('/').pop()}/accept`, { name: 'Tara', password: 'geheim-1234' });
    const cookie = cookieFrom(acc.res);
    tara = { cookie, id: (await client(app, cookie).get('/api/me')).data.user.id };
    const c = await card(tara, pid);
    expect(c).toMatchObject({ overdueTasks: 0, nextMilestone: { title: 'Anmeldung schließen' }, health: null });
    const pf = (await as(tara).get(`/api/workspaces/${ws}/portfolio`)).data;
    expect(pf.items).toHaveLength(1);
    expect(pf.items[0]).toMatchObject({ first: addDays(today, 20), last: addDays(today, 20) });
    expect(pf.items[0].milestones.map((m: { title: string }) => m.title)).toEqual(['Anmeldung schließen']);
  });

  it('Duplicate: copy starts “planned”, period migrates with the new start date', async () => {
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { startDate: '2026-07-01', endDate: '2026-07-31' } });
    // first task date: today − 30 → new start 30 days later postpones everything by +30
    const shiftTo = addDays(addDays(today, -30), 30);
    const copy = (await as(ana).post(`/api/projects/${pid}/duplicate`, { opId: op(), name: 'Sommercamp 2027', shiftTo })).data;
    expect(copy).toMatchObject({ phase: 'planned', startDate: '2026-07-31', endDate: '2026-08-30' });
    const plain = (await as(ana).post(`/api/projects/${pid}/duplicate`, { opId: op(), name: 'Ohne Termin' })).data;
    expect(plain).toMatchObject({ phase: 'planned', startDate: null, endDate: null });
  });

  it('counts subtasks but excludes archived tasks and private milestones of other members', async () => {
    const project = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Card visibility' })).data.id;
    await as(ana).post(`/api/projects/${project}/members`, { opId: op(), userId: ben.id });
    const create = async (title: string, extra: Record<string, string> = {}) =>
      (await as(ana).post(`/api/projects/${project}/tasks`, { opId: op(), title, ...extra })).data;
    const root = await create('Public parent');
    await create('Public child', { parentId: root.id });
    const removed = await create('Archived task');
    expect(await card(ben, project)).toMatchObject({ openTasks: 3 });
    await as(ana).del(`/api/tasks/${removed.id}`, { opId: op() });
    expect(await card(ben, project)).toMatchObject({ openTasks: 2 });
    const area = (await as(ana).post(`/api/projects/${project}/areas`, { opId: op(), name: 'Personal', private: true })).data;
    const list = (await as(ana).post(`/api/projects/${project}/lists`, { opId: op(), name: 'Private list', areaId: area.id })).data;
    const hidden = await create('Private deadline', { listId: list.id });
    await as(ana).patch(`/api/tasks/${hidden.id}`, {
      opId: op(), expectedVersion: hidden.version, patch: { milestone: true, dueDate: addDays(today, -1) },
    });
    expect(await card(ana, project)).toMatchObject({ openTasks: 3, overdueTasks: 1, nextMilestone: { id: hidden.id } });
    expect(await card(ben, project)).toMatchObject({ openTasks: 2, overdueTasks: 0, nextMilestone: null });
  });
  it('limits lobby alerts to visible tools and areas and accounts for partial invoices', async () => {
    const lead = as(ana);
    const p = (await lead.post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Attention' })).data;
    const root = '/api/projects/' + p.id;
    expect((await lead.patch(root, { opId: op(), expectedVersion: p.version, patch: { tools: ['budget', 'goals'] } })).status).toBe(200);
    const area = (await lead.post(root + '/areas', { opId: op(), name: 'Restricted', private: true })).data;
    expect(area.id).toBeTruthy();
    const add = async (path: string, data: object) => {
      const r = await lead.post(root + path, { opId: op(), id: randomUUID(), ...data });
      expect(r.status).toBe(201);
      return r.data;
    };
    const line = await add('/budget/lines', { title: 'Private', planCents: 0, areaId: area.id });
    await add('/budget/lines/' + line.id + '/expenses', { title: 'Expense', amountCents: 5000, date: today });
    await add('/risks', { title: 'Private', probability: 2, severity: 3, areaId: area.id });
    expect(await card(ana, p.id)).toMatchObject({ highRisk: true, budgetDeficit: true });
    expect(await card(ben, p.id)).toBeUndefined();
    await lead.post(root + '/members', { opId: op(), userId: ben.id });
    const checkHidden = async () => {
      const visible = await card(ben, p.id);
      expect(visible).not.toHaveProperty('highRisk');
      expect(visible).not.toHaveProperty('budgetDeficit');
    };
    await checkHidden();
    const shared = await add('/budget/lines', { title: 'Visible', planCents: 6000 });
    const path = '/budget/lines/' + shared.id;
    const order = await add(path + '/commitments', { title: 'Order', amountCents: 6000, date: today });
    await add(path + '/expenses', { title: 'Invoice', commitmentId: order.commitments[0].id, amountCents: 4000, date: today });
    await add('/risks', { title: 'Medium', probability: 2, severity: 2 });
    await checkHidden();
    await add(path + '/expenses', { title: 'Extra', amountCents: 1, date: today });
    await add('/risks', { title: 'High', probability: 3, severity: 3 });
    expect(await card(ben, p.id)).toMatchObject({ highRisk: true, budgetDeficit: true });
    const members = (await lead.get(root + '/snapshot')).data.members as { userId: string; version: number }[];
    const version = members.find(m => m.userId === ben.id)!.version;
    const profile = { access: 'view', onlyAssigned: false, ownCreated: false, material: true, tools: ['docs'] };
    expect((await lead.patch(root + '/members/' + ben.id, { opId: op(), expectedVersion: version, patch: { profile } })).status).toBe(200);
    await checkHidden();
  });
});
