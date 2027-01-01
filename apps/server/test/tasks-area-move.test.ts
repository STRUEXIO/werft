import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

dbDescribe('Task moves into areas', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, cookie: string, pid: string, general: string, privateArea: string;
  let other: { cookie: string; id: string };
  const api = () => client(app, cookie);
  const lists = async () => (await api().get(`/api/projects/${pid}/snapshot`)).data.lists as { id: string; areaId: string | null }[];
  const area = async (name: string) => (await api().post(`/api/projects/${pid}/areas`, { opId: op(), name })).data.id as string;
  const task = async (title: string, extra = {}) => (await api().post(`/api/projects/${pid}/tasks`, { opId: op(), title, listId: general, ...extra })).data;
  const move = (item: { id: string; version: number }, target: string, extra = {}) => api().post(`/api/tasks/${item.id}/move`, { opId: op(), expectedVersion: item.version, listId: target, ...extra });
  beforeAll(async () => {
    await resetDatabase(); app = await makeApp();
    const setup = await setupInstance(app); cookie = setup.cookie;
    pid = (await api().post(`/api/workspaces/${setup.workspaceId}/projects`, { opId: op(), name: 'Bereichswechsel' })).data.id;
    general = (await lists())[0]!.id;
    other = await inviteNewUser(app, cookie, setup.workspaceId, 'other@werft.test');
    await api().post(`/api/projects/${pid}/members`, { opId: op(), userId: other.id });
    privateArea = (await api().post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Für mich', private: true })).data.id;
  });
  it('creates a list and moves parent/subtasks atomically, retaining dates and status; replay creates nothing twice', async () => {
    const destination = await area('Redaktion'), id = randomUUID();
    const original = await task('Material', { dueDate: '2027-03-01' });
    const child = await task('Prüfen', { parentId: original.id });
    const input = { opId: op(), expectedVersion: original.version, listId: id, createListInArea: { areaId: destination, name: 'Aufgaben' } };
    const first = await api().post(`/api/tasks/${original.id}/move`, input);
    expect(first.status).toBe(200);
    expect(first.data).toMatchObject({ listId: id, statusId: original.statusId, dueDate: '2027-03-01' });
    expect((await api().get(`/api/tasks/${child.id}`)).data.listId).toBe(id);
    expect((await api().post(`/api/tasks/${original.id}/move`, input)).data).toEqual(first.data);
    expect((await lists()).filter(list => list.areaId === destination)).toHaveLength(1);
  });
  it('rolls list creation back for version conflicts and direct subtask moves', async () => {
    const destination = await area('Planung'), original = await task('Fassung');
    const result = await move({ ...original, version: 999 }, randomUUID(), { createListInArea: { areaId: destination, name: 'Aufgaben' } });
    expect(result.status).toBe(409);
    const child = await task('Kind', { parentId: original.id });
    expect((await move(child, randomUUID(), { createListInArea: { areaId: destination, name: 'Aufgaben' } })).status).toBe(422);
    expect((await lists()).filter(list => list.areaId === destination)).toHaveLength(0);
  });
  it('does not silently select a list created after the user chose an empty area', async () => {
    const destination = await area('Abstimmung'), original = await task('Zeitgleich');
    await api().post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Bestehende Liste', areaId: destination });
    expect((await move(original, randomUUID(), { createListInArea: { areaId: destination, name: 'Aufgaben' } })).status).toBe(422);
    expect((await lists()).filter(list => list.areaId === destination)).toHaveLength(1);
    expect((await api().get(`/api/tasks/${original.id}`)).data.listId).toBe(general);
  });
  it('keeps private-area protection and leaves no list behind on rejected moves', async () => {
    const assigned = await task('Gemeinsame Arbeit', { assigneeIds: [other.id] });
    expect((await move(assigned, randomUUID(), { createListInArea: { areaId: privateArea, name: 'Aufgaben' } })).status).toBe(422);
    expect((await lists()).filter(list => list.areaId === privateArea)).toHaveLength(0);
    const mine = await task('Mein Entwurf');
    expect((await move(mine, randomUUID(), { createListInArea: { areaId: privateArea, name: 'Aufgaben' } })).status).toBe(200);
    expect((await client(app, other.cookie).get(`/api/tasks/${mine.id}`)).status).toBe(404);
  });
  it('rejects unknown areas and does not create orphan lists', async () => {
    const original = await task('Unbekannt'), before = await lists();
    expect((await move(original, randomUUID(), { createListInArea: { areaId: randomUUID(), name: 'Aufgaben' } })).status).toBe(422);
    expect(await lists()).toEqual(before);
  });
  it('serialises two simultaneous drops into an empty area without duplicate lists or lost tasks', async () => {
    const destination = await area('Gleichzeitig'), first = await task('Eins'), second = await task('Zwei');
    const results = await Promise.all([first, second].map(item => move(item, randomUUID(), { createListInArea: { areaId: destination, name: 'Aufgaben' } })));
    expect(results.map(result => result.status).sort()).toEqual([200, 422]);
    expect((await lists()).filter(list => list.areaId === destination)).toHaveLength(1);
    const actual = await Promise.all([first, second].map(item => api().get(`/api/tasks/${item.id}`)));
    expect(actual.every(result => result.status === 200)).toBe(true);
    expect(actual.filter(result => result.data.listId === general)).toHaveLength(1);
  });
  it('does not let an editing guest create a task list through the move operation', async () => {
    const destination = await area('Gastziel'), original = await task('Für Gäste');
    const invitation = await api().post(`/api/projects/${pid}/guests`, { opId: op(), email: 'guest@extern.test', access: 'edit', wholeProject: true, areaIds: [] });
    const token = invitation.data.acceptUrl.split('/').pop();
    const accepted = await client(app).post(`/api/invitations/${token}/accept`, { name: 'Gast', password: 'geheim-1234' });
    expect(accepted.status).toBe(201);
    const result = await client(app, cookieFrom(accepted.res)).post(`/api/tasks/${original.id}/move`, { opId: op(), expectedVersion: original.version, listId: randomUUID(), createListInArea: { areaId: destination, name: 'Aufgaben' } });
    expect(result.status).toBe(403);
    expect((await lists()).filter(list => list.areaId === destination)).toHaveLength(0);
  });
  it('records the actual area on creation events for general tasks, private tasks and their children', async () => {
    const { sql } = await import('../src/platform/db/index.js');
    const list = await api().post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Private drafts', areaId: privateArea });
    expect(list.status).toBe(201);
    const shared = await task('Shared');
    const restricted = await task('Restricted', { listId: list.data.id });
    const child = await task('Child', { listId: list.data.id, parentId: restricted.id });
    for (const [item, expected] of [[shared, null], [restricted, privateArea], [child, privateArea]] as const) {
      const events = await sql`select scoped, area_id from event where type = 'task.changed'
        and entity_id = ${item.id} and meta->>'action' = 'created'`;
      expect([...events]).toEqual([{ scoped: true, area_id: expected }]);
    }
  });
});
