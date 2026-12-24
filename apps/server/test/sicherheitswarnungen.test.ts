import { randomUUID } from 'node:crypto';
import { afterEach, beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/**
 * ADR 0302: security alerts. Many failed sign-ins, new tokens and admins, changed security settings and exports send
 * a mail to the instance admins and further recipients – each alert at most once per hour, recorded as `alert.sent`;
 * environment variables win.
 */
dbDescribe('Sicherheitswarnungen (ADR 0302)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, admin: ReturnType<typeof client>, ws: string, ben: { cookie: string; id: string };
  const drain = async () => { const { runOneJob } = await import('../src/platform/jobs.js'); while (await runOneJob()) {} };
  const alerts = async () => { await drain(); const { sentMails } = await import('../src/platform/mail.js'); return sentMails.filter((m) => m.log?.kind === 'security-alert'); };
  const reset = async () => { const { sentMails } = await import('../src/platform/mail.js'); sentMails.length = 0; };
  const failSignIn = (email: string) => app.request('/api/auth/sign-in/email', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.9' }, body: JSON.stringify({ email, password: 'falsch-falsch' }) });
  beforeAll(async () => {
    await resetDatabase(); app = await makeApp(); const s = await setupInstance(app); ws = s.workspaceId; admin = client(app, s.cookie);
    ben = await inviteNewUser(app, s.cookie, ws, 'ben@werft.test');
    await drain();
  });
  afterEach(() => { delete process.env.WERFT_SECURITY_ALERTS; delete process.env.WERFT_SECURITY_ALERT_TO; });

  it('Vorgabe: an, alle Ereignisse, an die Instanz-Admins; nur für Admins', async () => {
    const d = (await admin.get('/api/admin/security-alerts')).data;
    expect(d).toMatchObject({ enabledSource: 'default', settings: { enabled: true, failedThreshold: 10, extraRecipients: [] }, admins: ['admin@werft.test'] });
    expect(d.settings.events).toContain('failed-sign-ins');
    expect((await client(app, ben.cookie).get('/api/admin/security-alerts')).status).toBe(403);
  });

  it('viele Fehlanmeldungen: eine Warnung ab der Schwelle, danach eine Stunde Ruhe', async () => {
    await reset();
    for (let i = 0; i < 9; i++) await failSignIn('ben@werft.test');
    expect(await alerts()).toHaveLength(0);
    await failSignIn('ben@werft.test');
    const sent = await alerts();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'admin@werft.test' });
    expect(sent[0]!.subject).toContain('10 fehlgeschlagene Anmeldungen für ben@werft.test');
    expect(sent[0]!.facts?.some(([, v]) => v === '198.51.100.9')).toBe(true);
    for (let i = 0; i < 3; i++) await failSignIn('ben@werft.test');
    expect(await alerts()).toHaveLength(1);
    const audit = (await admin.get('/api/admin/audit')).data.items;
    expect(audit.filter((e: any) => e.action === 'alert.sent')).toHaveLength(1);
    expect((await admin.get('/api/admin/deliveries?recipient=admin@werft.test')).data.items.some((i: any) => i.kind === 'security-alert')).toBe(true);
  });

  it('neues API-Token und Admin-Rolle warnen; Einstellungen ändern warnt immer; abgewählte Ereignisse nicht', async () => {
    await reset();
    await admin.post('/api/me/tokens', { opId: op(), id: randomUUID(), name: 'SIEM', scope: 'read', expiresInDays: 30 });
    expect((await alerts()).map((m) => m.subject)).toEqual([expect.stringContaining('Neues API-Token')]);
    await reset();
    const m = (await admin.get(`/api/workspaces/${ws}/members`)).data.items.find((x: { userId: string }) => x.userId === ben.id);
    await admin.patch(`/api/workspaces/${ws}/members/${ben.id}`, { opId: op(), expectedVersion: m.version, patch: { role: 'admin' } });
    expect((await alerts()).map((x) => x.subject)).toEqual([expect.stringContaining('Admin-Rolle')]);
    await reset();
    const d = (await admin.get('/api/admin/security-alerts')).data;
    const saved = await admin.put('/api/admin/security-alerts', { opId: op(), expectedVersion: d.version, settings: { ...d.settings, events: d.settings.events.filter((e: string) => e !== 'bulk-export'), extraRecipients: ['security@firma.test'] } });
    expect(saved.status).toBe(200);
    const changed = await alerts();
    expect(changed.map((x) => x.to).sort()).toEqual(['admin@werft.test', 'security@firma.test']);
    expect(changed[0]!.subject).toContain('Einstellungen der Sicherheitswarnungen');
    await reset();
    expect((await admin.get('/api/admin/audit/export')).status).toBe(200);
    expect(await alerts()).toHaveLength(0);
  });

  it('Umgebungsvariablen gewinnen; Testwarnung geht sofort an alle', async () => {
    process.env.WERFT_SECURITY_ALERT_TO = 'soc@firma.test';
    await reset();
    expect((await admin.post('/api/admin/security-alerts/test', { opId: op() })).data.recipients).toBe(2);
    expect((await alerts()).map((x) => x.to).sort()).toEqual(['admin@werft.test', 'soc@firma.test']);
    process.env.WERFT_SECURITY_ALERTS = 'off';
    const d = (await admin.get('/api/admin/security-alerts')).data;
    expect(d).toMatchObject({ enabledSource: 'environment', recipientsSource: 'environment', settings: { enabled: false } });
    await reset();
    await admin.post('/api/me/tokens', { opId: op(), id: randomUUID(), name: 'Zwei', scope: 'read', expiresInDays: 30 });
    expect(await alerts()).toHaveLength(0);
  });
});
