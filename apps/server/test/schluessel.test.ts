import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Package P25: task keys (course-42) and saved views. Numbers are assigned to the database in all ways;
 * abbreviations are unique in the workspace, earlier ones remain valid as a reference; resolution only for
 * visible things.
 */
dbDescribe('Task Keys and Saved Views', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let admin: string;
  let ana: User;
  let ben: User;
  let fremd: User;
  let tara: User;
  let fremdWs: string;
  let pid: string;
  const t: Record<string, { id: string; number: number; version: number }> = {};
  const as = (u: User) => client(app, u.cookie);

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    // Other workspace
    const other = await as({ cookie: admin, id: '' }).post('/api/workspaces', { opId: op(), name: 'Fremd' });
    fremd = await inviteNewUser(app, admin, other.data.workspace.id, 'fremd@werft.test');
    fremdWs = other.data.workspace.id;
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommercamp' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    for (const title of ['Busse buchen', 'Zelte zählen', 'Programm']) t[title] = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title })).data;
  });

  it('Abbreviation from the name, unique in the workspace; numbers run per project, also for subtasks and mass plant', async () => {
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    expect(p.key).toBe('SOMM');
    const p2 = (await as(ben).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommerfest' })).data;
    expect(p2.key).toBe('SOMM2');
    expect(['Busse buchen', 'Zelte zählen', 'Programm'].map((x) => t[x]!.number)).toEqual([1, 2, 3]);
    const sub = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Reisebus', parentId: t['Busse buchen']!.id })).data;
    expect(sub.number).toBe(4);
    const first = (await as(ben).post(`/api/projects/${p2.id}/tasks`, { opId: op(), title: 'Grill' })).data;
    expect(first.number).toBe(1); // Per project from 1
    const lists = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists;
    const bulk = await as(ana).post(`/api/projects/${pid}/tasks/bulk`, { opId: op(), listId: lists[0].id, titles: ['A', 'B'] });
    expect(bulk.data.items.map((x: { number: number }) => x.number)).toEqual([5, 6]);
  });

  it('Table: Search by number or key, sort by number', async () => {
    const find = async (q: string) => ((await as(ana).get(`/api/projects/${pid}/table?q=${encodeURIComponent(q)}`)).data.items as { title: string }[]).map((x) => x.title);
    expect(await find('SOMM-2')).toEqual(['Zelte zählen']);
    expect(await find('#3')).toEqual(['Programm']);
    expect(await find('zelte')).toEqual(['Zelte zählen']);
    const sorted = (await as(ana).get(`/api/projects/${pid}/table?sort=number&dir=desc`)).data.items as { number: number }[];
    expect(sorted.map((x) => x.number)).toEqual([6, 5, 3, 2, 1]);
  });

  it('Resolution and command range: exact key in front, across all of the person\'s workspaces, otherwise 404', async () => {
    expect((await as(ben).get('/api/keys/somm-2')).data).toEqual({ projectId: pid, taskId: t['Zelte zählen']!.id });
    expect((await as(ben).get('/api/keys/SOMM-99')).status).toBe(404);
    expect((await as(ben).get('/api/keys/quatsch')).status).toBe(404);
    expect((await as(fremd).get('/api/keys/SOMM-2')).status).toBe(404);
    // the same abbreviation in another workspace is allowed – and resolves there on your own task
    const fp = (await as(fremd).post(`/api/workspaces/${fremdWs}/projects`, { opId: op(), name: 'Sommer' })).data;
    expect(fp.key).toBe('SOMM');
    const ft = (await as(fremd).post(`/api/projects/${fp.id}/tasks`, { opId: op(), title: 'Eigenes' })).data;
    expect((await as(fremd).get('/api/keys/SOMM-1')).data.taskId).toBe(ft.id);
    const s = (await as(ben).get('/api/search?q=SOMM-1')).data.tasks;
    expect(s[0]).toMatchObject({ key: 'SOMM-1', title: 'Busse buchen' });
  });

  it('Change abbreviation: only lead, format, unique; the old one remains valid as a reference and is not reassigned', async () => {
    let p = (await as(ana).get(`/api/projects/${pid}`)).data;
    expect((await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { key: '1AB' } })).status).toBe(400);
    expect((await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { key: 'somm2' } })).status).toBe(422);
    expect((await as(ben).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { key: 'CAMP' } })).status).toBe(403);
    p = (await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { key: 'camp' } })).data;
    expect(p.key).toBe('CAMP');
    expect((await as(ben).get('/api/keys/CAMP-2')).data.taskId).toBe(t['Zelte zählen']!.id);
    expect((await as(ben).get('/api/keys/SOMM-2')).data.taskId).toBe(t['Zelte zählen']!.id);
    expect((await as(ben).get('/api/search?q=somm-3')).data.tasks[0]).toMatchObject({ key: 'CAMP-3' });
    // “SOMM” is still occupied
    const p3 = (await as(ben).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommerakademie' })).data;
    expect(p3.key).toBe('SOMM3');
  });

  it('Guest sees only his task – keys of other tasks do not resolve', async () => {
    const r = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'tara@extern.test', access: 'view', wholeProject: false, taskIds: [t['Programm']!.id] });
    const acc = await client(app).post(`/api/invitations/${r.data.acceptUrl.split('/').pop()}/accept`, { name: 'Tara', password: 'geheim-1234' });
    const cookie = cookieFrom(acc.res);
    tara = { cookie, id: (await client(app, cookie).get('/api/me')).data.user.id };
    expect((await as(tara).get('/api/keys/CAMP-3')).status).toBe(200);
    expect((await as(tara).get('/api/keys/CAMP-2')).status).toBe(404);
  });

  it('Duplicate: new abbreviation, numbers from 1', async () => {
    const copy = (await as(ana).post(`/api/projects/${pid}/duplicate`, { opId: op(), name: 'Camp 2027' })).data;
    expect(copy.key).toBe('CAMP2'); // “CAMP” is awarded
    const items = (await as(ana).get(`/api/projects/${copy.id}/table?sort=number&state=all`)).data.items as { number: number }[];
    expect(items.map((x) => x.number)).toEqual([1, 2, 3, 4, 5]);
  });

  it('Views: personal and shared; rights for owners and management; guests only for themselves', async () => {
    const mine = (await as(ben).post(`/api/projects/${pid}/views`, { opId: op(), name: 'Meine Überfälligen', filters: { assignee: 'me', due: 'overdue' } })).data;
    expect(mine).toMatchObject({ name: 'Meine Überfälligen', shared: false, mine: true, filters: { assignee: 'me', due: 'overdue' } });
    const team = (await as(ben).post(`/api/projects/${pid}/views`, { opId: op(), name: 'Meilensteine', filters: { milestones: true, sort: 'due' }, shared: true })).data;
    expect((await as(ben).post(`/api/projects/${pid}/views`, { opId: op(), name: 'X', filters: { quatsch: 1 } })).status).toBe(400);
    const anaViews = (await as(ana).get(`/api/projects/${pid}/views`)).data.items as { id: string; mine: boolean }[];
    expect(anaViews.map((v) => v.id)).toEqual([team.id]); // Ben's personal not
    expect(anaViews[0]!.mine).toBe(true); // Line may change divided
    expect((await as(ana).patch(`/api/views/${mine.id}`, { opId: op(), expectedVersion: 1, patch: { name: 'x' } })).status).toBe(404);
    expect((await as(ana).patch(`/api/views/${team.id}`, { opId: op(), expectedVersion: 1, patch: { name: 'Meilensteine (Team)' } })).data.name).toBe('Meilensteine (Team)');
    expect((await as(ana).patch(`/api/views/${team.id}`, { opId: op(), expectedVersion: 1, patch: { name: 'alt' } })).status).toBe(409);
    // Ana (lead) shares a view; Ben (member) must not change it
    const lead = (await as(ana).post(`/api/projects/${pid}/views`, { opId: op(), name: 'Leitung', filters: {}, shared: true })).data;
    expect((await as(ben).patch(`/api/views/${lead.id}`, { opId: op(), expectedVersion: 1, patch: { name: 'x' } })).status).toBe(403);
    expect((await as(ben).del(`/api/views/${lead.id}`, { opId: op() })).status).toBe(403);
    // Guest: only in person, sharing is ignored
    const g = await as(tara).post(`/api/projects/${pid}/views`, { opId: op(), name: 'Gast', filters: {}, shared: true });
    expect(g.status).toBe(201);
    expect(g.data.shared).toBe(false);
    expect(((await as(tara).get(`/api/projects/${pid}/views`)).data.items as { name: string }[]).map((v) => v.name).sort()).toEqual(['Gast', 'Leitung', 'Meilensteine (Team)']);
    // Delete
    expect((await as(ben).del(`/api/views/${mine.id}`, { opId: op() })).status).toBe(200);
    expect(((await as(ben).get(`/api/projects/${pid}/views`)).data.items as { id: string }[]).some((v) => v.id === mine.id)).toBe(false);
  });

  it('returns the persisted task including generated values and ordered relations on create and replay', async () => {
    const api = as(ana);
    const project = (await api.post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Creation checks' })).data;
    const path = `/api/projects/${project.id}`;
    await api.post(path + '/members', { opId: op(), userId: ben.id });
    const labels = [];
    for (const name of ['First', 'Second']) {
      labels.push((await api.post(path + '/labels', { opId: op(), name, color: 'red' })).data.id);
    }
    const input = {
      opId: op(), title: 'Ordered relations', assigneeIds: [ben.id, ana.id, ben.id],
      labelIds: [labels[1], labels[0], labels[1]],
    };
    const created = await api.post(path + '/tasks', input);
    expect(created.status).toBe(201);
    expect(created.data.number).toBe(1);
    expect(created.data.assigneeIds).toHaveLength(2);
    expect(created.data.labelIds).toHaveLength(2);
    expect((await api.get('/api/tasks/' + created.data.id)).data).toEqual(created.data);
    expect((await api.post(path + '/tasks', input)).data).toEqual(created.data);

    const { db, schema } = await import('../src/platform/db/index.js');
    await expect(db.transaction(async tx => {
      const [row] = await tx.insert(schema.task).values({
        workspaceId: ws, projectId: project.id, listId: created.data.listId,
        statusId: created.data.statusId, title: 'Rollback', position: 'a1', createdBy: ana.id,
      }).returning();
      expect(row!.number).toBe(2);
      throw new Error('test rollback');
    })).rejects.toThrow('test rollback');

    const tasks = await Promise.all(Array.from({ length: 6 }, (_, index) =>
      api.post(path + '/tasks', { opId: op(), title: 'Concurrent ' + index })));
    expect(tasks.map(t => t.data.number).sort((a, b) => a - b)).toEqual([2, 3, 4, 5, 6, 7]);
    for (const task of tasks) expect((await api.get('/api/tasks/' + task.data.id)).data).toEqual(task.data);
  });

  it('creates a batch once and returns each persisted task in input order', async () => {
    const api = as(ana);
    const project = (await api.post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Batch checks' })).data;
    const path = `/api/projects/${project.id}/tasks`;
    const batch = path + '/bulk';
    const input = { opId: op(), titles: ['First', 'Second', 'Third'] };
    const invalid = await api.post(batch, { opId: op(), titles: ['Before', '', 'After'] });
    expect(invalid.status).toBe(400);
    expect((await api.get(path)).data.items).toHaveLength(0);
    const created = await api.post(batch, input);
    expect(created.status).toBe(201);
    expect(created.data.items.map((t: { title: string }) => t.title)).toEqual(input.titles);
    expect(created.data.items.map((t: { number: number }) => t.number)).toEqual([1, 2, 3]);
    for (const item of created.data.items) {
      expect((await api.get('/api/tasks/' + item.id)).data).toEqual(item);
    }
    expect((await api.post(batch, input)).data).toEqual(created.data);
    expect((await api.post(batch, { ...input, titles: ['Different'] })).status).toBe(409);
    expect((await api.get(path)).data.items).toHaveLength(3);
  });
});
