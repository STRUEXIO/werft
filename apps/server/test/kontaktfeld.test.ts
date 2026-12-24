import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * ADR 0238: Person field with source "Persons" or "both".A contact (person without account) in the field is
 * also a role of the task involved. Names see everyone who sees the task; contact data only with personal data
 * right.
 */
dbDescribe('Persons with no account (ADR 0238)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: User; // Manager
  let ben: User; // Member without personal data right
  let gina: User; // Guest
  let pid: string;
  let taskId: string;
  let host: { id: string; version: number; source?: string };
  let lena: string;
  const as = (u: User) => client(app, u.cookie);
  const task = async (u: User = ana) => (await as(u).get(`/api/tasks/${taskId}`)).data;
  const setHost = async (u: User, value: string | null) => {
    const t = await task(u);
    return as(u).patch(`/api/tasks/${taskId}/fields`, { opId: op(), set: { [host.id]: value } }).then((r) => (void t, r));
  };
  const hostRoles = async () => ((await as(ana).get(`/api/projects/${pid}/task-contacts`)).data.items as { taskId: string; contactId: string; roles: string[] }[]).filter((x) => x.taskId === taskId);

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const { cookie: admin, workspaceId: ws } = await setupInstance(app);
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    const p = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Kommunikation' })).data;
    pid = p.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const list = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists[0].id;
    taskId = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Digilog Dezember', listId: list })).data.id;
    // without tools Persons no contact field
    const no = await as(ana).post(`/api/projects/${pid}/fields`, { opId: op(), name: 'Host', kind: 'person', source: 'contacts' });
    expect(no.status).toBe(422);
    const p2 = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.project;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p2.version, patch: { tools: ['people'] } });
    const f = await as(ana).post(`/api/projects/${pid}/fields`, { opId: op(), name: 'Host', kind: 'person', source: 'contacts' });
    expect(f.status).toBe(201);
    expect(f.data.source).toBe('contacts');
    expect((await as(ana).post(`/api/projects/${pid}/fields`, { opId: op(), name: 'X', kind: 'text', source: 'contacts' })).status).toBe(422);
    host = f.data;
    lena = randomUUID();
    expect((await as(ana).post(`/api/projects/${pid}/people`, { opId: op(), id: lena, name: 'Dr. Lena Brandt', email: 'lena@uni.test' })).status).toBe(201);
    const g = (await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'gina@extern.test', access: 'edit', wholeProject: true })).data;
    const acc = await client(app).post(`/api/invitations/${g.acceptUrl.split('/').pop()}/accept`, { name: 'Gina', password: 'geheim-1234' });
    gina = { cookie: cookieFrom(acc.res), id: '' };
  });

  it('Member without personal data right: sees name, selects, creates a person only with name – no contact details', async () => {
    const names = (await as(ben).get(`/api/projects/${pid}/contact-names`)).data.items;
    expect(names).toEqual([{ id: lena, name: 'Dr. Lena Brandt' }]);
    expect(JSON.stringify(names)).not.toContain('lena@uni.test');
    expect((await as(ben).get(`/api/projects/${pid}/people`)).status).toBe(403);
    const r = await setHost(ben, lena);
    expect(r.status).toBe(200);
    expect(r.data.fields[host.id]).toBe(lena);
    // Participants with the role of “host”
    expect(await hostRoles()).toEqual([expect.objectContaining({ contactId: lena, roles: ['Host'] })]);
    // New person only with name
    const max = randomUUID();
    const c = await as(ben).post(`/api/projects/${pid}/contact-names`, { opId: op(), id: max, name: 'Max Muster', areaId: null });
    expect(c.status).toBe(201);
    expect((await setHost(ben, max)).data.fields[host.id]).toBe(max);
    const roles = await hostRoles();
    expect(roles.map((x) => x.contactId)).toEqual([max]);
    // Unknown person is rejected
    expect((await setHost(ben, randomUUID())).status).toBe(422);
  });

  it('Rename field names the role; rename role under “Involved” does not', async () => {
    const f = (await as(ana).patch(`/api/fields/${host.id}`, { opId: op(), expectedVersion: host.version, patch: { name: 'Moderation' } })).data;
    host = f;
    const role = (await hostRoles())[0]!;
    expect(role.roles).toEqual(['Moderation']);
  });

  it('Remove the participant or delete the person emptying the field', async () => {
    await setHost(ana, lena);
    expect((await task()).fields[host.id]).toBe(lena);
    // Delete the role of stakeholders
    const links = (await as(ana).get(`/api/projects/${pid}/links?kind=task&id=${taskId}`)).data;
    const roleId = JSON.stringify(links).match(/"id":"([0-9a-f-]{36})","contactId":"[0-9a-f-]{36}","target":\{"kind":"task"/)?.[1];
    expect(roleId).toBeTruthy();
    expect((await as(ana).del(`/api/projects/${pid}/link-roles/${roleId}`, { opId: op() })).status).toBe(200);
    expect((await task()).fields[host.id]).toBeUndefined();
    // Delete person
    await setHost(ana, lena);
    expect((await as(ana).del(`/api/projects/${pid}/people/${lena}`, { opId: op() })).status).toBe(200);
    expect((await task()).fields[host.id]).toBeUndefined();
    expect(await hostRoles()).toEqual([]);
  });

  it('Source “both”: member and person without account; source back to members emptys contacts', async () => {
    const names = (await as(ana).get(`/api/projects/${pid}/contact-names`)).data.items as { id: string }[];
    host = (await as(ana).patch(`/api/fields/${host.id}`, { opId: op(), expectedVersion: host.version, patch: { source: 'both' } })).data;
    expect(host.source).toBe('both');
    expect((await setHost(ana, ben.id)).data.fields[host.id]).toBe(ben.id);
    expect(await hostRoles()).toEqual([]);
    expect((await setHost(ana, names[0]!.id)).data.fields[host.id]).toBe(names[0]!.id);
    expect((await hostRoles()).length).toBe(1);
    host = (await as(ana).patch(`/api/fields/${host.id}`, { opId: op(), expectedVersion: host.version, patch: { source: 'members' } })).data;
    expect(host.source).toBeUndefined();
    expect((await task()).fields[host.id]).toBeUndefined();
    expect(await hostRoles()).toEqual([]);
    expect((await setHost(ana, names[0]!.id)).status).toBe(422);
    host = (await as(ana).patch(`/api/fields/${host.id}`, { opId: op(), expectedVersion: host.version, patch: { source: 'contacts' } })).data;
  });

  it('Guests: without “persons” no names; they must never put', async () => {
    expect((await as(gina).get(`/api/projects/${pid}/contact-names`)).data.items).toEqual([]);
    const names = (await as(ana).get(`/api/projects/${pid}/contact-names`)).data.items;
    expect(names.length).toBeGreaterThan(0);
    expect((await as(gina).patch(`/api/tasks/${taskId}/fields`, { opId: op(), set: { [host.id]: names[0].id } })).status).toBe(403);
  });

  it('Field Delete removes the field roles that remain people', async () => {
    const names = (await as(ana).get(`/api/projects/${pid}/contact-names`)).data.items;
    await setHost(ana, names[0].id);
    expect((await hostRoles()).length).toBe(1);
    expect((await as(ana).del(`/api/fields/${host.id}`, { opId: op() })).status).toBe(200);
    expect(await hostRoles()).toEqual([]);
    expect((await as(ana).get(`/api/projects/${pid}/contact-names`)).data.items.length).toBe(names.length);
  });
});
