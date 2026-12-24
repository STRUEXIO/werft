import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Why = { summary: string; reasons: { kind: string; text: string }[] };

/**
 * ADR 0103: „Warum hat diese Person Zugriff?“ (Leitung für alle, sonst nur für sich), „Bereich koordinieren“ als
 * Bereichsleitung, Fachrolle → Team (Teammitglieder werden zuständig, nicht berechtigt).
 */
dbDescribe('Rechte: Erklärung, Koordination, Rolle → Team', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let admin: string;
  let ana: User; // Leitung
  let ben: User; // Mitglied, koordiniert „Technik“
  let cem: User; // Mitglied, nicht im Team
  let dora: User; // Arbeitsgruppe, nicht im Projekt
  let gina: User; // Gast
  let pid: string;
  let teamId: string;
  const as = (u: User | string) => client(app, typeof u === 'string' ? u : u.cookie);
  const why = async (u: User, of: string) => (await as(u).get(`/api/projects/${pid}/members/${of}/access`)) as { status: number; data: Why };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    cem = await inviteNewUser(app, admin, ws, 'cem@werft.test');
    dora = await inviteNewUser(app, admin, ws, 'dora@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Messe' })).data.id;
    for (const u of [ben, cem]) await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: u.id });
    const g = (await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'gina@kunde.test', access: 'comment', wholeProject: true, areaIds: [], until: '2099-12-31' })).data;
    const acc = await client(app).post(`/api/invitations/${g.acceptUrl.split('/').pop()}/accept`, { name: 'Gina', password: 'geheim-1234' });
    gina = { cookie: cookieFrom(acc.res), id: '' };
    gina.id = (await as(gina).get('/api/me')).data.user.id;
    teamId = randomUUID();
    expect((await as(admin).put(`/api/workspaces/${ws}/teams`, { opId: op(), expectedVersion: 0, id: teamId, name: 'Technik-Team', memberIds: [ben.id, cem.id, dora.id], projectIds: [] })).status).toBeLessThan(300);
  });

  it('Bereich koordinieren und „Warum Zugriff?“: Leitung, Koordination, verborgene Teambereiche, Gast mit Befristung', async () => {
    const technik = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Technik' })).data;
    const personal = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Personal' })).data;
    await as(ana).patch(`/api/areas/${personal.id}`, { opId: op(), expectedVersion: personal.version, patch: { visibility: 'team' } });
    expect((await as(ana).put(`/api/areas/${technik.id}/members/${ben.id}`, { opId: op(), role: 'lead' })).status).toBe(200);
    // Koordination: Ben verwaltet „Technik“ (Unterbereich anlegen), nicht „Personal“
    expect((await as(ben).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Licht', parentId: technik.id })).status).toBe(201);
    expect((await as(ben).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Gehälter', parentId: personal.id })).status).toBeGreaterThanOrEqual(400);

    const lead = await why(ana, ana.id);
    expect(lead.data.reasons.map((r) => r.kind)).toContain('project');
    expect(lead.data.summary).toMatch(/ganze Projekt/);
    const b = await why(ana, ben.id);
    expect(b.data.reasons.find((r) => r.kind === 'coordinate')!.text).toContain('„Technik“');
    expect(b.data.reasons.find((r) => r.kind === 'hidden')!.text).toContain('„Personal“');
    // nur für sich selbst
    expect((await why(ben, ben.id)).status).toBe(200);
    expect((await why(ben, cem.id)).status).toBe(404);
    const g = await why(gina, gina.id);
    expect(g.status).toBe(200);
    expect(g.data.reasons.map((r) => r.kind)).toEqual(expect.arrayContaining(['grant', 'until', 'profile', 'hidden']));
    expect(g.data.reasons.find((r) => r.kind === 'until')!.text).toContain('31.12.2099');
    expect(JSON.stringify(g.data)).not.toContain('Personal'); // wer einen Teambereich nicht sieht, erfährt seinen Namen auch hier nicht
  });

  it('Fachrolle → Team (Vorlage): Teammitglieder werden Mitglied und zuständig; Rolle später im Projekt auf das Team setzen', async () => {
    const plan = (await as(ana).post(`/api/workspaces/${ws}/blueprints/T05/plan`, { roleTeams: { moderation: teamId } })).data;
    expect(plan.openRoles).toEqual([]);
    expect(plan.members.map((m: { userId: string }) => m.userId).sort()).toEqual([ben.id, cem.id, dora.id].sort());
    expect(plan.members.every((m: { roles: string[] }) => m.roles[0]!.includes('Team „Technik-Team“'))).toBe(true);
    const r = await as(ana).post(`/api/workspaces/${ws}/blueprints/T05/install`, { opId: op(), name: 'Jour fixe', anchors: {}, roles: {}, roleTeams: { moderation: teamId }, modules: [] });
    expect(r.status).toBe(201);
    const p2 = r.data.id;
    const tasks = (await as(ana).get(`/api/projects/${p2}/tasks?state=open`)).data.items as { title: string; assigneeIds: string[] }[];
    expect(tasks.find((t) => t.title.startsWith('Agenda'))!.assigneeIds.sort()).toEqual([ben.id, cem.id, dora.id].sort());
    const members = (await as(ana).get(`/api/projects/${p2}/snapshot`)).data.members as { userId: string; role: string }[];
    expect(members.filter((m) => [ben.id, cem.id, dora.id].includes(m.userId)).every((m) => m.role === 'member')).toBe(true);
    const planDto = (await as(ana).get(`/api/projects/${p2}/plan`)).data;
    expect(planDto.roles[0]).toMatchObject({ key: 'moderation', userId: null, teamId });
    // Erklärung nennt die Fachrolle über das Team – ohne Rechtewirkung
    expect((await as(ana).get(`/api/projects/${p2}/members/${dora.id}/access`)).data.reasons.find((x: { kind: string }) => x.kind === 'role').text).toMatch(/Team „Technik-Team“.*ändert keine Rechte/);

    // im bestehenden Projekt: Rolle auf das Team – nur Teammitglieder im Projekt werden zuständig; Rest gezählt
    const plan1 = (await as(ana).get(`/api/projects/${pid}/plan`)).data;
    expect(plan1.roles).toEqual([]); // kein Vorlagenprojekt → keine Rollen
    const p3 = (await as(ana).post(`/api/workspaces/${ws}/blueprints/T05/install`, { opId: op(), name: 'Runde 2', anchors: {}, roles: {}, modules: [] })).data.id;
    await as(ana).post(`/api/projects/${p3}/members`, { opId: op(), userId: ben.id });
    const v = (await as(ana).get(`/api/projects/${p3}/plan`)).data.version;
    const set = await as(ana).put(`/api/projects/${p3}/roles/moderation`, { opId: op(), expectedVersion: v, userId: null, teamId });
    expect(set.status).toBe(200);
    expect(set.data).toMatchObject({ assigned: 2, outside: 2 });
    const t3 = (await as(ana).get(`/api/projects/${p3}/tasks?state=open`)).data.items as { assigneeIds: string[] }[];
    expect(t3.every((t) => t.assigneeIds.length === 0 || t.assigneeIds.join() === ben.id)).toBe(true);
    // Person und Team zugleich: abgelehnt
    expect((await as(ana).put(`/api/projects/${p3}/roles/moderation`, { opId: op(), expectedVersion: set.data.plan.version, userId: ben.id, teamId })).status).toBe(400);
  });
});
