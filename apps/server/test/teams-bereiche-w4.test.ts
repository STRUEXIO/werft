import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * ADR 0169 (briefing “Contexts” W4): Team matching with “no longer in the team” (remains a member), one person
 * in several teams only once in the project, preview before removal (responsibilities, approvals, contributions
 * remain), team change does not change access, explicit withdrawal already.
 */
dbDescribe('W4: Teams and Areas', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let admin: User;
  let ana: User;
  let ben: User;
  let cara: User;
  let pid: string;
  const teamA = randomUUID();
  const teamB = randomUUID();
  const ver: Record<string, number> = { [teamA]: 0, [teamB]: 0 };
  const as = (u: User) => client(app, u.cookie);
  const saveTeam = async (id: string, name: string, memberIds: string[]) => {
    const r = await as(admin).put(`/api/workspaces/${ws}/teams`, { opId: op(), expectedVersion: ver[id], id, name, memberIds, projectIds: [pid] });
    expect(r.status).toBe(200);
    ver[id] = r.data.version;
  };
  const status = async (team: string) => Object.fromEntries(((await as(ana).get(`/api/projects/${pid}/teams`)).data.items as { id: string; members: { name: string; status: string }[] }[]).find((t) => t.id === team)!.members.map((m) => [m.name, m.status]));
  const members = async () => ((await as(ana).get(`/api/projects/${pid}/snapshot`)).data.members as { userId: string }[]).map((m) => m.userId);

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app);
    ws = s.workspaceId;
    admin = { cookie: s.cookie, id: (await client(app, s.cookie).get('/api/me')).data.user.id };
    ana = await inviteNewUser(app, admin.cookie, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin.cookie, ws, 'ben@werft.test');
    cara = await inviteNewUser(app, admin.cookie, ws, 'cara@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Fachtag' })).data.id;
    await saveTeam(teamA, 'Bildung', [ben.id, cara.id]);
    await saveTeam(teamB, 'Technik', [ben.id]);
  });

  it('Person in two teams becomes member only once; takeover is noted', async () => {
    expect((await as(ana).post(`/api/projects/${pid}/members/bulk`, { opId: op(), userIds: [ben.id, cara.id], role: 'member', teamId: teamA })).status).toBe(201);
    const r = await as(ana).post(`/api/projects/${pid}/members/bulk`, { opId: op(), userIds: [ben.id], role: 'member', teamId: teamB });
    expect(r.data).toMatchObject({ added: [], skipped: [{ userId: ben.id, reason: 'member' }] });
    expect((await members()).filter((x) => x === ben.id)).toHaveLength(1);
  });

  it('Team exit: “no longer in the team”, remains a project member with unchanged access', async () => {
    await saveTeam(teamA, 'Bildung', [cara.id]);
    expect(await status(teamA)).toEqual({ cara: 'member', ben: 'left' });
    // Continue to be part of the other team – there as normal
    expect(await status(teamB)).toEqual({ ben: 'member' });
    expect(await members()).toContain(ben.id);
    expect((await as(ben).get(`/api/projects/${pid}`)).status).toBe(200);
    // Group structure for management only
    expect((await as(ben).get(`/api/projects/${pid}/teams`)).status).toBe(403);
  });

  it('Remove with preview: responsibilities, approvals, contributions; only management or the person himself', async () => {
    const t1 = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Programm' })).data;
    const t2 = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Raum' })).data;
    await as(ana).patch(`/api/tasks/${t1.id}/assignees`, { opId: op(), add: [ben.id], remove: [] });
    await as(ana).patch(`/api/tasks/${t2.id}/assignees`, { opId: op(), add: [ben.id, cara.id], remove: [] });
    expect((await as(ana).post(`/api/projects/${pid}/approvals`, { opId: op(), id: randomUUID(), kind: 'task', targetId: t1.id, approverId: ben.id })).status).toBe(201);
    await as(ben).post(`/api/tasks/${t2.id}/comments`, { opId: op(), body: 'Raum 3 ist frei.' });
    const pv = (await as(ana).get(`/api/projects/${pid}/members/${ben.id}/removal`)).data;
    expect(pv.handover.tasks).toEqual([{ id: t1.id, title: t1.title }]);
    expect(pv.approvals).toMatchObject([{ runId: null, blockedAfterRemoval: true }]);
    expect(pv).toMatchObject({ openTasks: 2, soleAssignee: 1, pendingApprovals: 1, upcomingShifts: 0, comments: 1, timeEntries: 0, viaTeams: ['Bildung'] });
    // the person himself sees their preview without team name, other members not at all
    expect((await as(ben).get(`/api/projects/${pid}/members/${ben.id}/removal`)).data.viaTeams).toEqual([]);
    expect((await as(cara).get(`/api/projects/${pid}/members/${ben.id}/removal`)).status).toBe(404);
    // Preview does not change anything
    expect(await members()).toContain(ben.id);
    // Explicit withdrawal; contribution remains
    expect((await as(ana).del(`/api/projects/${pid}/members/${ben.id}`, { opId: op() })).status).toBe(200);
    expect((await as(ben).get(`/api/projects/${pid}`)).status).toBe(404);
    const comments = (await as(ana).get(`/api/tasks/${t2.id}/comments`)).data.items as { body: string }[];
    expect(comments.map((c) => c.body)).toContain('Raum 3 ist frei.');
    // Team remains unchanged, team status no longer shows the person as “no longer in the team”
    expect(await status(teamB)).toEqual({ ben: 'new' });
    expect(await status(teamA)).toEqual({ cara: 'member' });
  });

  it('preserves the assignment change after removing the historical name without deleting the account', async () => {
    const { sql } = await import('../src/platform/db/index.js');
    const id = (await as(ana).post('/api/workspaces/' + ws + '/projects', { opId: op(), name: 'History' })).data.id;
    const root = '/api/projects/' + id;
    await as(ana).post(root + '/members', { opId: op(), userId: cara.id });
    const task = (await as(ana).post(root + '/tasks', { opId: op(), title: 'Review', assigneeIds: [cara.id] })).data;
    expect((await as(ana).del(root + '/members/' + cara.id, { opId: op() })).status).toBe(200);
    const former = async () => (await as(ana).get(root + '/snapshot')).data.formerMembers;
    expect(await former()).toMatchObject([{ userId: cara.id }]);
    // Simulate project-specific redaction independently of user deletion.
    await sql`delete from former_member where project_id = ${id} and user_id = ${cara.id}`;
    expect(await former()).toEqual([]);
    expect((await as(cara).get('/api/me')).status).toBe(200);
    expect((await as(cara).get(root + '/snapshot')).status).toBe(404);
    const history = await as(ana).get(root + '/activity?task=' + task.id);
    expect(history.data.items).toContainEqual(expect.objectContaining({
      meta: expect.objectContaining({ action: 'assigned', removed: [cara.id] }),
    }));
  });

  it('only transfers visible sole assignments after a current preview', async () => {
    const id = (await as(ana).post('/api/workspaces/' + ws + '/projects', { opId: op(), name: 'Change' })).data.id;
    const root = '/api/projects/' + id;
    for (const u of [ben, cara]) await as(ana).post(root + '/members', { opId: op(), userId: u.id });
    const path = root + '/members/' + ben.id;
    const create = async (title: string, assigneeIds: string[]) =>
      (await as(ana).post(root + '/tasks', { opId: op(), title, assigneeIds, dueDate: '2031-02-01' })).data;
    const first = await create('First', [ben.id]);
    const shared = await create('Shared', [ben.id, ana.id]);
    const preview = async () => (await as(ana).get(path + '/removal')).data.handover;
    const old = await preview();
    expect(old.tasks).toEqual([{ id: first.id, title: 'First' }]);
    const transfer = { signature: old.signature, replacement: cara.id };
    for (const replacement of [ben.id, admin.id]) {
      expect((await as(ana).del(path, { opId: op(), transfer: { ...transfer, replacement } })).status).toBe(404);
    }
    await create('Another', [ben.id]);
    expect((await as(ana).del(path, { opId: op(), transfer })).status).toBe(409);
    expect((await as(ben).get(root)).status).toBe(200);
    const body = { opId: op(), transfer: { ...transfer, signature: (await preview()).signature } };
    for (let i = 0; i < 2; i++) expect((await as(ana).del(path, body)).status).toBe(200);
    expect((await as(ben).get(root)).status).toBe(404);
    const tasks = await Promise.all([first, shared].map(async task => (await as(cara).get('/api/tasks/' + task.id)).data));
    expect(tasks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: first.id, assigneeIds: [cara.id], dueDate: '2031-02-01' }),
      expect.objectContaining({ id: shared.id, assigneeIds: [ana.id] }),
    ]));
    const former = async () => (await as(cara).get(root + '/snapshot')).data.formerMembers;
    expect(await former()).toMatchObject([{ userId: ben.id, name: 'ben' }]);
    expect((await as(admin).post('/api/admin/users/' + ben.id + '/deletion', { opId: op(), confirmEmail: 'ben@werft.test' })).status).toBe(200);
    expect(await former()).toEqual([]);
  });
});
