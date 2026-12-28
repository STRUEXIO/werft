import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Package P23 “Email and Web Push Notifications”: settings per person, push to logged-in devices
 * (everything/important/off level), daily/weekly summary with unsubscribe, “Remember later”.
 */
dbDescribe('Notifications by email and push', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let pid: string;
  let taskId: string;
  const as = (u: User) => client(app, u.cookie);
  const drain = async () => {
    const { runOneJob } = await import('../src/platform/jobs.js');
    while (await runOneJob()) {
      /* All due */
    }
  };
  const pushes = async () => (await import('../src/modules/notifications/push.js')).sentPushes;
  const mails = async () => (await import('../src/platform/mail.js')).sentMails;
  const at = (h: number, dayOffset = 0) => {
    const d = new Date();
    d.setDate(d.getDate() + dayOffset);
    d.setHours(h, 0, 0, 0);
    return d;
  };
  const sub = (name: string) => ({ opId: op(), endpoint: `https://push.example/${name}`, keys: { p256dh: 'BPx1234567890abcdef', auth: 'auth1234' }, label: name });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommercamp' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    taskId = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Busse buchen' })).data.id;
  });

  it('Settings: daily/everything default, change with version, conflict', async () => {
    const p = (await as(ana).get('/api/me/notify')).data;
    expect(p).toMatchObject({ digest: 'daily', push: 'all', mailEnabled: true, devices: [], version: 0 });
    expect(p.vapidKey).toMatch(/^[A-Za-z0-9_-]{87}$/); // Uncompressed P-256 point
    const r = await as(ana).patch('/api/me/notify', { opId: op(), expectedVersion: 0, patch: { digest: 'weekly' } });
    expect(r.data).toMatchObject({ digest: 'weekly', push: 'all', version: 1 });
    expect((await as(ana).patch('/api/me/notify', { opId: op(), expectedVersion: 0, patch: { push: 'off' } })).status).toBe(409);
    await as(ana).patch('/api/me/notify', { opId: op(), expectedVersion: 1, patch: { digest: 'daily' } });
    // https endpoints only
    expect((await as(ana).post('/api/me/push', { ...sub('x'), endpoint: 'http://push.example/x' })).status).toBe(400);
  });

  it('Push: to all the person’s devices, only title (no comment text); levels “important” and “off”; already read → nothing', async () => {
    const d = (await as(ana).post('/api/me/push', sub('ana-handy'))).data;
    expect(d.devices.map((x: { label: string }) => x.label)).toEqual(['ana-handy']);
    expect(JSON.stringify(d)).not.toContain('push.example'); // Endpoint remains secret
    await as(ana).post('/api/me/push', sub('ana-laptop'));
    const sent = await pushes();
    sent.length = 0;
    const endpoint = sub('ana-handy').endpoint;
    expect((await as(ben).post('/api/me/push/test', { endpoint })).data.result).toBe('missing');
    expect((await as(ana).post('/api/me/push/test', { endpoint })).data.result).toBe('accepted');
    expect(sent.map(item => item.endpoint)).toEqual([endpoint]);
    expect(sent[0]!.message.tag).toBe('werft-test');
    sent.length = 0;
    await as(ben).post(`/api/tasks/${taskId}/comments`, { opId: op(), body: 'Geheimer Kommentartext' });
    await drain();
    expect(sent.map((s) => s.endpoint).sort()).toEqual(['https://push.example/ana-handy', 'https://push.example/ana-laptop']);
    expect(sent[0]!.message).toMatchObject({ title: 'ben hat kommentiert', body: '„Busse buchen“ · Sommercamp', url: `/p/${pid}?aufgabe=${taskId}` });
    expect(JSON.stringify(sent)).not.toContain('Geheimer');
    // only important: comment no, mention yes
    const v = (await as(ana).get('/api/me/notify')).data.version;
    await as(ana).patch('/api/me/notify', { opId: op(), expectedVersion: v, patch: { push: 'important' } });
    sent.length = 0;
    await as(ben).post(`/api/tasks/${taskId}/comments`, { opId: op(), body: 'Noch ein Kommentar' });
    await as(ben).post(`/api/tasks/${taskId}/comments`, { opId: op(), body: `Frage an <@${ana.id}>` });
    await drain();
    expect(sent.map((s) => s.message.title)).toEqual(['ben hat dich erwähnt', 'ben hat dich erwähnt']);
    // Read before the job ran → no push
    sent.length = 0;
    await as(ben).post(`/api/tasks/${taskId}/comments`, { opId: op(), body: `Nochmal <@${ana.id}>` });
    await as(ana).post('/api/notifications/read', { opId: op(), all: true });
    await drain();
    expect(sent).toHaveLength(0);
    // off
    await as(ana).patch('/api/me/notify', { opId: op(), expectedVersion: v + 1, patch: { push: 'off' } });
    await as(ben).post(`/api/tasks/${taskId}/comments`, { opId: op(), body: `Hallo <@${ana.id}>` });
    await drain();
    expect(sent).toHaveLength(0);
    await as(ana).patch('/api/me/notify', { opId: op(), expectedVersion: v + 2, patch: { push: 'all' } });
  });

  it('Devices: same endpoint changes owner (other account in the browser), only remove own', async () => {
    const b = (await as(ben).post('/api/me/push', sub('ana-laptop'))).data;
    expect(b.devices).toHaveLength(1);
    const a = (await as(ana).get('/api/me/notify')).data;
    expect(a.devices.map((x: { label: string }) => x.label)).toEqual(['ana-handy']);
    // Ben cannot remove Ana's device
    await as(ben).post('/api/me/push/remove', { opId: op(), id: a.devices[0].id });
    expect((await as(ana).get('/api/me/notify')).data.devices).toHaveLength(1);
    // Log-off: by end point
    expect((await as(ben).post('/api/me/push/remove', { opId: op(), endpoint: 'https://push.example/ana-laptop' })).data.devices).toHaveLength(0);
  });

  it('Summary: from 7 o\'clock once a day, only unread since the last, with unsubscribe', async () => {
    const { runDigests } = await import('../src/modules/notifications/personal.js');
    const sent = await mails();
    sent.length = 0;
    await as(ben).post(`/api/tasks/${taskId}/comments`, { opId: op(), body: 'Für die Zusammenfassung' });
    expect(await runDigests(at(6, 1))).toBe(0);
    // First run: the next time from 8 o’clock, whose day window contains the comment – regardless of the time
    // of the test run (previously the test failed before 8 o'clock in the morning)
    const now = new Date();
    const first = now.getHours() >= 8 && now.getHours() < 20 ? new Date(now.getTime() + 60_000) : now.getHours() < 8 ? at(8, 0) : at(8, 1);
    const later = (hours: number) => new Date(first.getTime() + hours * 3_600_000);
    expect(await runDigests(first)).toBe(1);
    await drain();
    const m = sent.find((x) => x.to === 'ana@werft.test')!;
    expect(m.subject).toMatch(/neue Hinweise|ein neuer Hinweis/);
    // ADR 0217: with excerpt of content
    expect(m.items!.map((i) => i.text).join('\n')).toContain('Sommercamp: ben hat kommentiert – „Busse buchen“: Für die Zusammenfassung');
    expect(m.button?.url).toMatch(/\/\?eingang=1$/);
    expect(m.unsubscribe).toMatch(/\/api\/benachrichtigungen\/abbestellen\?u=/);
    // Not again on the same day, nor again the next day without new
    expect(await runDigests(later(2))).toBe(0);
    expect(await runDigests(later(24))).toBe(0);
    // Ben has nothing unread → no mail
    expect(sent.some((x) => x.to === 'ben@werft.test')).toBe(false);

    // Unsubscribe: GET only shows the question, POST ordered off, false signature 404
    const url = new URL(m.unsubscribe!);
    const path = url.pathname + url.search;
    expect((await app.request(path)).status).toBe(200);
    expect((await as(ana).get('/api/me/notify')).data.digest).toBe('daily');
    expect((await app.request(path.replace(/s=[^&]+/, 's=falsch'), { method: 'POST' })).status).toBe(404);
    expect((await app.request(path, { method: 'POST' })).status).toBe(200);
    expect((await as(ana).get('/api/me/notify')).data.digest).toBe('off');
    await as(ben).post(`/api/tasks/${taskId}/comments`, { opId: op(), body: 'Danach' });
    expect(await runDigests(later(48))).toBe(0);
  });

  it('Weekly: Mondays (catched up after 8 days); daily from 7 a.m.', async () => {
    const { digestDue } = await import('../src/modules/notifications/personal.js');
    const monday = new Date(2026, 9, 26, 9);
    const tuesday = new Date(2026, 9, 27, 9);
    expect(digestDue('weekly', null, monday)).toBe(true);
    expect(digestDue('weekly', null, tuesday)).toBe(false);
    expect(digestDue('weekly', new Date(2026, 9, 26, 8), monday)).toBe(false);
    expect(digestDue('weekly', new Date(2026, 9, 17, 8), tuesday)).toBe(true); // Missed Monday
    expect(digestDue('daily', new Date(2026, 9, 26, 8), tuesday)).toBe(true);
    expect(digestDue('daily', null, new Date(2026, 9, 27, 6))).toBe(false);
    expect(digestDue('off', null, tuesday)).toBe(false);
  });

  it('Remember later: personal, displaceable, currently in the entrance and by push', async () => {
    expect((await as(ana).put(`/api/tasks/${taskId}/reminder`, { opId: op(), at: new Date(Date.now() - 3_600_000).toISOString() })).status).toBe(422);
    const later = new Date(Date.now() + 3_600_000).toISOString();
    const r = await as(ana).put(`/api/tasks/${taskId}/reminder`, { opId: op(), at: later });
    expect(r.data.reminder).toMatchObject({ taskId, remindAt: later });
    expect((await as(ana).get(`/api/tasks/${taskId}/reminder`)).data.reminder.remindAt).toBe(later);
    expect((await as(ben).get(`/api/tasks/${taskId}/reminder`)).data.reminder).toBeNull(); // Personal
    // Move it over to the same date
    const soon = new Date(Date.now() + 800).toISOString();
    await as(ana).put(`/api/tasks/${taskId}/reminder`, { opId: op(), at: soon });
    await drain();
    const sent = await pushes();
    sent.length = 0;
    await new Promise((res) => setTimeout(res, 1000));
    await drain();
    const items = (await as(ana).get('/api/notifications')).data.items;
    expect(items.filter((n: { kind: string }) => n.kind === 'reminder')).toHaveLength(1); // Only once, the old one is replaced
    expect(items[0]).toMatchObject({ kind: 'reminder', taskId, title: 'Busse buchen', actorId: null });
    expect(sent.map((s) => s.message.title)).toEqual(['Erinnerung']);
    expect((await as(ana).get(`/api/tasks/${taskId}/reminder`)).data.reminder).toBeNull();
    // Delete
    await as(ana).put(`/api/tasks/${taskId}/reminder`, { opId: op(), at: later });
    expect((await as(ana).put(`/api/tasks/${taskId}/reminder`, { opId: op(), at: null })).data.reminder).toBeNull();
  });

  it('Reminder: who no longer sees the task gets nothing; other users’ tasks 404', async () => {
    const fremd = await inviteNewUser(app, (await setupCookie()).cookie, ws, 'fremd@werft.test');
    expect((await as(fremd).put(`/api/tasks/${taskId}/reminder`, { opId: op(), at: new Date(Date.now() + 60_000).toISOString() })).status).toBe(404);
    await as(ben).put(`/api/tasks/${taskId}/reminder`, { opId: op(), at: new Date(Date.now() + 700).toISOString() });
    const members = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.members;
    const benM = members.find((m: { userId: string }) => m.userId === ben.id);
    await as(ana).del(`/api/projects/${pid}/members/${ben.id}`, { opId: op(), expectedVersion: benM.version });
    await new Promise((res) => setTimeout(res, 900));
    await drain();
    const { db, schema } = await import('../src/platform/db/index.js');
    const { and, eq } = await import('drizzle-orm');
    const rows = await db
      .select()
      .from(schema.notification)
      .where(and(eq(schema.notification.userId, ben.id), eq(schema.notification.kind, 'reminder')));
    expect(rows).toHaveLength(0);
  });

  async function setupCookie() {
    const { signIn } = await import('./helpers.js');
    return { cookie: await signIn(app, 'admin@werft.test') };
  }
});
