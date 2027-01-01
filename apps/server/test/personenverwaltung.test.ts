import { beforeAll, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq, and } from 'drizzle-orm';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance, cookieFrom } from './helpers.js';
import { db, schema as s } from '../src/platform/db/index.js';
import { config } from '../src/app/config.js';
import type { Mail } from '../src/platform/mail.js';

dbDescribe('Central Personnel Administration', () => {
 let app: Awaited<ReturnType<typeof makeApp>>, admin: string, ws: string, ws2: string, target: { id: string; cookie: string }, other: { id: string; cookie: string }, project: string;
 const path = () => '/api/admin/users/' + target.id;
 const detail = async () => (await client(app, admin).get(path() + '/details')).data;
 async function mail(to: string, subject: string) {
  const jobs = await db.select().from(s.job).where(eq(s.job.kind, 'mail'));
  return jobs.map(x => x.payload as unknown as Mail).filter(x => x.to === to && x.subject === subject).at(-1)!;
 }
 beforeAll(async () => {
  await resetDatabase(); app = await makeApp(); ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
  target = await inviteNewUser(app, admin, ws, 'person@werft.test'); other = await inviteNewUser(app, admin, ws, 'other@werft.test');
  ws2 = (await client(app, admin).post('/api/workspaces', { opId: op(), name: 'Zweite Arbeitsgruppe' })).data.workspace.id;
  project = (await client(app, admin).post('/api/workspaces/' + ws2 + '/projects', { opId: op(), name: 'Intern' })).data.id;
 });
 it('Only instance administration reads/modifies foreign accounts; metadata does not contain secrets', async () => {
  const a = client(app, admin), m = client(app, target.cookie);
  for (const suffix of ['/details', '/workspaces', '/teams']) expect((await m.get(path() + suffix)).status).toBe(403);
  expect((await m.put(path() + '/profile', { opId: op(), expectedVersion: (await detail()).updatedAt, name: 'Fremd', image: null })).status).toBe(403);
  expect((await m.post(path() + '/workspaces', { opId: op(), workspaceId: ws2, role: 'admin' })).status).toBe(403);
  const d = (await a.get(path() + '/details')).data;
  expect(d).toMatchObject({ emailVerified: true, linkGuest: false, hasPassword: true, passkeyCount: 0 });
  expect(d).not.toHaveProperty('password'); expect(d).not.toHaveProperty('token');
 });
 it('direct assignment is idempotent, takes over pre-registered projects and devalues old invitations', async () => {
  const a = client(app, admin);
  const inv = await a.post('/api/workspaces/' + ws2 + '/invitations', { opId: op(), email: 'person@werft.test', role: 'admin', sendEmail: false });
  expect((await a.put('/api/projects/' + project + '/pending-members/' + inv.data.invitation.id, { opId: op() })).status).toBe(200);
  const body = { opId: op(), workspaceId: ws2, role: 'member' };
  expect((await a.post(path() + '/workspaces', body)).status).toBe(201);
  expect((await a.post(path() + '/workspaces', body)).status).toBe(201);
  expect((await a.post(path() + '/workspaces', { ...body, opId: op(), role: 'admin' })).status).toBe(422);
  expect((await client(app, target.cookie).get('/api/projects/' + project)).status).toBe(200);
  const token = inv.data.acceptUrl.split('/').pop();
  expect((await client(app, target.cookie).post('/api/invitations/' + token + '/accept')).status).not.toBe(200);
  const [m] = await db.select().from(s.workspaceMember).where(and(eq(s.workspaceMember.workspaceId, ws2), eq(s.workspaceMember.userId, target.id)));
  expect(m!.role).toBe('member');
 });
 it('Assignment without invitation does not provide project content; blocking and last administration remain protected', async () => {
  const a = client(app, admin), url = '/api/admin/users/' + other.id;
  expect((await a.post(url + '/workspaces', { opId: op(), workspaceId: ws2, role: 'member' })).status).toBe(201);
  expect((await client(app, other.cookie).get('/api/projects/' + project)).status).toBe(404);
  const w = (await a.get(url + '/workspaces')).data.items.find((x: any) => x.id === ws2);
  expect((await a.patch(url + '/workspaces/' + ws2, { opId: op(), expectedVersion: w.membership.version, patch: { suspended: true } })).status).toBe(200);
  expect((await a.post(url + '/workspaces', { opId: op(), workspaceId: ws2, role: 'admin' })).status).toBe(422);
  expect((await a.get(url + '/workspaces')).data.items.find((x: any) => x.id === ws2).membership).toMatchObject({ suspended: true, role: 'member' });
  const me = (await a.get('/api/me')).data.user;
  const own = (await a.get('/api/admin/users/' + me.id + '/workspaces')).data.items.find((x: any) => x.id === ws2);
  expect((await a.patch('/api/admin/users/' + me.id + '/workspaces/' + ws2, { opId: op(), expectedVersion: own.membership.version, patch: { role: 'member' } })).status).toBe(422);
  const d = (await a.get('/api/admin/users/' + me.id + '/details')).data;
  expect((await a.put('/api/admin/users/' + me.id, { opId: op(), expectedVersion: d.updatedAt, isInstanceAdmin: false })).status).toBe(400);
 });
 it('Team Delta gets other members and projects, checks version and active access', async () => {
  const a = client(app, admin), teamId = randomUUID();
  expect((await a.put('/api/workspaces/' + ws + '/teams', { opId: op(), expectedVersion: 0, id: teamId, name: 'Geschäftsstelle', memberIds: [other.id], projectIds: [] })).status).toBe(200);
  const input = { opId: op(), expectedVersion: 1, member: true };
  expect((await a.put(path() + '/teams/' + teamId, input)).status).toBe(200);
  expect((await a.put(path() + '/teams/' + teamId, input)).status).toBe(200);
  expect((await a.put(path() + '/teams/' + teamId, { ...input, opId: op() })).status).toBe(409);
  const [team] = await db.select().from(s.team).where(eq(s.team.id, teamId));
  expect(team!.memberIds.sort()).toEqual([other.id, target.id].sort()); expect(team!.projectIds).toEqual([]);
  expect((await a.get(path() + '/teams')).data.items.find((x: any) => x.id === teamId)).toMatchObject({ member: true, workspaceId: ws, workspaceName: 'Beispielverein' });
  expect((await a.put(path() + '/teams/' + teamId, { opId: op(), expectedVersion: 2, member: false })).status).toBe(200);
  const parallel = await Promise.all([
    a.put('/api/workspaces/' + ws + '/teams', { opId: op(), expectedVersion: 3, id: teamId, name: 'Neuer Name', memberIds: [other.id], projectIds: [] }),
    a.put(path() + '/teams/' + teamId, { opId: op(), expectedVersion: 3, member: true }),
  ]);
  expect(parallel.map(r => r.status).sort()).toEqual([200, 409]);
  expect((await db.select().from(s.team).where(eq(s.team.id, teamId)))[0]!.version).toBe(4);
  const blockedTeam = randomUUID();
  await a.put('/api/workspaces/' + ws2 + '/teams', { opId: op(), expectedVersion: 0, id: blockedTeam, name: 'Zweite', memberIds: [], projectIds: [project] });
  expect((await a.put('/api/admin/users/' + other.id + '/teams/' + blockedTeam, { opId: op(), expectedVersion: 1, member: true })).status).toBe(422);
 });
 it('Profile changes name with version protection, foreign images remain prohibited', async () => {
  const a = client(app, admin), d = await detail();
  const input = { opId: op(), expectedVersion: d.updatedAt, name: 'Testkontakt Beispiel', image: null };
  expect((await a.put(path() + '/profile', input)).status).toBe(200);
  expect((await a.put(path() + '/profile', { ...input, opId: op() })).status).toBe(409);
  expect((await detail()).name).toBe('Testkontakt Beispiel');
  expect((await a.put(path() + '/profile', { ...input, opId: op(), image: 'https://example.org/image.png' })).status).toBe(400);
 });
 it('Reset Email One-time; Better Auth consumes link, sets password and ends sessions', async () => {
  const a = client(app, admin), d = await detail();
  const input = { opId: op(), expectedVersion: d.updatedAt };
  const tok = (await client(app, target.cookie).post('/api/me/tokens', { opId: op(), id: randomUUID(), name: 'Skript', scope: 'read', expiresInDays: 30 })).data.secret as string;
  expect((await app.request('/api/me', { headers: { authorization: `Bearer ${tok}` } })).status).toBe(200);
  expect((await a.post(path() + '/password-mail', input)).status).toBe(200);
  expect((await a.post(path() + '/password-mail', input)).status).toBe(200);
  const reset = await mail(d.email, 'Passwort für Werft zurücksetzen'); expect(reset).toBeTruthy();
  const token = new URL(reset.button!.url).searchParams.get('token')!;
  expect(JSON.stringify((await a.post(path() + '/password-mail', input)).data)).not.toContain(token);
  const jobs = await db.select().from(s.job).where(eq(s.job.kind, 'mail'));
  expect(jobs.filter(x => (x.payload as unknown as Mail).button?.url === reset.button!.url)).toHaveLength(1);
  expect((await client(app).post('/api/auth/reset-password', { token, newPassword: 'neues-passwort-123' })).status).toBe(200);
  expect((await client(app).post('/api/auth/reset-password', { token, newPassword: 'falsches-passwort-123' })).status).not.toBe(200);
  expect((await client(app, target.cookie).get('/api/me')).status).toBe(401);
  // ADR 0374: the reset also revokes API accesses
  expect((await app.request('/api/me', { headers: { authorization: `Bearer ${tok}` } })).status).toBe(401);
  const login = await client(app).post('/api/auth/sign-in/email', { email: d.email, password: 'neues-passwort-123' }); expect(login.status).toBe(200); target.cookie = cookieFrom(login.res);
 });
 it('New address needs confirmation; old resetlinks/sessions become invalid, confirmation is idempotent', async () => {
  const a = client(app, admin), d = await detail();
  await a.post(path() + '/password-mail', { opId: op(), expectedVersion: d.updatedAt });
  const oldToken = new URL((await mail(d.email, 'Passwort für Werft zurücksetzen')).button!.url).searchParams.get('token');
  expect((await a.post(path() + '/email-change', { opId: op(), expectedVersion: d.updatedAt, email: 'neu@werft.test' })).status).toBe(200);
  expect((await detail()).email).toBe(d.email);
  const msg = await mail('neu@werft.test', 'Neue Anmeldeadresse für Werft bestätigen'), token = new URL(msg.button!.url).searchParams.get('token')!;
  expect((await client(app).post('/api/account/confirm-email', { opId: op(), token: token + 'x' })).status).toBe(404);
  const body = { opId: op(), token };
  expect((await client(app).post('/api/account/confirm-email', body)).status).toBe(200);
  expect((await client(app).post('/api/account/confirm-email', body)).status).toBe(200);
  expect((await detail()).email).toBe('neu@werft.test');
  expect((await client(app, target.cookie).get('/api/me')).status).toBe(401);
  expect((await client(app).post('/api/auth/reset-password', { token: oldToken, newPassword: 'falsches-passwort-123' })).status).not.toBe(200);
  const login = await client(app).post('/api/auth/sign-in/email', { email: 'neu@werft.test', password: 'neues-passwort-123' }); expect(login.status).toBe(200); target.cookie = cookieFrom(login.res);
  expect((await a.post(path() + '/email-change', { opId: op(), expectedVersion: (await detail()).updatedAt, email: 'other@werft.test' })).status).toBe(422);
 });

 it('Guest links, unconfirmed accounts and archived workspaces cannot be upgraded', async () => {
  const a = client(app, admin), id = randomUUID();
  await db.insert(s.user).values({ id, name: 'Linkgast', email: id + '@link.werft.invalid', emailVerified: true });
  const d = (await a.get('/api/admin/users/' + id + '/details')).data;
  expect((await a.post('/api/admin/users/' + id + '/workspaces', { opId: op(), workspaceId: ws2, role: 'member' })).status).toBe(422);
  expect((await a.put('/api/admin/users/' + id, { opId: op(), expectedVersion: d.updatedAt, isInstanceAdmin: true })).status).toBe(400);
  expect((await a.post('/api/admin/users/' + id + '/password-mail', { opId: op(), expectedVersion: d.updatedAt })).status).toBe(422);
  await db.update(s.user).set({ email: 'unconfirmed@werft.test', emailVerified: false }).where(eq(s.user.id, id));
  expect((await a.post('/api/admin/users/' + id + '/workspaces', { opId: op(), workspaceId: ws2, role: 'member' })).status).toBe(422);
  await db.update(s.user).set({ emailVerified: true }).where(eq(s.user.id, id));
  const archived = (await a.post('/api/workspaces', { opId: op(), name: 'Archiviert' })).data.workspace.id;
  await db.update(s.workspace).set({ archivedAt: new Date() }).where(eq(s.workspace.id, archived));
  expect((await a.post('/api/admin/users/' + id + '/workspaces', { opId: op(), workspaceId: archived, role: 'member' })).status).toBe(404);
 });
 it('Instance administration can also assign workspaces without their own membership', async () => {
  const a = client(app, admin), wid = (await a.post('/api/workspaces', { opId: op(), name: 'Fremd verwaltet' })).data.workspace.id;
  await a.post('/api/admin/users/' + other.id + '/workspaces', { opId: op(), workspaceId: wid, role: 'admin' });
  const me = (await a.get('/api/me')).data.user;
  expect((await a.del('/api/admin/users/' + me.id + '/workspaces/' + wid, { opId: op() })).status).toBe(200);
  expect((await a.post(path() + '/workspaces', { opId: op(), workspaceId: wid, role: 'member' })).status).toBe(201);
  expect((await a.get('/api/workspaces/' + wid + '/projects')).status).toBe(404);
 });
 it('Terminating sessions receives account; without mailing no misleading success', async () => {
  const a = client(app, admin), d = await detail();
  expect((await a.post(path() + '/end-sessions', { opId: op(), expectedVersion: d.updatedAt })).status).toBe(200);
  expect((await client(app, target.cookie).get('/api/me')).status).toBe(401);
  expect((await detail()).sessionCount).toBe(0);
  const smtp = config.smtp; const capture = process.env.WERFT_MAIL_CAPTURE;
  try { config.smtp = null; process.env.WERFT_MAIL_CAPTURE = '0'; expect((await a.post(path() + '/password-mail', { opId: op(), expectedVersion: d.updatedAt })).status).toBe(422); }
  finally { config.smtp = smtp; process.env.WERFT_MAIL_CAPTURE = capture; }
 });
});

dbDescribe('Instance login suspension', () => {
 it('ends sessions, rejects new sign-ins and protects the administrator', async () => {
  await resetDatabase();
  const app = await makeApp();
  const owner = await setupInstance(app);
  const a = client(app, owner.cookie);
  const email = 'exit@werft.test';
  const person = await inviteNewUser(app, owner.cookie, owner.workspaceId, email);
  const base = '/api/admin/users/' + person.id;
  const toggle = async (blocked: boolean) => a.post(base + '/login-block', { opId: op(), expectedVersion: (await a.get(base + '/details')).data.updatedAt, blocked });
  const signIn = () => client(app).post('/api/auth/sign-in/email', { email, password: 'geheim-1234' });
  expect((await signIn()).status).toBe(200);
  const member = client(app, person.cookie);
  const apiKey = (await member.post('/api/me/tokens', {
    opId: op(), id: randomUUID(), name: 'Exit', scope: 'read', expiresInDays: 30,
  })).data.secret;
  const calendar = (await member.post('/api/me/caldav', {
    opId: op(), id: randomUUID(), workspaceId: owner.workspaceId, name: 'Exit', scope: 'read',
    expiresInDays: null, projectIds: [],
    settings: { myDay: 'selected', tasks: 'mine', onlyDue: false, doneDays: 1, description: true, defaultProjectId: null },
  })).data.secret;
  const access = async () => [
    (await app.request('/api/me', { headers: { authorization: `Bearer ${apiKey}` } })).status,
    (await app.request('/dav/', { method: 'PROPFIND', headers: {
      depth: '0', authorization: `Basic ${Buffer.from(email + ':' + calendar).toString('base64')}`,
    } })).status,
  ];
  expect(await access()).toEqual([200, 207]);
  expect((await toggle(true)).status).toBe(200);
  expect(await access()).toEqual([401, 401]);
  expect((await client(app, person.cookie).get('/api/me')).status).toBe(401);
  expect((await signIn()).status).toBe(403);
  const self = (await a.get('/api/me')).data.user.id;
  expect((await a.post('/api/admin/users/' + self + '/login-block', { opId: op(), expectedVersion: new Date().toISOString(), blocked: true })).status).toBe(403);
  expect((await toggle(false)).status).toBe(200);
  expect(await access()).toEqual([401, 401]);
  expect((await signIn()).status).toBe(200);
  expect((await client(app, person.cookie).get('/api/me')).status).toBe(401);
 });
});
