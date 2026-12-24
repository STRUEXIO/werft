import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * ADR 0169 (Briefing „Zusammenhänge“ W4): Teamabgleich mit „nicht mehr im Team“ (bleibt Mitglied), eine Person in
 * mehreren Teams nur einmal im Projekt, Vorschau vor dem Entfernen (Zuständigkeiten, Abnahmen, Beiträge bleiben),
 * Teamwechsel ändert keinen Zugriff, ausdrücklicher Entzug schon.
 */
dbDescribe('W4: Teams und Bereiche', () => {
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

  it('Person in zwei Teams wird nur einmal Mitglied; Übernahme wird gemerkt', async () => {
    expect((await as(ana).post(`/api/projects/${pid}/members/bulk`, { opId: op(), userIds: [ben.id, cara.id], role: 'member', teamId: teamA })).status).toBe(201);
    const r = await as(ana).post(`/api/projects/${pid}/members/bulk`, { opId: op(), userIds: [ben.id], role: 'member', teamId: teamB });
    expect(r.data).toMatchObject({ added: [], skipped: [{ userId: ben.id, reason: 'member' }] });
    expect((await members()).filter((x) => x === ben.id)).toHaveLength(1);
  });

  it('Teamaustritt: „nicht mehr im Team“, bleibt Projektmitglied mit unverändertem Zugriff', async () => {
    await saveTeam(teamA, 'Bildung', [cara.id]);
    expect(await status(teamA)).toEqual({ cara: 'member', ben: 'left' });
    // im anderen Team weiterhin dabei – dort ganz normal
    expect(await status(teamB)).toEqual({ ben: 'member' });
    expect(await members()).toContain(ben.id);
    expect((await as(ben).get(`/api/projects/${pid}`)).status).toBe(200);
    // Gruppenstruktur nur für die Leitung
    expect((await as(ben).get(`/api/projects/${pid}/teams`)).status).toBe(403);
  });

  it('Entfernen mit Vorschau: Zuständigkeiten, Abnahmen, Beiträge; nur Leitung oder die Person selbst', async () => {
    const t1 = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Programm' })).data;
    const t2 = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Raum' })).data;
    await as(ana).patch(`/api/tasks/${t1.id}/assignees`, { opId: op(), add: [ben.id], remove: [] });
    await as(ana).patch(`/api/tasks/${t2.id}/assignees`, { opId: op(), add: [ben.id, cara.id], remove: [] });
    expect((await as(ana).post(`/api/projects/${pid}/approvals`, { opId: op(), id: randomUUID(), kind: 'task', targetId: t1.id, approverId: ben.id })).status).toBe(201);
    await as(ben).post(`/api/tasks/${t2.id}/comments`, { opId: op(), body: 'Raum 3 ist frei.' });
    const pv = (await as(ana).get(`/api/projects/${pid}/members/${ben.id}/removal`)).data;
    expect(pv).toEqual({ openTasks: 2, soleAssignee: 1, pendingApprovals: 1, upcomingShifts: 0, comments: 1, timeEntries: 0, viaTeams: ['Bildung'] });
    // die Person selbst sieht ihre Vorschau ohne Teamnamen, andere Mitglieder gar nicht
    expect((await as(ben).get(`/api/projects/${pid}/members/${ben.id}/removal`)).data.viaTeams).toEqual([]);
    expect((await as(cara).get(`/api/projects/${pid}/members/${ben.id}/removal`)).status).toBe(404);
    // Vorschau ändert nichts
    expect(await members()).toContain(ben.id);
    // ausdrücklicher Entzug wirkt; Beitrag bleibt
    expect((await as(ana).del(`/api/projects/${pid}/members/${ben.id}`, { opId: op() })).status).toBe(200);
    expect((await as(ben).get(`/api/projects/${pid}`)).status).toBe(404);
    const comments = (await as(ana).get(`/api/tasks/${t2.id}/comments`)).data.items as { body: string }[];
    expect(comments.map((c) => c.body)).toContain('Raum 3 ist frei.');
    // Team bleibt unverändert, Teamstatus zeigt die Person nicht mehr als „nicht mehr im Team“
    expect(await status(teamB)).toEqual({ ben: 'new' });
    expect(await status(teamA)).toEqual({ cara: 'member' });
  });
});
