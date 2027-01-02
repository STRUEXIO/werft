import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';
import { isTeamsUrl } from '../src/modules/integrations/teams.js';

type User = { cookie: string; id: string };

/**
 * F10 (ADR 0290): Microsoft Teams – Messages to a channel via a team workflow. Teams addresses only,
 * tasks/dates only/shares, important moments (create, assign, complete, comment), with title, person and link;
 * never comment text; nothing from team or private areas.
 */
dbDescribe('Team Channel (F10)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let pid: string;
  let list: string;
  let server: Server;
  let adminCookie = '';
  let port = 0;
  const got: { body: string }[] = [];
  const as = (u: User) => client(app, u.cookie);
  const cfg = async () => (await import('../src/app/config.js')).config as { webhookAllowPrivate: boolean };
  const deliver = async () => (await import('../src/modules/integrations/webhooks.js')).deliverWebhooks();
  const TEAMS = 'https://prod-12.westeurope.logic.azure.com:443/workflows/abc/triggers/manual/paths/invoke?api-version=2016-06-01&sig=x';

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    adminCookie = admin;
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Relaunch' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    list = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists[0].id;
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        got.push({ body });
        res.statusCode = 202;
        res.end();
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as { port: number }).port;
  });
  afterAll(() => server?.close());

  it('Only addresses of teams workflows, only tasks, events and releases', async () => {
    expect(isTeamsUrl(TEAMS)).toBe(true);
    expect(isTeamsUrl('https://abc.environment.api.powerplatform.com/powerautomate/automations/direct/x')).toBe(true);
    expect(isTeamsUrl('https://evil.example.com/logic.azure.com')).toBe(false);
    expect(isTeamsUrl('http://prod-1.westeurope.logic.azure.com/x')).toBe(false);
    const bad = await as(ana).post(`/api/projects/${pid}/webhooks`, { opId: op(), id: randomUUID(), url: 'https://example.com/hook', groups: ['tasks'], format: 'teams' });
    expect(bad.status).toBe(422);
    const files = await as(ana).post(`/api/projects/${pid}/webhooks`, { opId: op(), id: randomUUID(), url: TEAMS, groups: ['files'], format: 'teams' });
    expect(files.status).toBe(422);
    expect((await as(ben).post(`/api/projects/${pid}/webhooks`, { opId: op(), id: randomUUID(), url: TEAMS, groups: ['tasks'], format: 'teams' })).status).toBe(403);
    const ok = await as(ana).post(`/api/projects/${pid}/webhooks`, { opId: op(), id: randomUUID(), url: TEAMS, groups: ['tasks', 'approvals'], format: 'teams' });
    expect(ok.status).toBe(201);
    expect(ok.data.secret).toBeNull();
    expect(ok.data.webhook).toMatchObject({ format: 'teams', groups: ['tasks', 'approvals'] });
  });

  it('Delivery: Card with title, person, responsible person and link – no intermediate statuses, no comment text', async () => {
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    // Test receiver instead of Microsoft (the address checker is tested above)
    (await cfg()).webhookAllowPrivate = true;
    await db.update(schema.projectWebhook).set({ url: `http://127.0.0.1:${port}/teams` }).where(eq(schema.projectWebhook.projectId, pid));
    const t = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Bühne *planen*', listId: list })).data;
    const v1 = (await as(ana).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { priority: 1 } })).data;
    await as(ana).patch(`/api/tasks/${t.id}/assignees`, { opId: op(), add: [ben.id], remove: [] });
    await as(ben).post(`/api/tasks/${t.id}/comments`, { opId: op(), id: randomUUID(), body: 'Geheimer Kommentartext' });
    const snap = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data;
    const done = snap.statuses.find((s: { category: string }) => s.category === 'done').id;
    const cur = (await as(ana).get(`/api/tasks/${t.id}`)).data;
    expect((await as(ben).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: cur.version ?? v1.version + 2, patch: { statusId: done } })).status).toBe(200);
    got.length = 0;
    await deliver();
    const texts = got.map((g) => JSON.parse(g.body).attachments[0].content.body[0].text as string);
    expect(texts[0]).toMatch(/hat die Aufgabe „Bühne \\\*planen\\\*“ angelegt/);
    expect(texts).toContain('ana hat „Bühne \\*planen\\*“ ben zugewiesen');
    expect(texts).toContain('ben hat „Bühne \\*planen\\*“ erledigt');
    expect(texts.some((x) => /kommentiert/.test(x))).toBe(true);
    // the priority change does not generate a message
    expect(texts.filter((x) => /angelegt/.test(x))).toHaveLength(1);
    expect(got.map((g) => g.body).join('')).not.toContain('Geheimer Kommentartext');
    const card = JSON.parse(got[0]!.body).attachments[0];
    expect(card.contentType).toBe('application/vnd.microsoft.card.adaptive');
    expect(card.content.actions[0].url).toContain(`/p/${pid}?aufgabe=${t.id}`);
    expect(card.content.body[1].text).toBe('Relaunch');
    // ADR 0300: each delivery in the shipping log – channel, type, only the host as recipient, trigger
    const logged = await db.select().from(schema.deliveryLog).where(eq(schema.deliveryLog.projectId, pid));
    expect(logged.filter((r) => r.channel === 'teams' && r.status === 'sent').length).toBe(got.length);
    expect(logged.every((r) => r.recipient === `127.0.0.1:${port}`)).toBe(true);
    expect(logged.some((r) => r.kind === 'task.changed:created' && r.trigger === 'person' && r.actorId === ana.id)).toBe(true);
  });

  it('Workspace channel: all projects automatically, pause in the project, disconnect removed', async () => {
    const ada = adminCookie;
    expect((await as(ana).put(`/api/workspaces/${ws}/teams-channel`, { opId: op(), url: TEAMS, groups: ['tasks'] })).status).toBe(403);
    const badWs = await client(app, ada).put(`/api/workspaces/${ws}/teams-channel`, { opId: op(), url: 'https://example.com/x', groups: ['tasks'] });
    expect(badWs.status, JSON.stringify(badWs.data)).toBe(422);
    const p2 = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Zweites' })).data.id;
    const on = await client(app, ada).put(`/api/workspaces/${ws}/teams-channel`, { opId: op(), url: TEAMS, groups: ['tasks', 'events'] });
    expect(on.data).toMatchObject({ host: 'prod-12.westeurope.logic.azure.com', groups: ['tasks', 'events'], projects: 2 });
    expect(JSON.stringify(on.data)).not.toContain('sig=');
    // New project comes in the next round
    const p3 = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Drittes' })).data.id;
    await deliver();
    expect((await client(app, ada).get(`/api/workspaces/${ws}/teams-channel`)).data.projects).toBe(3);
    const mine = (await as(ana).get(`/api/projects/${p3}/webhooks`)).data.items;
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ managed: true, format: 'teams', url: 'https://prod-12.westeurope.logic.azure.com/…' });
    expect((await as(ana).post(`/api/webhooks/${mine[0].id}/remove`, { opId: op() })).status).toBe(403);
    expect((await as(ana).patch(`/api/webhooks/${mine[0].id}`, { opId: op(), expectedVersion: mine[0].version, patch: { groups: ['tasks'] } })).status).toBe(403);
    expect((await as(ana).patch(`/api/webhooks/${mine[0].id}`, { opId: op(), expectedVersion: mine[0].version, patch: { active: false } })).status).toBe(200);
    // Change species without a new address: all projects follow, pause remains
    const ch = await client(app, ada).put(`/api/workspaces/${ws}/teams-channel`, { opId: op(), groups: ['tasks'] });
    expect(ch.data).toMatchObject({ groups: ['tasks'], paused: 1 });
    expect((await as(ana).get(`/api/projects/${p2}/webhooks`)).data.items[0].groups).toEqual(['tasks']);
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    const subscription = async () => (await db.select().from(schema.projectWebhook).where(eq(schema.projectWebhook.id, mine[0].id)))[0]!;
    const original = await subscription();
    expect((await as(ana).post(`/api/projects/${p3}/tasks`, { opId: op(), title: 'Before channel change' })).status).toBe(201);
    const change = await client(app, ada).put(`/api/workspaces/${ws}/teams-channel`, { opId: op(), url: TEAMS.replace('/abc/', '/replacement/'), groups: ['tasks'] });
    expect(change.status).toBe(200);
    const updated = await subscription();
    expect(updated.cursor).toBeGreaterThan(original.cursor);
    expect(updated).toMatchObject({ active: false, lastDeliveryAt: null, deliveries: [] });
    const off = await client(app, ada).put(`/api/workspaces/${ws}/teams-channel`, { opId: op(), groups: ['tasks'], off: true });
    expect(off.data).toMatchObject({ host: null, projects: 0 });
    expect((await as(ana).get(`/api/projects/${p2}/webhooks`)).data.items).toHaveLength(0);
    // Remaining own channels of projects
    expect((await as(ana).get(`/api/projects/${pid}/webhooks`)).data.items.length).toBeGreaterThan(0);
  });

  it('Google Chat: only area webhooks, card without markdown', async () => {
    const { isGoogleChatUrl } = await import('../src/modules/integrations/teams.js');
    const G = 'https://chat.googleapis.com/v1/spaces/AAAA1234/messages?key=k&token=t';
    expect(isGoogleChatUrl(G)).toBe(true);
    expect(isGoogleChatUrl('https://chat.googleapis.com/v1/spaces/AAAA/members')).toBe(false);
    expect((await as(ana).post(`/api/projects/${pid}/webhooks`, { opId: op(), id: randomUUID(), url: TEAMS, groups: ['tasks'], format: 'gchat' })).status).toBe(422);
    const r = await as(ana).post(`/api/projects/${pid}/webhooks`, { opId: op(), id: randomUUID(), url: G, groups: ['tasks'], format: 'gchat' });
    expect(r.status).toBe(201);
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    (await cfg()).webhookAllowPrivate = true;
    await db.update(schema.projectWebhook).set({ url: `http://127.0.0.1:${port}/gchat` }).where(eq(schema.projectWebhook.id, r.data.webhook.id));
    await db.update(schema.projectWebhook).set({ active: false }).where(eq(schema.projectWebhook.format, 'teams'));
    got.length = 0;
    await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Plakat *drucken*', listId: list });
    await deliver();
    const m = JSON.parse(got[0]!.body);
    expect(m.cardsV2[0].card.header).toEqual({ title: 'ana hat die Aufgabe „Plakat *drucken*“ angelegt', subtitle: 'Relaunch' });
    expect(m.cardsV2[0].card.sections[0].widgets[0].buttonList.buttons[0].onClick.openLink.url).toContain(`/p/${pid}?aufgabe=`);
    await db.update(schema.projectWebhook).set({ active: true }).where(eq(schema.projectWebhook.format, 'teams'));
    await db.delete(schema.projectWebhook).where(eq(schema.projectWebhook.id, r.data.webhook.id));
  });

  it('Slack: hooks.slack.com only, blocks without mrkdwn', async () => {
    const { isSlackUrl, teamsMessage } = await import('../src/modules/integrations/teams.js');
    expect(isSlackUrl('https://hooks.slack.com/services/T1/B2/abc')).toBe(true);
    expect(isSlackUrl('https://hooks.slack.com.evil.io/services/x')).toBe(false);
    expect((await as(ana).post(`/api/projects/${pid}/webhooks`, { opId: op(), id: randomUUID(), url: TEAMS, groups: ['tasks'], format: 'slack' })).status).toBe(422);
    expect((await as(ana).post(`/api/projects/${pid}/webhooks`, { opId: op(), id: randomUUID(), url: 'https://hooks.slack.com/services/T1/B2/abc', groups: ['tasks'], format: 'slack' })).status).toBe(201);
    const m = teamsMessage({ type: 'task.changed', entityId: 't', meta: { action: 'completed', taskId: 't', title: '<!channel> *fett*' }, actorName: 'Ana', projectId: pid, projectName: 'Relaunch', added: [] }, 'de', 'slack') as { blocks: { type: string; text?: { type: string; text: string } }[] };
    expect(m.blocks[0]!.text).toEqual({ type: 'plain_text', text: 'Ana hat „<!channel> *fett*“ erledigt', emoji: false });
    expect(m.blocks.map((b) => b.type)).toEqual(['section', 'context', 'actions']);
  });

  it('never returns the Google client secret in admin responses', async () => {
    expect((await as(ana).get('/api/admin/integrations/google')).status).toBe(403);
    const ada = client(app, adminCookie);
    expect((await ada.put('/api/admin/integrations/google', { opId: op(), clientId: 'falsch', clientSecret: 'geheim-12345' })).status).toBe(400);
    const r = await ada.put('/api/admin/integrations/google', { opId: op(), clientId: '1234-abc.apps.googleusercontent.com', clientSecret: 'GOCSPX-geheim' });
    expect(r.data).toMatchObject({ provider: 'google', origin: 'instance', clientId: '1234-abc.apps.googleusercontent.com', tenant: null, hasSecret: true, keyReady: true });
    expect(JSON.stringify(r.data)).not.toContain('GOCSPX');
    const { googleApp } = await import('../src/platform/oauthApps.js');
    expect(googleApp()).toMatchObject({ clientId: '1234-abc.apps.googleusercontent.com', clientSecret: 'GOCSPX-geheim', origin: 'instance' });
    expect((await ada.del('/api/admin/integrations/google', { opId: op() })).data.origin).toBeNull();
    expect(googleApp()).toBeNull();
  });

  it('nothing from team areas; testing sends a connection card', async () => {
    const a = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Vorstand' })).data;
    expect((await as(ana).patch(`/api/areas/${a.id}`, { opId: op(), expectedVersion: a.version, patch: { visibility: 'team' } })).status).toBe(200);
    const lt = (await as(ana).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Intern', areaId: a.id })).data.id;
    got.length = 0;
    expect((await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Vertraulich', listId: lt })).status).toBe(201);
    await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Offen für alle', listId: list });
    await deliver();
    const all = got.map((g) => g.body).join('');
    expect(all).not.toContain('Vertraulich');
    expect(all).toContain('Offen für alle');
    const hook = (await as(ana).get(`/api/projects/${pid}/webhooks`)).data.items[0];
    got.length = 0;
    const r = await as(ana).post(`/api/webhooks/${hook.id}/test`, {});
    expect(r.data.ok).toBe(true);
    expect(JSON.parse(got[0]!.body).attachments[0].content.body[0].text).toBe('Werft ist mit diesem Kanal verbunden.');
    (await cfg()).webhookAllowPrivate = false;
  });
});
