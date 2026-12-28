import { beforeAll, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

dbDescribe('Project access before acceptance of the invitation', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, admin: ReturnType<typeof client>, ws: string, pid: string;
  let outsider: { cookie: string; id: string }, modules: typeof import('../src/platform/db/index.js');
  const invite = async (email: string) => {
    const r = await admin.post(`/api/workspaces/${ws}/invitations`, { opId: op(), email });
    expect(r.status).toBe(201);
    return { id: r.data.invitation.id as string, token: r.data.acceptUrl.split('/').pop() as string };
  };
  const join = (token: string) => client(app).post(`/api/invitations/${token}/accept`, { name: 'Neue Person', password: 'geheim-1234' });
  const url = (id: string) => `/api/projects/${pid}/pending-members/${id}`;
  beforeAll(async () => {
    await resetDatabase(); app = await makeApp(); modules = await import('../src/platform/db/index.js');
    const setup = await setupInstance(app); ws = setup.workspaceId; admin = client(app, setup.cookie);
    outsider = await inviteNewUser(app, setup.cookie, ws, 'member@werft.test');
    pid = (await admin.post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Vorbereiteter Zugang' })).data.id;
  });
  it('requires workspace administration and grants project membership on acceptance', async () => {
    const path = `/api/workspaces/${ws}/invitations`;
    const body = { projectId: pid, email: 'participant@werft.test', sendEmail: false };
    expect((await client(app, outsider.cookie).post(path, { ...body, opId: op() })).status).toBe(403);
    expect((await admin.post(path, { ...body, opId: op(), role: 'admin' })).status).toBe(403);
    expect((await admin.get(`/api/projects/${pid}/pending-members`)).data.items).toEqual([]);
    const r = await admin.post(path, { ...body, opId: op() });
    expect(r.status).toBe(201);
    const accepted = await join(r.data.acceptUrl.split('/').pop());
    const snapshot = await client(app, cookieFrom(accepted.res)).get(`/api/projects/${pid}/snapshot`);
    expect(snapshot.data.project.role).toBe('member');
  });
  it('assigns in advance, takes over only upon acceptance and confirms exactly once to the administration', async () => {
    const i = await invite('new@werft.test');
    const body = { opId: op() };
    expect((await admin.put(url(i.id), body)).status).toBe(200);
    expect((await admin.put(url(i.id), body)).status).toBe(200);
    expect((await admin.get(`/api/projects/${pid}/pending-members`)).data.items).toEqual([expect.objectContaining({ id: i.id, assigned: true })]);
    const { db, schema } = modules;
    expect(await db.select().from(schema.user).where(eq(schema.user.email, 'new@werft.test'))).toHaveLength(0);
    const result = await join(i.token); expect(result.status).toBe(201);
    const newcomer = client(app, cookieFrom(result.res));
    expect((await newcomer.get(`/api/projects/${pid}`)).status).toBe(200);
    expect((await admin.get(`/api/projects/${pid}/pending-members`)).data.items).toHaveLength(0);
    const { runOneJob } = await import('../src/platform/jobs.js');
    while (await runOneJob()) {}
    const mails = (await import('../src/platform/mail.js')).sentMails;
    const notices = mails.filter(m => m.notificationId && m.lines.some(l => l.includes('new@werft.test')));
    expect(notices.map(m => m.to)).toEqual(['admin@werft.test']);
    const inbox = (await admin.get('/api/notifications')).data.items;
    expect(inbox).toContainEqual(expect.objectContaining({ kind: 'member_joined', targetPath: `/w/${ws}/einstellungen`, title: 'Neue Person (new@werft.test)' }));
    expect((await join(i.token)).status).toBe(404);
  });
  it('Removed and revoked prior notices do not grant rights; foreign workspaces and non-directions remain excluded', async () => {
    const i = await invite('removed@werft.test');
    expect((await client(app, outsider.cookie).put(url(i.id), { opId: op() })).status).toBe(404);
    await admin.put(url(i.id), { opId: op() });
    await admin.del(url(i.id), { opId: op() });
    const result = await join(i.token);
    expect((await client(app, cookieFrom(result.res)).get(`/api/projects/${pid}`)).status).toBe(404);
    const revoked = await invite('revoked@werft.test');
    await admin.put(url(revoked.id), { opId: op() });
    await admin.del(`/api/workspaces/${ws}/invitations/${revoked.id}`, { opId: op() });
    expect((await join(revoked.token)).status).toBe(404);
    const otherWs = (await admin.post('/api/workspaces', { opId: op(), name: 'Fremd' })).data.workspace.id;
    const foreign = await admin.post(`/api/workspaces/${otherWs}/invitations`, { opId: op(), email: 'foreign@werft.test' });
    expect((await admin.put(url(foreign.data.invitation.id), { opId: op() })).status).toBe(404);
  });
  it('Re-invitation retains pre-notations; expired links do not grant rights', async () => {
    const old = await invite('renewed@werft.test');
    await admin.put(url(old.id), { opId: op() });
    const renewed = await invite('renewed@werft.test');
    expect((await admin.get(`/api/projects/${pid}/pending-members`)).data.items).toContainEqual(expect.objectContaining({ id: renewed.id, assigned: true }));
    expect((await join(old.token)).status).toBe(404);
    const accepted = await join(renewed.token);
    expect((await client(app, cookieFrom(accepted.res)).get(`/api/projects/${pid}`)).status).toBe(200);
    const expired = await invite('expired@werft.test');
    await admin.put(url(expired.id), { opId: op() });
    const { db, schema } = modules;
    await db.update(schema.invitation).set({ expiresAt: new Date(0) }).where(eq(schema.invitation.id, expired.id));
    expect((await join(expired.token)).status).toBe(404);
    expect((await admin.get(`/api/projects/${pid}/pending-members`)).data.items.some((i: {id:string})=>i.id===expired.id)).toBe(false);
  });
  it('a now withdrawn project management can no longer release future access', async () => {
    const i = await invite('no-lead@werft.test');
    await admin.put(url(i.id), { opId: op() });
    const { db, schema } = modules;
    const me = (await admin.get('/api/me')).data.user;
    await db.update(schema.projectMember).set({ role: 'member' }).where(and(eq(schema.projectMember.projectId, pid), eq(schema.projectMember.userId, me.id)));
    const result = await join(i.token); expect(result.status).toBe(201);
    expect((await client(app, cookieFrom(result.res)).get(`/api/projects/${pid}`)).status).toBe(404);
  });
});
