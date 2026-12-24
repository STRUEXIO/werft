import { afterAll, beforeAll, expect, it } from 'vitest';
import { consume, resetRateLimits } from '../src/platform/ratelimit.js';
import { setSettingsPolicy } from '../src/platform/clientip.js';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/** ADR 0285: shared rate limits in PostgreSQL, trusted proxies configurable in the administration */
dbDescribe('Netzwerk und gemeinsame Begrenzung (ADR 0285)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: string;
  let ben: { cookie: string };
  // app.request with the Node binding environment (socket address of the direct peer)
  const req = (path: string, init: RequestInit, socket: string) =>
    (app.request as unknown as (p: string, i: RequestInit, e: unknown) => Promise<Response>)(path, init, { incoming: { socket: { remoteAddress: socket } } });
  const from = (socket: string, path: string, headers: Record<string, string> = {}, cookie = admin) => req(path, { headers: { cookie, ...headers } }, socket);

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let ws: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
  });
  afterAll(() => {
    delete process.env.WERFT_TRUSTED_PROXIES;
    setSettingsPolicy(null);
  });

  it('Zähler liegt in der Datenbank – ein zweiter Prozess sieht denselben Stand', async () => {
    await resetRateLimits();
    for (let i = 1; i <= 3; i++) expect((await consume('probe', 60_000)).count).toBe(i);
    // Speicher eines Prozesses spielt keine Rolle: direkt in der Tabelle nachsehen
    const { sql } = await import('../src/platform/db/index.js');
    expect((await sql`select count from rate_limit where key = 'probe'`)[0]!.count).toBe(3);
    // abgelaufenes Fenster beginnt neu
    await sql`update rate_limit set reset_at = now() - interval '1 second' where key = 'probe'`;
    expect((await consume('probe', 60_000)).count).toBe(1);
  });

  it('Standard: Header nur von internen Proxys; die Verwaltung zeigt die erkannte Adresse', async () => {
    const direct = await (await from('198.51.100.7', '/api/admin/network', { 'x-forwarded-for': '1.1.1.1' })).json();
    expect(direct).toMatchObject({ trusted: 'private', trustedOrigin: 'default', header: 'x-forwarded-for', yourAddress: '198.51.100.7', peerTrusted: false });
    const viaProxy = await (await from('172.18.0.2', '/api/admin/network', { 'x-forwarded-for': '1.1.1.1, 198.51.100.7' })).json();
    expect(viaProxy).toMatchObject({ yourAddress: '198.51.100.7', peer: '172.18.0.2', peerTrusted: true });
    expect((await client(app, ben.cookie).get('/api/admin/network')).status).toBe(403);
  });

  it('Einstellung prüfen, speichern, sofort wirksam; Umgebung gewinnt', async () => {
    expect((await client(app, admin).put('/api/admin/network', { opId: op(), trusted: 'private, quatsch', header: null })).status).toBe(400);
    expect((await client(app, ben.cookie).put('/api/admin/network', { opId: op(), trusted: 'all', header: null })).status).toBe(403);
    const r = await client(app, admin).put('/api/admin/network', { opId: op(), trusted: '203.0.113.0/24', header: 'x-real-ip' });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ trusted: '203.0.113.0/24', trustedOrigin: 'instance', header: 'x-real-ip', headerOrigin: 'instance' });
    // internes Netz ist jetzt nicht mehr vertrauenswürdig, der Cloud-Lastverteiler schon
    expect((await (await from('172.18.0.2', '/api/admin/network', { 'x-real-ip': '1.1.1.1' })).json()).yourAddress).toBe('172.18.0.2');
    expect((await (await from('203.0.113.4', '/api/admin/network', { 'x-real-ip': '198.51.100.9' })).json()).yourAddress).toBe('198.51.100.9');
    process.env.WERFT_TRUSTED_PROXIES = 'none';
    expect((await client(app, admin).get('/api/admin/network')).data).toMatchObject({ trusted: 'none', trustedOrigin: 'server', headerOrigin: 'instance' });
    delete process.env.WERFT_TRUSTED_PROXIES;
    const back = await client(app, admin).put('/api/admin/network', { opId: op(), trusted: null, header: null });
    expect(back.data).toMatchObject({ trusted: 'private', trustedOrigin: 'default', header: 'x-forwarded-for' });
    const { sql } = await import('../src/platform/db/index.js');
    expect((await sql`select count(*)::int as n from audit_log where action = 'instance.network'`)[0]!.n).toBe(2);
  });

  it('gefälschter X-Forwarded-For hebelt die Begrenzung nicht aus', async () => {
    await resetRateLimits();
    let last = 0;
    for (let i = 0; i < 12; i++) {
      const res = await req('/api/invitations/nicht-vorhanden-' + i, { headers: { 'x-forwarded-for': `9.9.9.${i}` } }, '198.51.100.20');
      last = res.status;
    }
    expect(last).not.toBe(429);
    for (let i = 0; i < 30; i++) last = (await req('/api/invitations/nicht-vorhanden', { headers: { 'x-forwarded-for': `9.9.8.${i}` } }, '198.51.100.20')).status;
    expect(last).toBe(429);
  });

  it('Sicherheitskopfzeilen: CSP ohne Lücken bei base-uri/form-action/object-src, Browserfunktionen aus (F9)', async () => {
    const r = await app.request('/api/health/live');
    const csp = r.headers.get('content-security-policy') ?? '';
    for (const d of ["base-uri 'self'", "form-action 'self'", "object-src 'none'", "frame-ancestors 'none'", "script-src 'self'"]) expect(csp).toContain(d);
    expect(r.headers.get('permissions-policy')).toContain('camera=()');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
  });
});
