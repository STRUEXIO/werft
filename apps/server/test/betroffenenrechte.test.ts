import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * F14 (ADR 0287): Data subject rights – exporting all data of a person (self and through user management) and
 * deleting an account. What others need remains (content in joint projects, as a “former member”); private
 * disappears completely, including from private areas, audit log and event history.
 */
dbDescribe('Rights of the persons concerned (F14)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: User;
  let ws: string;
  let ana: User; // Project management
  let ben: User; // Member, will be deleted
  let cleo: User;
  let pid: string;
  let other: string; // Project from which Ben is removed
  let task: string;
  let privTask: string;
  let privPage: string;
  let privArea: string;
  let privFolder: string;
  const as = (u: User) => client(app, u.cookie);

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app);
    ws = s.workspaceId;
    admin = { cookie: s.cookie, id: (await client(app, s.cookie).get('/api/me')).data.user.id };
    ana = await inviteNewUser(app, s.cookie, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, s.cookie, ws, 'ben@werft.test');
    cleo = await inviteNewUser(app, s.cookie, ws, 'cleo@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommercamp' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['overview', 'docs', 'talk', 'files'] } });
    const list = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists[0].id;
    task = (await as(ben).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Zelte zählen', listId: list })).data.id;
    await as(ben).post(`/api/tasks/${task}/comments`, { opId: op(), body: 'Sind 12 Stück' });
    privArea = (await as(ben).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Für mich', private: true })).data.id;
    const privList = (await as(ben).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Merken', areaId: privArea })).data.id;
    privTask = (await as(ben).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Arzttermin verschieben', listId: privList })).data.id;
    privPage = (await as(ben).post(`/api/projects/${pid}/pages`, { opId: op(), id: randomUUID(), title: 'Private Notiz', areaId: privArea })).data.id;
    privFolder = (await as(ben).post(`/api/projects/${pid}/folders`, { opId: op(), name: 'Belege', areaId: privArea })).data.id;
    const up = await app.request(`/api/projects/${pid}/files?folder=${privFolder}&opId=${op()}`, { method: 'POST', headers: { cookie: ben.cookie, origin: 'http://localhost:3999', 'content-type': 'text/plain', 'x-file-name': 'Attest.txt', 'x-werft-upload': '1' }, body: 'vertraulich' });
    if (up.status !== 201) throw new Error(`Upload ${up.status} ${await up.text()}`);
    other = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Altprojekt' })).data.id;
    await as(ana).post(`/api/projects/${other}/members`, { opId: op(), userId: ben.id });
    const ol = (await as(ana).get(`/api/projects/${other}/snapshot`)).data.lists[0].id;
    await as(ben).post(`/api/projects/${other}/tasks`, { opId: op(), title: 'Altlast', listId: ol });
    expect((await as(ana).del(`/api/projects/${other}/members/${ben.id}`, { opId: op() })).status).toBeLessThan(300);
  });

  it('Own export: account, memberships, own content – without secrets, without projects without access', async () => {
    const r = await app.request('/api/me/data-export', { headers: { cookie: ben.cookie } });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-disposition')).toContain('attachment');
    const text = await r.text();
    const d = JSON.parse(text);
    expect(d).toMatchObject({ format: 'werft-personal-data', scope: 'self', account: { id: ben.id, email: 'ben@werft.test' } });
    expect(d.tables['workspace_member.user_id']).toHaveLength(1);
    expect(d.tables['task.created_by'].map((t: { title: string }) => t.title)).toEqual(expect.arrayContaining(['Zelte zählen', 'Arzttermin verschieben']));
    expect(text).toContain('Sind 12 Stück');
    expect(text).not.toContain('Altlast');
    for (const secret of ['"password"', '"token"', '"access_token"', 'scrypt']) expect(text).not.toContain(secret);
    expect(d.tables['account.user_id'][0]).not.toHaveProperty('password');
  });

  it('Export through user management also includes projects without today\'s access; others may not', async () => {
    const r = await app.request(`/api/admin/users/${ben.id}/data-export`, { headers: { cookie: admin.cookie } });
    expect(r.status).toBe(200);
    const d = await r.json();
    expect(d.scope).toBe('administration');
    expect(JSON.stringify(d)).toContain('Altlast');
    expect((await app.request(`/api/admin/users/${ben.id}/data-export`, { headers: { cookie: ana.cookie } })).status).toBe(403);
    const { sql } = await import('../src/platform/db/index.js');
    expect((await sql`select count(*)::int as n from audit_log where action = 'user.export'`)[0]!.n).toBe(2);
  });

  it('Not with API access', async () => {
    const t = await as(ben).post('/api/me/tokens', { opId: op(), id: randomUUID(), name: 'Skript', scope: 'read', expiresInDays: 30 });
    const r = await app.request('/api/me/data-export', { headers: { authorization: `Bearer ${t.data.secret}` } });
    expect(r.status).toBe(403);
  });

  it('Preview describes what is holding up the deletion: single project management, single administration', async () => {
    const pr = await as(ana).get('/api/me/deletion');
    expect(pr.data.blockers).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'last_project_lead', names: ['Sommercamp'] })]));
    expect((await as(ana).post('/api/me/deletion', { opId: op(), confirmEmail: 'ana@werft.test' })).status).toBe(422);
    const own = await as(admin).get('/api/me/deletion');
    expect(own.data.blockers.map((b: { kind: string }) => b.kind)).toEqual(expect.arrayContaining(['last_instance_admin', 'last_workspace_admin']));
    const b = await as(ben).get('/api/me/deletion');
    expect(b.data).toMatchObject({ blockers: [], counts: { projects: 1, privateAreas: 1, comments: 1 } });
  });

  it('Delete yourself: confirm email; then go – common remains without name, private disappears', async () => {
    expect((await as(ben).post('/api/me/deletion', { opId: op(), confirmEmail: 'falsch@werft.test' })).status).toBe(400);
    const r = await as(ben).post('/api/me/deletion', { opId: op(), confirmEmail: 'BEN@werft.test' });
    expect(r.status).toBe(200);
    expect((await as(ben).get('/api/me')).status).toBe(401);
    const { sql } = await import('../src/platform/db/index.js');
    expect((await sql`select count(*)::int as n from "user" where id = ${ben.id}`)[0]!.n).toBe(0);
    expect((await sql`select count(*)::int as n from session where user_id = ${ben.id}`)[0]!.n).toBe(0);
    // remain joint task and commentary, without person
    const t = (await as(ana).get(`/api/tasks/${task}`)).data;
    expect(t.title).toBe('Zelte zählen');
    expect((await sql`select author_id from comment where task_id = ${task}`)[0]!.author_id).toBeNull();
    // The private area and content has gone (and not become visible to everyone)
    expect((await sql`select count(*)::int as n from area where id = ${privArea}`)[0]!.n).toBe(0);
    expect((await sql`select count(*)::int as n from task where id = ${privTask}`)[0]!.n).toBe(0);
    expect((await sql`select count(*)::int as n from doc_page where id = ${privPage}`)[0]!.n).toBe(0);
    expect((await sql`select count(*)::int as n from folder where id = ${privFolder}`)[0]!.n).toBe(0);
    expect((await sql`select count(*)::int as n from file where name = 'Attest.txt'`)[0]!.n).toBe(0);
    expect((await sql`select count(*)::int as n from event where payload::text like '%Arzttermin%'`)[0]!.n).toBe(0);
    // no more address in the audit log, invitations or event history
    expect((await sql`select count(*)::int as n from audit_log where actor_email = 'ben@werft.test' or detail::text like '%ben@werft.test%' or target = 'ben@werft.test'`)[0]!.n).toBe(0);
    expect((await sql`select count(*)::int as n from invitation where email = 'ben@werft.test'`)[0]!.n).toBe(0);
    expect((await sql`select count(*)::int as n from event where payload::text like '%ben@werft.test%'`)[0]!.n).toBe(0);
    // the deletion itself is recorded – without address
    expect((await sql`select count(*)::int as n from audit_log where action = 'user.delete' and target = ${ben.id}`)[0]!.n).toBe(1);
    const members = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.members as { userId: string }[];
    expect(members.map((m) => m.userId)).not.toContain(ben.id);
  });

  it('User management deletes an account; your own only in profile', async () => {
    expect((await as(admin).get(`/api/admin/users/${admin.id}/deletion`)).status).toBe(400);
    expect((await as(ana).post(`/api/admin/users/${cleo.id}/deletion`, { opId: op(), confirmEmail: 'cleo@werft.test' })).status).toBe(403);
    expect((await as(admin).post(`/api/admin/users/${cleo.id}/deletion`, { opId: op(), confirmEmail: 'ana@werft.test' })).status).toBe(400);
    const r = await as(admin).post(`/api/admin/users/${cleo.id}/deletion`, { opId: op(), confirmEmail: 'cleo@werft.test' });
    expect(r.status).toBe(200);
    expect((await as(cleo).get('/api/me')).status).toBe(401);
    // The same address can be re-invited later
    expect((await as(admin).post(`/api/workspaces/${ws}/invitations`, { opId: op(), email: 'cleo@werft.test', role: 'member' })).status).toBe(201);
  });
});
