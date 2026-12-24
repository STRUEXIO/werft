import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type T = { id: string; title: string; version: number; completedAt: string | null; dueDate: string | null };

/**
 * Briefing “Joy of Work” Stage B: Undound as a tested counter-operation (AF12) – Completing a repetition and
 * resulting successor; Note states per person (AF08/AF10).
 */
dbDescribe('Backward and guidance', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: User;
  let ben: User;
  let pid: string;
  const as = (u: User) => client(app, u.cookie);
  const tasks = async () => ((await as(ana).get(`/api/projects/${pid}/tasks?state=open`)).data.items as T[]).map((x) => x.title).sort();
  const get = async (id: string) => (await as(ana).get(`/api/tasks/${id}`)).data as T;
  const complete = async (t: T) => (await as(ana).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { completed: true } })).data as T;

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app);
    ana = await inviteNewUser(app, s.cookie, s.workspaceId, 'ana@werft.test');
    ben = await inviteNewUser(app, s.cookie, s.workspaceId, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${s.workspaceId}/projects`, { opId: op(), name: 'Team' })).data.id;
  });

  it('simple task: open again; version check; already open = nothing', async () => {
    let t = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Protokoll' })).data as T;
    t = await complete(t);
    expect((await as(ana).post(`/api/tasks/${t.id}/reopen`, { opId: op(), expectedVersion: t.version - 1 })).status).toBe(409);
    const r = await as(ana).post(`/api/tasks/${t.id}/reopen`, { opId: op(), expectedVersion: t.version });
    expect(r.data).toMatchObject({ successor: null, task: { completedAt: null } });
    const again = await as(ana).post(`/api/tasks/${t.id}/reopen`, { opId: op(), expectedVersion: r.data.task.version });
    expect(again.data.successor).toBeNull();
  });

  it('Repetition: unchanged successor disappears, re-execution creates exactly a new', async () => {
    let t = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Wochenbericht' })).data as T;
    t = (await as(ana).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { dueDate: '2026-11-02', repeat: { unit: 'week', interval: 1, basis: 'due' } } })).data;
    t = await complete(t);
    expect((await tasks()).filter((x) => x === 'Wochenbericht')).toHaveLength(1); // Successor
    const r = await as(ana).post(`/api/tasks/${t.id}/reopen`, { opId: op(), expectedVersion: t.version });
    expect(r.data.successor).toBe('removed');
    expect((await tasks()).filter((x) => x === 'Wochenbericht')).toHaveLength(1); // Only the open again
    t = await complete(await get(t.id));
    expect((await tasks()).filter((x) => x === 'Wochenbericht')).toHaveLength(1); // Exactly one more successor
  });

  it('Repetition: already processed successor remains and is not generated twice', async () => {
    let t = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Teamrunde' })).data as T;
    t = (await as(ana).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { dueDate: '2026-11-03', repeat: { unit: 'week', interval: 1, basis: 'due' } } })).data;
    t = await complete(t);
    const open = ((await as(ana).get(`/api/projects/${pid}/tasks?state=open`)).data.items as T[]).find((x) => x.title === 'Teamrunde')!;
    await as(ben).get(`/api/tasks/${open.id}`); // (ben is not in the project – 404, irrelevant)
    await as(ana).patch(`/api/tasks/${open.id}`, { opId: op(), expectedVersion: open.version, patch: { description: 'Agenda: Budget' } });
    const r = await as(ana).post(`/api/tasks/${t.id}/reopen`, { opId: op(), expectedVersion: t.version });
    expect(r.data.successor).toBe('kept');
    expect((await tasks()).filter((x) => x === 'Teamrunde')).toHaveLength(2);
    await complete(await get(t.id));
    expect((await tasks()).filter((x) => x === 'Teamrunde')).toHaveLength(1); // No second successor
  });

  it('Notes: remembering each person, tips from and back on, resetting', async () => {
    expect((await as(ana).get('/api/me/hints')).data).toEqual({ tips: true, states: {} });
    await as(ana).put('/api/me/hints', { opId: op(), key: 'pin-page:abc', state: 'dismissed' });
    await as(ana).put('/api/me/hints', { opId: op(), key: 'intro:liste', state: 'done' });
    const r = await as(ana).put('/api/me/hints', { opId: op(), key: '_tips', state: 'off' });
    expect(r.data).toEqual({ tips: false, states: { 'pin-page:abc': 'dismissed', 'intro:liste': 'done' } });
    expect((await as(ben).get('/api/me/hints')).data).toEqual({ tips: true, states: {} });
    expect((await as(ana).put('/api/me/hints', { opId: op(), key: 'böse key', state: 'done' })).status).toBe(400);
    await as(ana).put('/api/me/hints', { opId: op(), key: 'intro:liste', state: null });
    expect((await as(ana).get('/api/me/hints')).data.states).toEqual({ 'pin-page:abc': 'dismissed' });
    expect((await as(ana).post('/api/me/hints/reset', { opId: op() })).data).toEqual({ tips: true, states: {} });
  });
});
