import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';
import { seal, unseal } from '../src/modules/administration/vault.js';
import { brandingSchema, instanceInput } from '@werft/contracts';

it('SMTP vault encrypts with random nonce and detects manipulations', () => {
  const a = seal({ password: 'private' }),
    b = seal({ password: 'private' });
  expect(a).not.toBe(b);
  expect(a).not.toContain('private');
  expect(unseal(a)).toEqual({ password: 'private' });
  expect(() => unseal(a.slice(0, -5) + 'AAAAA')).toThrow();
});
it('No foreign image URLs, SVG or unsecured SMTP options', () => {
  expect(brandingSchema.safeParse({ logo: 'https://example.org/logo.svg', color: null, teamId: null }).success).toBe(false);
  expect(instanceInput.safeParse({ opId: op(), expectedVersion: 0, patch: {} }).success).toBe(false);
});
dbDescribe('Management, teams and design', () => {
  let app: Awaited<ReturnType<typeof makeApp>>,
    ws: string,
    admin: string,
    member: { id: string; cookie: string },
    other: { id: string; cookie: string },
    pid: string,
    tid: string;
  const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const brand = (color: string | null, teamId: string | null = null) => ({ color, logo: null, teamId });
  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    member = await inviteNewUser(app, admin, ws, 'anna@werft.test');
    other = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await client(app, member.cookie).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Projekt' })).data.id;
    tid = randomUUID();
  });
  it('Instance management is reserved for admin; admin does not have project access', async () => {
    expect((await client(app, member.cookie).get('/api/admin/settings')).status).toBe(403);
    expect((await client(app, member.cookie).get('/api/admin/users')).status).toBe(403);
    expect((await client(app, admin).get(`/api/appearance/project/${pid}`)).status).toBe(404);
    expect((await client(app, admin).put(`/api/appearance/project/${pid}`, { opId: op(), expectedVersion: 0, branding: brand('#123456') })).status).toBe(404);
  });
  it('Teams are versioned and repeatable, do not grant content rights', async () => {
    const body = { opId: op(), expectedVersion: 0, id: tid, name: 'Design', memberIds: [other.id], projectIds: [pid] };
    const r = await client(app, admin).put(`/api/workspaces/${ws}/teams`, body);
    expect(r.status).toBe(200);
    expect(r.data.version).toBe(1);
    expect((await client(app, admin).put(`/api/workspaces/${ws}/teams`, body)).data.version).toBe(1);
    expect((await client(app, admin).put(`/api/workspaces/${ws}/teams`, { ...body, opId: op() })).status).toBe(409);
    expect((await client(app, other.cookie).get(`/api/projects/${pid}`)).status).toBe(404);
    expect((await client(app, other.cookie).get(`/api/workspaces/${ws}/teams`)).status).toBe(403);
  });
  it('foreign IDs and false workgroups are fended off', async () => {
    const body = { opId: op(), expectedVersion: 0, id: randomUUID(), name: 'Falsch', memberIds: [], projectIds: [randomUUID()] };
    expect((await client(app, admin).put(`/api/workspaces/${ws}/teams`, body)).status).toBe(400);
    const ws2 = (await client(app, admin).post('/api/workspaces', { opId: op(), name: 'Andere' })).data.workspace.id;
    expect((await client(app, member.cookie).get(`/api/appearance/workspace/${ws2}`)).status).toBe(404);
    expect((await client(app, admin).put(`/api/workspaces/${ws2}/teams`, { ...body, opId: op(), projectIds: [pid] })).status).toBe(400);
  });
  it('Design takes over instance, workspace, elected team and own values', async () => {
    const a = client(app, admin),
      m = client(app, member.cookie);
    expect((await a.put('/api/appearance/instance/instance', { opId: op(), expectedVersion: 0, branding: brand('#111111') })).status).toBe(200);
    expect((await a.put(`/api/appearance/workspace/${ws}`, { opId: op(), expectedVersion: 0, branding: brand('#222222') })).status).toBe(200);
    expect((await a.put(`/api/workspaces/${ws}/teams/${tid}/appearance`, { opId: op(), expectedVersion: 0, branding: brand('#333333') })).status).toBe(200);
    const selected = await m.put(`/api/appearance/project/${pid}`, { opId: op(), expectedVersion: 0, branding: brand(null, tid) });
    expect(selected.status).toBe(200);
    expect(selected.data.effective.color).toBe('#333333');
    // Briefing AF27: Level and Origin by Value
    expect(selected.data.level).toBe('project');
    expect(selected.data.origin.color.level).toBe('team');
    expect(selected.data.defaultsOrigin.color).toEqual({ level: 'workspace', name: 'Beispielverein' });
    const override = await m.put(`/api/appearance/project/${pid}`, { opId: op(), expectedVersion: 1, branding: brand('#444444', tid) });
    expect(override.data.effective.color).toBe('#444444');
    expect((await m.put(`/api/appearance/project/${pid}`, { opId: op(), expectedVersion: 2, branding: brand(null, randomUUID()) })).status).toBe(400);
    const reset = await m.put(`/api/appearance/project/${pid}`, { opId: op(), expectedVersion: 2, branding: brand(null) });
    expect(reset.data.effective.color).toBe('#222222');
    expect(reset.data.origin.color).toEqual({ level: 'workspace', name: 'Beispielverein' });
    expect(reset.data.origin.logo).toEqual({ level: 'standard', name: null });
    expect((await a.get(`/api/appearance/workspace/${ws}`)).data).toMatchObject({ level: 'workspace', origin: { color: { level: 'instance' } } });
  });
  it('ADR 0247: Key Figure Bars – Standard dark, inherited like color, own value per layer', async () => {
    const a = client(app, admin),
      m = client(app, member.cookie);
    const p = (await m.post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Kennzahlen' })).data;
    const first = (await m.get(`/api/appearance/project/${p.id}`)).data;
    expect(first.effective.insights).toBe('dark');
    expect(first.origin.insights).toEqual({ level: 'standard', name: null });
    const ins = (await a.get(`/api/appearance/workspace/${ws}`)).data;
    expect((await a.put(`/api/appearance/workspace/${ws}`, { opId: op(), expectedVersion: ins.version, branding: { ...ins.branding, insights: 'plain' } })).status).toBe(200);
    const proj = (await m.get(`/api/appearance/project/${p.id}`)).data;
    expect(proj.effective.insights).toBe('plain');
    expect(proj.origin.insights).toEqual({ level: 'workspace', name: 'Beispielverein' });
    const own = await m.put(`/api/appearance/project/${p.id}`, { opId: op(), expectedVersion: proj.version, branding: { ...proj.branding, insights: 'accent' } });
    expect(own.data.effective.insights).toBe('accent');
    expect((await m.put(`/api/appearance/project/${p.id}`, { opId: op(), expectedVersion: own.data.version, branding: { ...own.data.branding, insights: 'neon' } })).status).toBe(400);
    await a.put(`/api/appearance/workspace/${ws}`, { opId: op(), expectedVersion: ins.version + 1, branding: ins.branding });
    // ADR 0248: cover picture – own value, delivered by URL, also on the lobby card; not inlined in the DTO
    const cover = `data:image/png;base64,${PNG_1PX}`;
    const withCover = await m.put(`/api/appearance/project/${p.id}`, { opId: op(), expectedVersion: own.data.version, branding: { ...own.data.branding, cover, coverFocus: 20 } });
    expect(withCover.status, JSON.stringify(withCover.data)).toBe(200);
    expect(withCover.data.cover.url).toMatch(new RegExp(`^/api/appearance/project/${p.id}/cover\\?v=`));
    expect(JSON.stringify(withCover.data.effective)).not.toContain('base64');
    expect(withCover.data.cover.focus).toBe(20);
    const img = await m.get(withCover.data.cover.url);
    expect(img.status).toBe(200);
    const cards = (await m.get(`/api/workspaces/${ws}/projects`)).data.items;
    expect(cards.find((x: { id: string }) => x.id === p.id).coverUrl).toBe(withCover.data.cover.url);
    expect(cards.find((x: { id: string }) => x.id === p.id).coverFocus).toBe(20);
    expect(cards.find((x: { id: string; template?: boolean }) => x.id !== p.id && !x.template)?.coverUrl ?? null).toBeNull();
  });
  it('SMTP secrets neither in responses, conflicts, operations, nor events', async () => {
    const a = client(app, admin),
      secret = 'SECRET-for-test-only';
    const smtp = { enabled: false, host: 'smtp.test', port: 587, security: 'starttls', user: 'test', from: 'test@werft.test', password: secret };
    const input = { opId: op(), expectedVersion: 0, patch: { name: 'Werft Test', smtp } };
    const r = await a.put('/api/admin/settings', input);
    expect(r.status).toBe(200);
    expect(r.data.smtp.hasPassword).toBe(true);
    expect(JSON.stringify(r.data)).not.toContain(secret);
    expect(JSON.stringify((await a.put('/api/admin/settings', { ...input, opId: op() })).data)).not.toContain(secret);
    const { password: _, ...without } = smtp;
    expect((await a.put('/api/admin/settings', { opId: op(), expectedVersion: 1, patch: { smtp: without } })).data.smtp.hasPassword).toBe(true);
    const { db, schema } = await import('../src/platform/db/index.js');
    expect(JSON.stringify(await db.select().from(schema.operation))).not.toContain(secret);
    expect(JSON.stringify(await db.select().from(schema.event))).not.toContain(secret);
    expect(JSON.stringify(await db.select().from(schema.instanceSettings))).not.toContain(secret);
    expect((await a.post('/api/admin/smtp/verify')).status).toBe(422);
  });
  it('Team Archive Resets Design, Recover Gets Assignment', async () => {
    const a = client(app, admin),
      m = client(app, member.cookie);
    await m.put(`/api/appearance/project/${pid}`, { opId: op(), expectedVersion: 3, branding: brand(null, tid) });
    const input = { opId: op(), expectedVersion: 1, id: tid, name: 'Design', memberIds: [other.id], projectIds: [pid], archived: true };
    expect((await a.put(`/api/workspaces/${ws}/teams`, input)).status).toBe(200);
    expect((await m.get(`/api/appearance/project/${pid}`)).data.effective.color).toBe('#222222');
    expect((await a.put(`/api/workspaces/${ws}/teams`, { ...input, opId: op(), expectedVersion: 2, archived: false })).status).toBe(200);
    expect((await m.get(`/api/appearance/project/${pid}`)).data.effective.color).toBe('#333333');
    expect((await m.get(`/api/workspaces/${ws}/projects`)).data.items.find((p: { id: string }) => p.id === pid).color).toBe('#333333');
  });
  it('existing project colors are preserved, preview shows real higher-level values', async () => {
    const m = client(app, member.cookie);
    const p = (await m.post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Bestehende Farbe', color: '#abcdef' })).data;
    const r = await m.get(`/api/appearance/project/${p.id}`);
    expect(r.data.effective.color).toBe('#abcdef');
    expect(r.data.inherited.color).toBe('#222222');
    const parent = await client(app, admin).get(`/api/appearance/workspace/${ws}`);
    expect(parent.data.branding.color).toBe('#222222');
    expect(parent.data.inherited.color).toBe('#111111');
  });
  it('Profile changes check versions and apply to existing sessions', async () => {
    const m = client(app, member.cookie),
      me = (await m.get('/api/me')).data.user;
    const body = { opId: op(), expectedVersion: me.updatedAt, name: 'Anna Neu', image: null };
    expect((await m.put('/api/me/profile', body)).status).toBe(200);
    expect((await m.get('/api/me')).data.user.name).toBe('Anna Neu');
    expect((await m.put('/api/me/profile', { ...body, opId: op(), name: 'Veraltet' })).status).toBe(409);
    expect((await m.put('/api/me/profile', { ...body, opId: op(), image: 'data:image/png;base64,ZmFrZQ==' })).status).toBe(400);
  });
  it('Last instance admin remains; role changes apply immediately', async () => {
    const a = client(app, admin),
      me = (await a.get('/api/me')).data.user;
    expect((await a.put(`/api/admin/users/${me.id}`, { opId: op(), expectedVersion: me.updatedAt, isInstanceAdmin: false })).status).toBe(400);
    const target = (await client(app, other.cookie).get('/api/me')).data.user;
    expect((await a.put(`/api/admin/users/${target.id}`, { opId: op(), expectedVersion: target.updatedAt, isInstanceAdmin: true })).status).toBe(200);
    expect((await client(app, other.cookie).get('/api/admin/settings')).status).toBe(200);
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    const [credential] = await db.select().from(schema.account).where(eq(schema.account.userId, target.id));
    if (!credential) throw new Error('Missing local credential fixture');
    expect(credential.password).toBeTruthy();
    await db.update(schema.account).set({ password: null }).where(eq(schema.account.id, credential.id));
    try {
      const result = await a.put('/api/admin/users/' + me.id, { opId: op(), expectedVersion: me.updatedAt, isInstanceAdmin: false });
      expect(result.status).toBe(400);
      expect(JSON.stringify(result.data)).toContain('lokalem Passwort');
      expect((await a.get('/api/admin/settings')).status).toBe(200);
    } finally {
      await db.update(schema.account).set({ password: credential.password }).where(eq(schema.account.id, credential.id));
    }
    const updated = (await client(app, other.cookie).get('/api/me')).data.user;
    expect((await a.put(`/api/admin/users/${target.id}`, { opId: op(), expectedVersion: updated.updatedAt, isInstanceAdmin: false })).status).toBe(200);
    expect((await client(app, other.cookie).get('/api/admin/settings')).status).toBe(403);
  });
  it('Do not overwrite a team ID from another workgroup', async () => {
    const a = client(app, admin),
      wid = (await a.post('/api/workspaces', { opId: op(), name: 'Dritte Gruppe' })).data.workspace.id;
    expect(
      (await a.put(`/api/workspaces/${wid}/teams`, { opId: op(), expectedVersion: 0, id: tid, name: 'Übernahme', memberIds: [], projectIds: [] })).status,
    ).toBe(404);
    expect((await a.get(`/api/workspaces/${ws}/teams`)).data.items[0].name).toBe('Design');
  });
});
