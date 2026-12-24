import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

vi.hoisted(() => {
  process.env.IMAP_HOST = 'imap.invalid';
  process.env.IMAP_USER = 'eingang';
  process.env.IMAP_PASSWORD = 'pw-geheim-4711';
  process.env.WERFT_INTAKE_ADDRESS = 'eingang@werft.test';
});

type User = { cookie: string; id: string };

/**
 * Betriebsansicht (ADR 0068): nur Instanz-Admins; Zähler, Zeiten, feste Gründe, Arbeitsgruppen und Absender-Domains –
 * nie Betreff, Adressen, Projekt- oder Regelnamen. Quarantäne verwerfen ist wiederholbar, Aufbewahrung begrenzt.
 */
dbDescribe('Betriebsansicht', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: string;
  let ana: User;
  let pid: string;
  const as = (cookie: string) => client(app, cookie);

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let ws: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    pid = (await as(ana.cookie).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Projekt Geheimname' })).data.id;
  });

  it('nur Instanz-Admins', async () => {
    expect((await as(ana.cookie).get('/api/admin/operations')).status).toBe(403);
    expect((await as(ana.cookie).post('/api/admin/operations/mail/poll', { opId: op() })).status).toBe(403);
    expect((await client(app).get('/api/admin/operations')).status).toBe(401);
  });

  it('zeigt Quarantäne, Regeln und Aufträge ohne Inhalte', async () => {
    const { ingestMail } = await import('../src/modules/intake/mail.js');
    const raw = ['From: Vera Vertraulich <vera@firma.test>', 'To: jemand@anders.test', 'Subject: Streng geheimer Betreff', 'Message-ID: <b1@firma.test>', 'Content-Type: text/plain; charset=utf-8', '', 'Inhalt'].join('\r\n');
    expect(await ingestMail(raw)).toBe('unrouted');

    const rule = await as(ana.cookie).post(`/api/projects/${pid}/automations`, { opId: op(), id: randomUUID(), recipe: 'A03', name: 'Regel Geheimname', params: { label: 'x', title: 'x', checklist: [] } });
    expect(rule.status).toBe(201);
    const { db, schema } = await import('../src/platform/db/index.js');
    const { automationRule, automationRun } = await import('../src/modules/automations/schema.js');
    await db.update(automationRule).set({ state: 'error', problem: 'Die Person, in deren Namen die Regel handelt, ist nicht mehr Projektleitung.' }).where(eq(automationRule.id, rule.data.id));
    const [r] = await db.select().from(automationRule).where(eq(automationRule.id, rule.data.id));
    await db.insert(automationRun).values({ workspaceId: r!.workspaceId, projectId: pid, ruleId: r!.id, ruleVersion: 1, runKey: `${r!.id}:1:x`, state: 'failed', reason: 'Bedingung „Geheimwort“', targetTitle: 'Aufgabe Geheimtitel' });
    await db.insert(schema.job).values({ kind: 'intake.reply', payload: {} as never, status: 'failed', lastError: 'Zustellung abgelehnt', finishedAt: new Date(), attempts: 6 });

    const res = await as(admin).get('/api/admin/operations');
    expect(res.status).toBe(200);
    const d = res.data;
    expect(d.mail).toMatchObject({ configured: true, server: 'imap.invalid:993 · INBOX', address: 'eingang@werft.test' });
    expect(d.quarantine.total).toBe(1);
    expect(d.quarantine.byReason).toEqual({ unrouted: 1, paused: 0, archived: 0, reply: 0, error: 0 });
    expect(d.quarantine.items[0]).toMatchObject({ reason: 'unrouted', senderDomain: 'firma.test', detail: null });
    expect(d.automations.rules).toEqual({ active: 0, paused: 0, error: 1 });
    expect(d.automations.runs.failed).toBe(1);
    expect(d.automations.errorRules[0]).toMatchObject({ recipe: 'A03', workspace: expect.any(String) });
    expect(d.automations.failedRuns[0]).toMatchObject({ recipe: 'A03', count: 1 });
    expect(d.jobs.failed[0]).toMatchObject({ kind: 'intake.reply', count: 1, lastError: 'Zustellung abgelehnt' });
    const text = JSON.stringify(d);
    for (const secret of ['Streng geheimer', 'vera@', 'Vertraulich', 'Geheimname', 'Geheimwort', 'Geheimtitel', 'pw-geheim', 'eingang']) {
      if (secret === 'eingang') expect(text).not.toMatch(/"user"/);
      else expect(text).not.toContain(secret);
    }
  });

  it('Sofort abrufen: Fehler wird gemeldet und festgehalten, ohne Zugangsdaten', async () => {
    const r = await as(admin).post('/api/admin/operations/mail/poll', { opId: op() });
    expect(r.status).toBe(200);
    expect(r.data.ok).toBe(false);
    expect(r.data.error).toBeTruthy();
    expect(JSON.stringify(r.data)).not.toContain('pw-geheim');
    const d = (await as(admin).get('/api/admin/operations')).data;
    expect(d.mail.lastPoll).toMatchObject({ ok: false });
    expect(d.mail.lastSuccessAt).toBeNull();
  });

  it('Quarantäne verwerfen ist wiederholbar; Aufbewahrung löscht Altes', async () => {
    const d = (await as(admin).get('/api/admin/operations')).data;
    const id = d.quarantine.items[0].id;
    const o = op();
    expect((await as(ana.cookie).del(`/api/admin/operations/quarantine/${id}`, { opId: o })).status).toBe(403);
    const first = await as(admin).del(`/api/admin/operations/quarantine/${id}`, { opId: o });
    expect(first.data).toEqual({ id, removed: true });
    expect((await as(admin).del(`/api/admin/operations/quarantine/${id}`, { opId: o })).data).toEqual({ id, removed: true });
    expect((await as(admin).get('/api/admin/operations')).data.quarantine.total).toBe(0);

    const { db } = await import('../src/platform/db/index.js');
    const { intakeQuarantine } = await import('../src/modules/intake/schema.js');
    const { purgeQuarantine } = await import('../src/modules/operations/service.js');
    await db.insert(intakeQuarantine).values([
      { mailId: '<alt@x.test>', reason: 'unrouted', createdAt: new Date(Date.now() - 40 * 86_400_000) },
      { mailId: '<neu@x.test>', reason: 'unrouted' },
    ]);
    expect(await purgeQuarantine(30)).toBe(1);
    expect((await db.select().from(intakeQuarantine)).map((q) => q.mailId)).toEqual(['<neu@x.test>']);
  });
});
