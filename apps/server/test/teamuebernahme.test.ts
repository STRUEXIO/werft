import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Audit 0.36 F02: “Pick people or team into the project” – preview, one-time takeover, no silent access
 * extension for later team changes (only a hint that can be hidden).
 */
dbDescribe('Bringing the team into the project', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let admin: User;
  let ana: User;
  let ben: User;
  let cara: User;
  let lea: User;
  let pid: string;
  const teamId = randomUUID();
  let teamVersion = 0;
  const as = (u: User) => client(app, u.cookie);
  const saveTeam = async (memberIds: string[], projectIds: string[]) => {
    const r = await as(admin).put(`/api/workspaces/${ws}/teams`, { opId: op(), expectedVersion: teamVersion, id: teamId, name: 'Kommunikation', memberIds, projectIds });
    expect(r.status).toBe(200);
    teamVersion = r.data.version;
  };
  const teams = async () => (await as(ana).get(`/api/projects/${pid}/teams`)).data.items;
  const people = async () => ((await as(ana).get(`/api/projects/${pid}/snapshot`)).data.members as { userId: string }[]).map((m) => m.userId).sort();

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app);
    ws = s.workspaceId;
    admin = { cookie: s.cookie, id: (await client(app, s.cookie).get('/api/me')).data.user.id };
    ana = await inviteNewUser(app, admin.cookie, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin.cookie, ws, 'ben@werft.test');
    cara = await inviteNewUser(app, admin.cookie, ws, 'cara@werft.test');
    lea = await inviteNewUser(app, admin.cookie, ws, 'lea@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Relaunch' })).data.id;
    await saveTeam([ana.id, ben.id, cara.id], [pid]);
  });

  it('Preview: who comes to it, who is already there; only for project management', async () => {
    const [t] = await teams();
    expect(t).toMatchObject({ id: teamId, name: 'Kommunikation', assigned: true });
    expect(t.members.map((m: { name: string; status: string }) => [m.name, m.status])).toEqual([
      ['ana', 'lead'],
      ['ben', 'new'],
      ['cara', 'new'],
    ]);
    // Team assignment alone does not bring anyone into the project (no silent rights)
    expect(await people()).toEqual([ana.id]);
    expect(t.unseen.sort()).toEqual([ben.id, cara.id].sort());
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: lea.id });
    expect((await as(lea).get(`/api/projects/${pid}/teams`)).status).toBe(403);
  });

  it('Takeover: all new ones at once, with role; already existing ones are skipped; repeatable', async () => {
    const body = { opId: op(), userIds: [ana.id, ben.id, cara.id], role: 'member', teamId };
    const r = await as(ana).post(`/api/projects/${pid}/members/bulk`, body);
    expect(r.status).toBe(201);
    expect(r.data.added.map((m: { userId: string; role: string }) => [m.userId, m.role]).sort()).toEqual(
      [
        [ben.id, 'member'],
        [cara.id, 'member'],
      ].sort(),
    );
    expect(r.data.skipped).toEqual([{ userId: ana.id, reason: 'member' }]);
    expect((await as(ana).post(`/api/projects/${pid}/members/bulk`, body)).data.added).toHaveLength(2); // same opId: same result
    expect(await people()).toEqual([ana.id, ben.id, cara.id, lea.id].sort());
    const act = (await as(ana).get(`/api/projects/${pid}/activity`)).data.items as { meta: { action?: string; name?: string; added?: string[] } }[];
    expect(act.find((a) => a.meta.action === 'people-added')).toMatchObject({ meta: { name: 'Kommunikation' } });
    expect((await teams())[0].unseen).toEqual([]);
  });

  it('later new to the team: no access, only a hint – hideable', async () => {
    const dan = await inviteNewUser(app, admin.cookie, ws, 'dan@werft.test');
    await saveTeam([ana.id, ben.id, cara.id, dan.id], [pid]);
    expect(await people()).not.toContain(dan.id);
    expect((await as(dan).get(`/api/projects/${pid}`)).status).toBe(404);
    expect((await teams())[0].unseen).toEqual([dan.id]);
    expect((await as(ana).put(`/api/projects/${pid}/teams/${teamId}/seen`, { opId: op() })).status).toBe(200);
    expect((await teams())[0].unseen).toEqual([]);
    // Removing from the team does not take anyone’s access
    await saveTeam([ana.id], [pid]);
    expect(await people()).toContain(ben.id);
  });
});
