import { afterAll, beforeAll, expect, it } from 'vitest';
import { resetDraining, startDraining } from '../src/platform/lifecycle.js';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/** ADR 0283: /metrics behind a monitoring token from the administration (environment wins); readiness while draining */
dbDescribe('Überwachung (ADR 0283)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: string;
  let ben: { cookie: string };
  const metrics = (token?: string) => app.request('/metrics', { headers: token ? { authorization: `Bearer ${token}` } : {} });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let ws: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
  });
  afterAll(() => {
    delete process.env.WERFT_METRICS_TOKEN;
    resetDraining();
  });

  it('ohne Zugang gibt es /metrics nicht; nur Instanz-Admins legen ihn an', async () => {
    expect((await metrics()).status).toBe(404);
    expect((await client(app, admin).get('/api/admin/monitoring')).data.origin).toBe('off');
    expect((await client(app, ben.cookie).post('/api/admin/monitoring/token', { opId: op() })).status).toBe(403);
  });

  it('Zugang liefert Kennzahlen ohne Namen; falscher Zugang 401; Erneuern macht den alten ungültig', async () => {
    const r = await client(app, admin).post('/api/admin/monitoring/token', { opId: op() });
    expect(r.data).toMatchObject({ origin: 'instance', secret: expect.stringMatching(/^wmon_/) });
    const token = r.data.secret as string;
    expect((await client(app, admin).get('/api/admin/monitoring')).data.secret).toBeUndefined();
    await client(app, admin).get('/api/me');
    const ok = await metrics(token);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toContain('text/plain');
    const text = await ok.text();
    for (const m of ['werft_build_info{version=', 'werft_db_up 1', 'werft_users 2', 'werft_http_requests_total{method="GET",route="api/me",status="2xx"}', 'werft_http_request_duration_seconds_bucket', 'werft_jobs{state="pending"}', 'werft_backup_state{state="unmonitored"} 1', 'werft_draining 0', 'werft_sign_ins_15m{result="ok"}']) expect(text).toContain(m);
    expect(text).not.toContain('@werft.test');
    expect((await metrics('wmon_falsch-falsch')).status).toBe(401);
    expect((await metrics()).status).toBe(401);
    const next = (await client(app, admin).post('/api/admin/monitoring/token', { opId: op() })).data.secret as string;
    expect((await metrics(token)).status).toBe(401);
    expect((await metrics(next)).status).toBe(200);
    expect((await client(app, admin).post('/api/admin/monitoring/off', { opId: op() })).data.origin).toBe('off');
    expect((await metrics(next)).status).toBe(404);
    const log = (await client(app, admin).get('/api/admin/audit')).data.items.filter((e: { action: string }) => e.action === 'instance.monitoring');
    expect(log).toHaveLength(3);
    expect(JSON.stringify(log)).not.toContain(next);
  });

  it('WERFT_METRICS_TOKEN hat Vorrang', async () => {
    process.env.WERFT_METRICS_TOKEN = 'fest-vom-hoster-123';
    expect((await client(app, admin).get('/api/admin/monitoring')).data.origin).toBe('server');
    expect((await metrics('fest-vom-hoster-123')).status).toBe(200);
    delete process.env.WERFT_METRICS_TOKEN;
  });

  it('beim Herunterfahren meldet der Prozess „nicht bereit“', async () => {
    expect((await app.request('/api/health/ready')).status).toBe(200);
    startDraining();
    const r = await app.request('/api/health/ready');
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ draining: true });
    expect((await app.request('/api/health/live')).status).toBe(200);
    resetDraining();
  });
});
