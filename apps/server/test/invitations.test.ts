import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, makeApp, op, resetDatabase, setupInstance, signIn } from './helpers.js';

dbDescribe('Einrichtung, Anmeldung und Einladungen', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: string;
  let ws: string;

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
  });

  it('vor der Einrichtung meldet /config needsSetup und blockiert freie Registrierung', async () => {
    expect((await client(app).get('/api/config')).data.needsSetup).toBe(true);
    const r = await client(app).post('/api/auth/sign-up/email', { name: 'X', email: 'x@werft.test', password: 'geheim-1234' });
    expect(r.status).toBeGreaterThanOrEqual(400);
  });

  it('Einrichtung nur mit richtigem Schlüssel und nur einmal', async () => {
    const { setSetupKeyForTests } = await import('../src/platform/setup.js');
    setSetupKeyForTests('richtig');
    const wrong = await client(app).post('/api/setup', { key: 'falsch', name: 'A', email: 'a@werft.test', password: 'geheim-1234', workspaceName: 'W' });
    expect(wrong.status).toBe(403);
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    const me = await client(app, admin).get('/api/me');
    expect(me.data.user.isInstanceAdmin).toBe(true);
    expect(me.data.workspaces[0].role).toBe('admin');
    const again = await client(app).post('/api/setup', { key: 'test-key', name: 'B', email: 'b@werft.test', password: 'geheim-1234', workspaceName: 'W2' });
    expect(again.status).toBe(409);
    expect((await client(app).get('/api/config')).data.needsSetup).toBe(false);
  });

  it('ohne Einladung entsteht kein Konto', async () => {
    const r = await client(app).post('/api/auth/sign-up/email', { name: 'X', email: 'x@werft.test', password: 'geheim-1234' });
    expect(r.status).toBeGreaterThanOrEqual(400);
  });

  it('Einladung: Mail wird eingereiht, Vorschau, Annehmen mit neuem Konto, danach ungültig', async () => {
    const inv = await client(app, admin).post(`/api/workspaces/${ws}/invitations`, { opId: op(), email: 'Neu@Werft.test' });
    expect(inv.status).toBe(201);
    expect(inv.data.invitation.email).toBe('neu@werft.test');
    const { runOneJob } = await import('../src/platform/jobs.js');
    const { sentMails } = await import('../src/platform/mail.js');
    while (await runOneJob()) {
      /* Aufträge abarbeiten */
    }
    const mail = sentMails.find((m) => m.to === 'neu@werft.test');
    expect(mail?.button?.url).toBe(inv.data.acceptUrl);

    const token = inv.data.acceptUrl.split('/').pop();
    const preview = await client(app).get(`/api/invitations/${token}`);
    expect(preview.data).toMatchObject({ workspaceName: 'natec', email: 'neu@werft.test', accountExists: false, invitedByName: 'Ada Admin' });

    const short = await client(app).post(`/api/invitations/${token}/accept`, { name: 'Neu', password: 'kurz' });
    expect(short.status).toBe(400);
    const ok = await client(app).post(`/api/invitations/${token}/accept`, { name: 'Neu', password: 'geheim-1234' });
    expect(ok.status).toBe(201);
    const me = await client(app, cookieFrom(ok.res)).get('/api/me');
    expect(me.data.workspaces.map((w: { id: string }) => w.id)).toEqual([ws]);
    expect((await client(app).get(`/api/invitations/${token}`)).status).toBe(404);
    expect((await client(app).post(`/api/invitations/${token}/accept`, { name: 'Neu', password: 'geheim-1234' })).status).toBe(404);
  });

  it('bestehendes Konto muss sich anmelden; falsche Adresse wird abgelehnt', async () => {
    const created = await client(app, admin).post('/api/workspaces', { opId: op(), name: 'Zweiter' });
    const ws2 = created.data.workspace.id;
    const inv = await client(app, admin).post(`/api/workspaces/${ws2}/invitations`, { opId: op(), email: 'neu@werft.test', role: 'admin' });
    const token = inv.data.acceptUrl.split('/').pop();
    expect((await client(app).get(`/api/invitations/${token}`)).data.accountExists).toBe(true);
    const anon = await client(app).post(`/api/invitations/${token}/accept`, { name: 'X', password: 'geheim-1234' });
    expect(anon.status).toBe(401);
    const wrong = await client(app, admin).post(`/api/invitations/${token}/accept`, {});
    expect(wrong.status).toBe(403);
    const neu = await signIn(app, 'neu@werft.test');
    const ok = await client(app, neu).post(`/api/invitations/${token}/accept`, {});
    expect(ok.status).toBe(200);
    const me = await client(app, neu).get('/api/me');
    expect(me.data.workspaces.find((w: { id: string }) => w.id === ws2).role).toBe('admin');
  });

  it('widerrufene und ersetzte Einladungen gelten nicht mehr', async () => {
    const a = await client(app, admin).post(`/api/workspaces/${ws}/invitations`, { opId: op(), email: 'zwei@werft.test' });
    const b = await client(app, admin).post(`/api/workspaces/${ws}/invitations`, { opId: op(), email: 'zwei@werft.test' });
    expect((await client(app).get(`/api/invitations/${a.data.acceptUrl.split('/').pop()}`)).status).toBe(404);
    const list = await client(app, admin).get(`/api/workspaces/${ws}/invitations`);
    expect(list.data.items.filter((i: { email: string }) => i.email === 'zwei@werft.test')).toHaveLength(1);
    await client(app, admin).del(`/api/workspaces/${ws}/invitations/${b.data.invitation.id}`, { opId: op() });
    expect((await client(app).get(`/api/invitations/${b.data.acceptUrl.split('/').pop()}`)).status).toBe(404);
  });

  it('Magic Link: nur für bestehende Konten, Mail wird eingereiht', async () => {
    const { runOneJob } = await import('../src/platform/jobs.js');
    const { sentMails } = await import('../src/platform/mail.js');
    sentMails.length = 0;
    const r = await client(app).post('/api/auth/sign-in/magic-link', { email: 'neu@werft.test', callbackURL: '/' });
    expect(r.status).toBe(200);
    while (await runOneJob()) {
      /* Aufträge abarbeiten */
    }
    expect(sentMails.find((m) => m.to === 'neu@werft.test' && m.subject.includes('Anmeldelink'))?.button?.url).toContain('/api/auth/magic-link/verify');
    // Für unbekannte Adressen entsteht kein Konto
    await client(app).post('/api/auth/sign-in/magic-link', { email: 'fremd@werft.test', callbackURL: '/' });
    while (await runOneJob()) {
      /* Aufträge abarbeiten */
    }
    expect(sentMails.some((m) => m.to === 'fremd@werft.test')).toBe(false);
  });
});
