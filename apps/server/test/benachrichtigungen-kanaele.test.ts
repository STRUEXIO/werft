import { beforeAll, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

dbDescribe('Benachrichtigungskanäle und globale Vorgaben', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, admin: ReturnType<typeof client>, member: ReturnType<typeof client>, ws: string, pid: string, taskId: string, memberId: string;
  const drain = async () => { const { runOneJob } = await import('../src/platform/jobs.js'); while (await runOneJob()) {} };
  const patch = async (overrides: unknown) => member.patch('/api/me/notify', { opId: op(), expectedVersion: (await member.get('/api/me/notify')).data.version, patch: { overrides } });
  const mention = () => admin.post(`/api/tasks/${taskId}/comments`, { opId: op(), body: `Vertraulicher Inhalt <@${memberId}>` });
  beforeAll(async () => {
    await resetDatabase(); app = await makeApp(); const setup = await setupInstance(app); ws = setup.workspaceId; admin = client(app, setup.cookie);
    const m = await inviteNewUser(app, setup.cookie, ws, 'kanaele@werft.test'); memberId = m.id; member = client(app, m.cookie);
    pid = (await admin.post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Kanalprüfung' })).data.id;
    await admin.post(`/api/projects/${pid}/members`, { opId: op(), userId: memberId });
    taskId = (await admin.post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Sichtbarer Titel' })).data.id;
    await member.post('/api/me/push', { opId: op(), endpoint: 'https://push.example/kanal', keys: { p256dh: 'BPx1234567890abcdef', auth: 'auth1234' }, label: 'Testgerät' });
    await drain();
  });
  it('nur Instanz-Administration ändert Vorgaben; persönliche Abweichungen und Reset, Version und strikte Eingaben', async () => {
    const original = (await admin.get('/api/admin/notify')).data;
    expect((await member.get('/api/admin/notify')).status).toBe(403);
    const rules = { ...original.rules, mention: { inbox: false, email: 'instant', push: false } };
    const body = { opId: op(), expectedVersion: original.version, patch: { rules } };
    expect((await member.patch('/api/admin/notify', body)).status).toBe(403);
    expect((await admin.patch('/api/admin/notify', body)).status).toBe(200);
    expect((await member.get('/api/me/notify')).data.effective.mention).toEqual(rules.mention);
    expect((await patch({ mention: { push: true } })).data.effective.mention).toEqual({ ...rules.mention, push: true });
    expect((await patch({})).data.effective.mention).toEqual(rules.mention);
    expect((await admin.patch('/api/admin/notify', { ...body, opId: op() })).status).toBe(409);
    expect((await patch({ mention: { email: 'typo' } })).status).toBe(400);
    expect((await patch({ unknown: { inbox: true } })).status).toBe(400);
    expect((await patch({ mention: { secret: true } })).status).toBe(400);
  });
  it('Sofortmail ohne Glocke, ohne Kommentartext, idempotente Einreihung und kein zusätzlicher Digest', async () => {
    const { sentMails } = await import('../src/platform/mail.js'); const { sentPushes, queuePush } = await import('../src/modules/notifications/push.js');
    const { db, schema } = await import('../src/platform/db/index.js');
    sentMails.length = 0; sentPushes.length = 0;
    expect((await mention()).status).toBe(201);
    expect((await member.get('/api/notifications')).data.items).toHaveLength(0);
    await member.post('/api/notifications/read', { opId: op(), all: true });
    const [n] = await db.select().from(schema.notification).where(and(eq(schema.notification.userId, memberId), eq(schema.notification.kind, 'mention')));
    await db.transaction(tx => queuePush(tx, [n!.id], [memberId]));
    await drain();
    const mail = sentMails.filter(m => m.to === 'kanaele@werft.test');
    expect(mail).toHaveLength(1); expect(mail[0]!.button!.url).toContain(`/p/${pid}?aufgabe=${taskId}`);
    // ADR 0217: Sofortmails enthalten den vollen Inhalt (Erwähnung als Name, keine ID); Push bleibt ohne Text
    expect(mail[0]!.quote).toContain('Vertraulicher Inhalt @'); expect(mail[0]!.quote).not.toContain(memberId);
    expect(mail[0]!.brand).toMatchObject({ projectId: pid }); expect(sentPushes).toHaveLength(0);
    const { runDigests } = await import('../src/modules/notifications/personal.js');
    const at = new Date(); at.setDate(at.getDate() + 1); at.setHours(8); await runDigests(at); await drain();
    expect(sentMails.filter(m => m.to === 'kanaele@werft.test')).toHaveLength(1);
  });
  it('Push und Glocke unabhängig von E-Mail; persönliche Wahl übersteht Änderung der globalen Vorgabe', async () => {
    await patch({ mention: { inbox: true, email: 'off', push: true } });
    const g = (await admin.get('/api/admin/notify')).data;
    await admin.patch('/api/admin/notify', { opId: op(), expectedVersion: g.version, patch: { rules: { ...g.rules, mention: { inbox: false, email: 'digest', push: false } } } });
    expect((await member.get('/api/me/notify')).data.effective.mention).toEqual({ inbox: true, email: 'off', push: true });
    const { sentMails } = await import('../src/platform/mail.js'); const { sentPushes } = await import('../src/modules/notifications/push.js'); sentMails.length = 0; sentPushes.length = 0;
    await mention(); await drain();
    expect((await member.get('/api/notifications')).data.items).toHaveLength(1);
    expect(sentPushes).toHaveLength(1); expect(sentMails.filter(m => m.to === 'kanaele@werft.test')).toHaveLength(0);
  });
  it('nach Rechteentzug werden bereits eingereihte E-Mails und Push-Hinweise nicht zugestellt', async () => {
    await patch({ mention: { inbox: false, email: 'instant', push: true } });
    const { sentMails } = await import('../src/platform/mail.js'); const { sentPushes } = await import('../src/modules/notifications/push.js'); sentMails.length = 0; sentPushes.length = 0;
    await mention();
    const { runOneJob } = await import('../src/platform/jobs.js');
    await runOneJob(); // Sofortmail ist jetzt vorbereitet; die eigentliche Zustellung steht noch aus.
    const { db, schema } = await import('../src/platform/db/index.js');
    const prepared = await db.select().from(schema.notification).where(and(eq(schema.notification.userId, memberId), eq(schema.notification.kind, 'mention')));
    expect(prepared.filter(n => n.instantMailQueuedAt)).toHaveLength(2);
    const snap = (await admin.get(`/api/projects/${pid}/snapshot`)).data;
    const m = snap.members.find((x: { userId: string }) => x.userId === memberId);
    expect((await admin.del(`/api/projects/${pid}/members/${memberId}`, { opId: op(), expectedVersion: m.version })).status).toBe(200);
    await drain(); expect(sentPushes).toHaveLength(0); expect(sentMails.filter(m => m.to === 'kanaele@werft.test')).toHaveLength(0);
  });
  it('Migration erhält abgeschaltete E-Mails und die alte Push-Auswahl', async () => {
    const { readFile } = await import('node:fs/promises');
    const { db, schema } = await import('../src/platform/db/index.js');
    const { sql } = await import('drizzle-orm');
    await db.update(schema.notifyPref).set({ push: 'important', digest: 'off', overrides: {} }).where(eq(schema.notifyPref.userId, memberId));
    const migration = await readFile(new URL('../drizzle/0101_cute_stingray.sql', import.meta.url), 'utf8');
    await db.execute(sql.raw(migration.slice(migration.indexOf('UPDATE notify_pref'))));
    const prefs = (await member.get('/api/me/notify')).data;
    expect(prefs.effective.mention).toMatchObject({ email: 'off', push: true });
    expect(prefs.effective.comment).toMatchObject({ email: 'off', push: false });
    expect(prefs.effective.reminder.push).toBe(true);
  });
});
