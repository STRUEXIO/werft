import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Role = { id: string; contactId: string | null; role: string; contribution: string | null; version: number };
type Item = { kind: string; id: string; title: string; relation?: string | null; roles?: Role[] };

/**
 * ADR 0135 (briefing package D): role and contribution of a person on the occasion. saved to the relationship,
 * multiple roles per couple, free designation; rights unchanged (only with personal data right, guests never);
 * referral, search, export, CSV and duplication (open roles) read the same meaning.
 */
dbDescribe('Contextual roles', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let gast: User;
  let pid: string;
  let alex: string;
  let mira: string;
  let task: string;
  const as = (u: User) => client(app, u.cookie);
  const links = async (u: User, kind: string, id: string, p = pid) => (await as(u).get(`/api/projects/${p}/links?kind=${kind}&id=${id}`)).data as { items: Item[]; openRoles: Role[] };
  const role = (u: User, body: Record<string, unknown>, opId = op(), p = pid, id = randomUUID()) => as(u).post(`/api/projects/${p}/link-roles`, { opId, id, ...body });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Workshop' })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['events', 'people'] } });
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'helfer@extern.test', access: 'edit', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Hugo Helfer', password: 'geheim-1234' });
    gast = { cookie: cookieFrom(acc.res), id: '' };
    alex = (await as(ana).post(`/api/projects/${pid}/people`, { opId: op(), id: randomUUID(), name: 'Alex Extern' })).data.contact.id;
    mira = (await as(ana).post(`/api/projects/${pid}/people`, { opId: op(), id: randomUUID(), name: 'Mira Beispiel' })).data.contact.id;
    task = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Technik aufbauen' })).data.id;
  });

  it('Role and contribution to the pair, several roles, freely recognisable; double designation rejected; repetition equal', async () => {
    const target = { kind: 'task', id: task };
    const opId = op();
    const rid = randomUUID();
    const r1 = await role(ana, { contactId: alex, target, role: 'liefert', contribution: 'Stellt Beamer und Mikrofone bis Donnerstag bereit.' }, opId, pid, rid);
    expect(r1.status).toBe(201);
    const again = await role(ana, { contactId: alex, target, role: 'liefert', contribution: 'Stellt Beamer und Mikrofone bis Donnerstag bereit.' }, opId, pid, rid);
    expect(again.data.id).toBe(r1.data.id);
    expect((await role(ana, { contactId: alex, target, role: 'prüft' })).status).toBe(201);
    expect((await role(ana, { contactId: alex, target, role: 'Liefert' })).status).toBe(422);
    expect((await role(ana, { contactId: mira, target, role: 'Technik-Patin' })).status).toBe(201);
    // Reason: people with their roles (the relationship arose with)
    const t = await links(ana, 'task', task);
    const a = t.items.find((x) => x.id === alex)!;
    expect(a.relation).toBe('contact');
    expect(a.roles!.map((x) => x.role)).toEqual(['liefert', 'prüft']);
    expect(a.roles![0]!.contribution).toContain('Beamer');
    expect(t.items.find((x) => x.id === mira)!.roles!.map((x) => x.role)).toEqual(['Technik-Patin']);
    // Person: same information on the occasion
    const c = await links(ana, 'contact', alex);
    expect(c.items.find((x) => x.id === task)!.roles!.map((x) => x.role)).toEqual(['liefert', 'prüft']);
  });

  it('keeps task matches unique across titles and roles and applies both access scopes', async () => {
    const ids = async (viewer: User, q: string, project = pid) => {
      const result = await as(viewer).get('/api/search?q=' + encodeURIComponent(q) + '&project=' + project);
      expect(result.status).toBe(200);
      return result.data.tasks.map((t: { id: string }) => t.id);
    };
    expect(await ids(ana, 'Technik')).toEqual([task]);
    expect(await ids(ana, 'Patin')).toEqual([task]);
    expect(await ids(ben, 'Technik')).toEqual([task]);
    expect(await ids(ben, 'Patin')).toEqual([]);
    expect(await ids(gast, 'Beamer')).toEqual([]);
    expect(await ids(ana, 'Technik', randomUUID())).toEqual([]);
    expect(await ids(ana, 'Te%nik')).toEqual([]);
    expect(await ids(ana, 'Te_hnik')).toEqual([]);
  });

  it('Rights unchanged: without personal data right nothing (even not about search), guests never; activation shows', async () => {
    const t = await links(ben, 'task', task);
    expect(JSON.stringify(t)).not.toContain('Alex');
    expect(JSON.stringify(t)).not.toContain('Beamer');
    expect((await role(ben, { contactId: alex, target: { kind: 'task', id: task }, role: 'koordiniert' })).status).toBe(404);
    expect((await role(gast, { contactId: alex, target: { kind: 'task', id: task }, role: 'koordiniert' })).status).toBe(403);
    expect(JSON.stringify((await as(ben).get('/api/search?q=Beamer')).data)).not.toContain('Technik aufbauen');
    expect(JSON.stringify((await as(ana).get('/api/search?q=Beamer')).data)).toContain('Technik aufbauen');
    await as(ana).put(`/api/projects/${pid}/people/access`, { opId: op(), userIds: [ben.id] });
    expect(JSON.stringify(await links(ben, 'task', task))).toContain('Beamer');
    await as(ana).put(`/api/projects/${pid}/people/access`, { opId: op(), userIds: [] });
  });

  it('Edit with version, conflict delivers the stand; delete; relationship resolve takes the roles with', async () => {
    const r = (await links(ana, 'task', task)).items.find((x) => x.id === mira)!.roles![0]!;
    const ok = await as(ana).patch(`/api/projects/${pid}/link-roles/${r.id}`, { opId: op(), expectedVersion: r.version, patch: { role: 'koordiniert', contribution: 'Stimmt Zugang und Aufbau ab.' } });
    expect(ok.status).toBe(200);
    expect(ok.data).toMatchObject({ role: 'koordiniert', version: 2 });
    const stale = await as(ana).patch(`/api/projects/${pid}/link-roles/${r.id}`, { opId: op(), expectedVersion: 1, patch: { role: 'prüft' } });
    expect(stale.status).toBe(409);
    expect(stale.data.current.role).toBe('koordiniert');
    const extra = (await role(ana, { contactId: mira, target: { kind: 'task', id: task }, role: 'führt aus' })).data;
    expect((await as(ana).del(`/api/projects/${pid}/link-roles/${extra.id}`, { opId: op() })).status).toBe(200);
    expect((await links(ana, 'task', task)).items.find((x) => x.id === mira)!.roles!.map((x) => x.role)).toEqual(['koordiniert']);
  });

  it('Export without name, CSV with participation; duplication takes on open roles assigned to a person', async () => {
    const exp = (await as(ana).get(`/api/projects/${pid}/export.json`)).data;
    expect(exp.participation.map((x: { role: string }) => x.role).sort()).toEqual(['koordiniert', 'liefert', 'prüft']);
    expect(JSON.stringify(exp)).not.toContain('Alex Extern');
    const csv = String((await as(ana).get(`/api/projects/${pid}/people/export.csv`)).data);
    expect(csv).toContain('liefert: Technik aufbauen (Stellt Beamer');

    const copy = (await as(ana).post(`/api/projects/${pid}/duplicate`, { opId: op(), name: 'Workshop 2027', include: {} })).data.id as string;
    const newTask = ((await as(ana).get(`/api/projects/${copy}/tasks?state=open`)).data.items as { id: string; title: string }[]).find((x) => x.title === 'Technik aufbauen')!.id;
    const open = (await links(ana, 'task', newTask, copy)).openRoles;
    expect(open.map((x) => x.role).sort()).toEqual(['koordiniert', 'liefert', 'prüft']);
    expect(open.every((x) => x.contactId === null)).toBe(true);
    // Assign an open role to a new person → real involvement (no invitation, no account)
    const sam = (await as(ana).post(`/api/projects/${copy}/people`, { opId: op(), id: randomUUID(), name: 'Sam Beispiel' })).data.contact.id;
    const liefert = open.find((x) => x.role === 'liefert')!;
    const assigned = await as(ana).patch(`/api/projects/${copy}/link-roles/${liefert.id}`, { opId: op(), expectedVersion: liefert.version, patch: { contactId: sam } });
    expect(assigned.status).toBe(200);
    const after = await links(ana, 'task', newTask, copy);
    expect(after.items.find((x) => x.id === sam)!.roles!.map((x) => x.role)).toEqual(['liefert']);
    expect(after.openRoles.map((x) => x.role).sort()).toEqual(['koordiniert', 'prüft']);
  });

  it('Resolving a relationship takes their roles with', async () => {
    await as(ana).put(`/api/projects/${pid}/links`, { opId: op(), from: { kind: 'contact', id: alex }, to: { kind: 'task', id: task }, on: false });
    const t = await links(ana, 'task', task);
    expect(t.items.find((x) => x.id === alex)).toBeUndefined();
    expect(JSON.stringify((await as(ana).get(`/api/projects/${pid}/export.json`)).data.participation)).not.toContain('liefert');
  });
});
