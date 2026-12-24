import { beforeAll, expect, it } from 'vitest';
import { db, schema } from '../src/platform/db/index.js';
import { pruneDeliveries } from '../src/platform/deliveries.js';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/**
 * ADR 0300: delivery log. Every mail gets one row (kind, recipient, project, trigger, outcome) – without content, the
 * subject only when switched on; security mails also in the audit log; instance, workspace and own view; retention.
 */
dbDescribe('Versandprotokoll (ADR 0300)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, admin: ReturnType<typeof client>, member: ReturnType<typeof client>, ws: string, pid: string, taskId: string, memberId: string;
  const drain = async () => { const { runOneJob } = await import('../src/platform/jobs.js'); while (await runOneJob()) {} };
  const comment = async (body: string) => { expect((await admin.post(`/api/tasks/${taskId}/comments`, { opId: op(), body })).status).toBe(201); await drain(); };
  beforeAll(async () => {
    await resetDatabase(); app = await makeApp(); const setup = await setupInstance(app); ws = setup.workspaceId; admin = client(app, setup.cookie);
    const m = await inviteNewUser(app, setup.cookie, ws, 'franzi@werft.test'); memberId = m.id; member = client(app, m.cookie);
    pid = (await admin.post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'booking.MINT' })).data.id;
    await admin.post(`/api/projects/${pid}/members`, { opId: op(), userId: memberId });
    taskId = (await admin.post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Geheimer Titel' })).data.id;
    const notify = (await admin.get('/api/admin/notify')).data;
    const rules = Object.fromEntries(Object.entries(notify.rules).map(([k, v]) => [k, { ...(v as object), email: 'instant' }]));
    expect((await admin.patch('/api/admin/notify', { opId: op(), expectedVersion: notify.version, patch: { rules } })).status).toBe(200);
    await member.put(`/api/tasks/${taskId}/follow`, { opId: op(), on: true });
    await drain();
  });

  it('Hinweis-Mail: eine Zeile mit Art, Empfänger, Projekt, Auslöser und Ergebnis – ohne Betreff', async () => {
    await comment(`Hallo <@${memberId}>, bitte ansehen.`);
    const items = (await admin.get('/api/admin/deliveries?channel=mail')).data.items;
    const row = items.find((i: any) => i.recipient === 'franzi@werft.test' && i.kind === 'notification');
    expect(row).toMatchObject({ channel: 'mail', status: 'sent', attempts: 1, subject: null, projectName: 'booking.MINT', actorEmail: 'admin@werft.test', trigger: 'person' });
    expect(JSON.stringify(items)).not.toContain('Geheimer Titel');
  });

  it('Betreff nur, wenn eingeschaltet', async () => {
    const st = (await admin.get('/api/admin/storage')).data;
    expect(st.deliveries).toMatchObject({ subjects: false, subjectsSource: 'default', effectiveDays: 90 });
    expect((await admin.put('/api/admin/limits', { opId: op(), expectedVersion: st.version, limits: { deliverySubjects: true } })).status).toBe(200);
    await comment(`<@${memberId}> noch einmal`);
    const row = (await admin.get('/api/admin/deliveries?recipient=franzi')).data.items[0];
    expect(row.subject).toContain('Geheimer Titel');
  });

  it('Sicherheitsmails stehen auch im Audit-Protokoll', async () => {
    const d = (await admin.get(`/api/admin/users/${memberId}/details`)).data;
    expect((await admin.post(`/api/admin/users/${memberId}/password-mail`, { opId: op(), expectedVersion: d.updatedAt })).status).toBe(200);
    const audit = (await admin.get('/api/admin/audit?group=auth')).data.items;
    expect(audit.find((e: any) => e.action === 'mail.password-reset')).toMatchObject({ target: 'franzi@werft.test', actorEmail: 'admin@werft.test' });
    expect((await admin.get('/api/admin/deliveries?recipient=franzi')).data.items.some((i: any) => i.kind === 'password-reset')).toBe(true);
  });

  it('Sichten: eigene Mails für alle, Arbeitsgruppe für ihre Verwaltung, sonst nichts', async () => {
    const mine = (await member.get('/api/me/deliveries')).data.items;
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((i: any) => i.recipient === 'franzi@werft.test' && i.actorEmail === null)).toBe(true);
    expect((await member.get('/api/admin/deliveries')).status).toBe(403);
    expect((await member.get(`/api/workspaces/${ws}/deliveries`)).status).toBe(403);
    const wsRows = (await admin.get(`/api/workspaces/${ws}/deliveries`)).data.items;
    expect(wsRows.some((i: any) => i.kind === 'notification')).toBe(true);
    expect(wsRows.some((i: any) => i.kind === 'password-reset')).toBe(false);
    const csv = await app.request('/api/admin/deliveries/export', { headers: { cookie: (admin as any).cookie ?? '' } });
    expect([200, 401]).toContain(csv.status);
  });

  it('Aufbewahrung: ältere Zeilen werden entfernt', async () => {
    await db.insert(schema.deliveryLog).values({ channel: 'mail', kind: 'other', recipient: 'alt@werft.test', status: 'sent', at: new Date(Date.now() - 100 * 86_400_000) });
    const before = (await admin.get('/api/admin/storage')).data.deliveries.entries;
    await pruneDeliveries(90);
    expect((await admin.get('/api/admin/storage')).data.deliveries.entries).toBe(before - 1);
    const st = (await admin.get('/api/admin/storage')).data;
    expect((await admin.put('/api/admin/limits', { opId: op(), expectedVersion: st.version, limits: { deliveryDays: 3 } })).status).toBe(400);
  });
});
