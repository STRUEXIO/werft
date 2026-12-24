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
    expect(pv).toEqual({ openTasks: 2, soleAssignee: 1, pendingApprovals: 1, upcomingShifts: 0, comments: 1, timeEntries: 0, viaTeams: ['Bildung'] });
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
});
