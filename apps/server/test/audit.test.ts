import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { db, schema } from '../src/platform/db/index.js';
import { pruneAudit } from '../src/platform/audit.js';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance, signIn } from './helpers.js';

/**
 * ADR 0281: audit log. Sign-ins (also failed), access and rights changes, settings and exports are recorded with
 * person, channel and address; no secrets; instance admins see all, workspace admins only their workspace.
 */
dbDescribe('Audit-Protokoll (ADR 0281)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let admin: string;
  let ana: { cookie: string; id: string };
  let ben: { cookie: string; id: string };
  const entries = async (cookie: string, path = '/api/admin/audit', q = '') => (await client(app, cookie).get(`${path}${q}`)).data.items as { action: string; actorEmail: string | null; via: string; ip: string | null; detail: any; workspaceId: string | null }[]; // eslint-disable-line @typescript-eslint/no-explicit-any

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test', 'admin');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
  });

  it('Anmeldungen und Fehlversuche mit Methode und Adresse', async () => {
    await app.request('/api/auth/sign-in/email', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.7' }, body: JSON.stringify({ email: 'ben@werft.test', password: 'falsch-falsch' }) });
    await signIn(app, 'ben@werft.test');
    const all = await entries(admin, '/api/admin/audit', '?group=auth');
    const failed = all.find((e) => e.action === 'auth.sign_in.failed');
    expect(failed).toMatchObject({ ip: '203.0.113.7', detail: { method: 'password', email: 'ben@werft.test' } });
    expect(all.some((e) => e.action === 'auth.sign_in' && e.actorEmail === 'ben@werft.test' && e.detail.method === 'password')).toBe(true);
    expect(JSON.stringify(all)).not.toContain('falsch-falsch');
  });

  it('Rechteänderungen mit Person, Workspace und Kanal – ohne Geheimnisse', async () => {
    const m = (await client(app, ana.cookie).get(`/api/workspaces/${ws}/members`)).data.items.find((x: { userId: string }) => x.userId === ben.id);
    await client(app, ana.cookie).patch(`/api/workspaces/${ws}/members/${ben.id}`, { opId: op(), expectedVersion: m.version, patch: { role: 'admin' } });
    const tok = await client(app, admin).post('/api/me/tokens', { opId: op(), id: randomUUID(), name: 'SIEM', scope: 'write', expiresInDays: 30 });
    await client(app, admin).put('/api/admin/identity-providers', { opId: op(), id: randomUUID(), expectedVersion: 0, label: 'Firma', issuer: 'https://login.example.test', clientId: 'werft', clientSecret: 'streng-geheim-42', workspaceId: null, enabled: false });
    // via API access
    const created = await app.request(`/api/workspaces/${ws}/projects`, { method: 'POST', headers: { authorization: `Bearer ${tok.data.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ opId: op(), name: 'Über API' }) });
    const pid = ((await created.json()) as { id: string }).id;
    expect(pid).toBeTruthy();
    const all = await entries(admin);
    expect(all.find((e) => e.action === 'member.update')).toMatchObject({ actorEmail: 'ana@werft.test', workspaceId: ws, via: 'web', detail: { patch: { role: 'admin' } } });
    expect(all.find((e) => e.action === 'api-token.create')).toBeTruthy();
    expect(all.find((e) => e.action === 'identity.update')?.detail.clientSecret).toBe('[entfernt]');
    expect(all.find((e) => e.action === 'project.create')).toMatchObject({ via: 'api', actorEmail: 'admin@werft.test' });
    const text = JSON.stringify(all);
    expect(text).not.toContain('streng-geheim-42');
    expect(text).not.toContain(tok.data.secret);
  });

  it('Workspace-Admins sehen nur ihren Workspace; Mitglieder nichts', async () => {
    const mine = await entries(ana.cookie, `/api/workspaces/${ws}/audit`);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((e) => e.workspaceId === ws)).toBe(true);
    expect(mine.some((e) => e.action.startsWith('auth.') || e.action === 'identity.update')).toBe(false);
    expect((await client(app, ana.cookie).get('/api/admin/audit')).status).toBe(403);
    const m = (await client(app, ana.cookie).get(`/api/workspaces/${ws}/members`)).data.items.find((x: { userId: string }) => x.userId === ben.id);
    await client(app, ana.cookie).patch(`/api/workspaces/${ws}/members/${ben.id}`, { opId: op(), expectedVersion: m.version, patch: { role: 'member' } });
    expect((await client(app, ben.cookie).get(`/api/workspaces/${ws}/audit`)).status).toBe(403);
  });

  it('ADR 0301: Regeln, Abnahmen, Stundensätze und verweigerte Zugriffe – ohne Freitext', async () => {
    const a = client(app, admin);
    const pid = (await a.post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Nachweise' })).data.id;
    await a.post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const t = (await a.post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Pflichtenheft' })).data;
    const rule = await a.post(`/api/projects/${pid}/automations`, { opId: op(), id: randomUUID(), recipe: 'A14', name: 'Abhaken', state: 'active', params: { when: { kind: 'completed' }, if: { openOnly: false }, then: [{ kind: 'column', role: 'done' }] } });
    expect(rule.status).toBe(201);
    const ask = await a.post(`/api/projects/${pid}/approvals`, { opId: op(), id: randomUUID(), kind: 'task', targetId: t.id, approverId: ben.id, message: 'Vertraulicher Hinweistext' });
    expect(ask.status).toBe(201);
    expect((await client(app, ben.cookie).post(`/api/approvals/${ask.data.id}/decide`, { opId: op(), decision: 'approved', comment: 'Geheimer Abnahmekommentar' })).status).toBe(200);
    const p = (await a.get(`/api/projects/${pid}`)).data;
    await a.patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['time'] } });
    expect((await a.post(`/api/projects/${pid}/time-rates`, { opId: op(), id: randomUUID(), userId: null, cents: 9000, validFrom: '2026-01-01', validTo: null })).status).toBe(201);
    // verweigert: dreimal derselbe Versuch → ein Eintrag; der nächste nach Ablauf zählt die Wiederholungen
    for (let i = 0; i < 3; i++) expect((await client(app, ben.cookie).get('/api/admin/audit')).status).toBe(403);
    const all = await entries(admin);
    expect(all.find((e) => e.action === 'automation.create')).toMatchObject({ actorEmail: 'admin@werft.test' });
    const req = all.find((e) => e.action === 'approval.request')!;
    expect(req).toMatchObject({ workspaceId: ws });
    expect((req as any).projectId).toBe(pid);
    expect(req.detail.message).toBe('[Text]');
    expect(all.find((e) => e.action === 'approval.decide')).toMatchObject({ actorEmail: 'ben@werft.test', detail: { decision: 'approved', comment: '[Text]' } });
    expect(all.some((e) => e.action === 'time.rate.create')).toBe(true);
    const denied = all.filter((e) => e.action === 'access.denied' && e.actorEmail === 'ben@werft.test' && (e as any).target === 'GET /api/admin/audit');
    expect(denied).toHaveLength(1);
    const text = JSON.stringify(all);
    expect(text).not.toContain('Geheimer Abnahmekommentar');
    expect(text).not.toContain('Vertraulicher Hinweistext');
    expect((await entries(admin, '/api/admin/audit', '?group=approvals')).every((e) => e.action.startsWith('approval.'))).toBe(true);
    expect((await entries(admin, '/api/admin/audit', '?group=finance')).some((e) => e.action === 'time.rate.create')).toBe(true);
  });

  it('Export als CSV und JSON-Zeilen; jeder Export steht selbst im Protokoll', async () => {
    const csv = await app.request(`/api/workspaces/${ws}/audit/export?group=access`, { headers: { cookie: ana.cookie } });
    expect(csv.headers.get('content-type')).toContain('text/csv');
    const text = await csv.text();
    expect(text.split('\r\n')[0]).toContain('Zeit (UTC);Aktion;Bereich;Person');
    expect(text).toContain('member.update');
    const json = await app.request('/api/admin/audit/export?format=json', { headers: { cookie: admin } });
    const lines = (await json.text()).trim().split('\n').map((l) => JSON.parse(l));
    expect(lines.length).toBeGreaterThan(3);
    expect((await entries(admin, '/api/admin/audit', '?group=export')).filter((e) => e.action === 'export.audit')).toHaveLength(2);
    const r = await app.request(`/api/workspaces/${ws}/audit`, { headers: { authorization: `Bearer ${(await client(app, ana.cookie).post('/api/me/tokens', { opId: op(), id: randomUUID(), name: 'x', scope: 'read', expiresInDays: 30 })).data.secret}` } });
    expect(r.status).toBe(403);
  });

  it('blättert und filtert; Aufbewahrung wird eingehalten', async () => {
    const first = (await client(app, admin).get('/api/admin/audit?limit=2')).data;
    expect(first.items).toHaveLength(2);
    const second = (await client(app, admin).get(`/api/admin/audit?limit=2&before=${first.next}`)).data;
    expect(second.items[0].id).toBeLessThan(first.items[1].id);
    expect((await entries(admin, '/api/admin/audit', '?actor=ana@')).every((e) => e.actorEmail === 'ana@werft.test')).toBe(true);
    await db.insert(schema.auditLog).values({ action: 'auth.sign_in', via: 'web', at: new Date(Date.now() - 400 * 86_400_000) });
    const before = (await client(app, admin).get('/api/admin/storage')).data.audit;
    expect(before.effectiveDays).toBe(365);
    await pruneAudit(before.effectiveDays);
    expect((await client(app, admin).get('/api/admin/storage')).data.audit.entries).toBe(before.entries - 1);
    const st = (await client(app, admin).get('/api/admin/storage')).data;
    expect((await client(app, admin).put('/api/admin/limits', { opId: op(), expectedVersion: st.version, limits: { auditDays: 10 } })).status).toBe(400);
    expect((await client(app, admin).put('/api/admin/limits', { opId: op(), expectedVersion: st.version, limits: { auditDays: 730 } })).status).toBe(200);
    expect((await client(app, admin).get('/api/admin/storage')).data.audit).toMatchObject({ instanceDays: 730, effectiveDays: 730 });
  });
});
