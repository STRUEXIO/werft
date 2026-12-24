import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';
import { parseKey, plainDescription } from '../src/modules/jira/client.js';

type User = { cookie: string; id: string };

/**
 * F10 (ADR 0293): Jira – Anbindung in der Verwaltung (nur nach erfolgreichem Test gespeichert, Token nie zurück),
 * Verknüpfungen an Aufgaben mit Status aus Jira, Import eines Jira-Projekts mit verknüpften Aufgaben.
 */
dbDescribe('Jira (F10)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let admin: string;
  let ana: User;
  let ben: User;
  let pid: string;
  let list: string;
  let server: Server;
  let base = '';
  const auth: string[] = [];
  const as = (u: User) => client(app, u.cookie);
  const cfg = async () => (await import('../src/app/config.js')).config as { webhookAllowPrivate: boolean };
  const issue = (key: string, summary: string, status: string, cat: string, extra: Record<string, unknown> = {}) => ({ key, fields: { summary, status: { name: status, statusCategory: { key: cat } }, labels: [], ...extra } });
  const ISSUES = [
    issue('WEB-1', 'Startseite bauen', 'In Arbeit', 'indeterminate', { assignee: { name: 'ben', displayName: 'ben', emailAddress: 'ben@werft.test' }, duedate: '2026-12-20', priority: { name: 'High' }, labels: ['frontend'], description: 'Mit *Hero*' }),
    issue('WEB-2', 'Impressum', 'Zu erledigen', 'new', { labels: ['recht', 'frontend'] }),
    issue('WEB-3', 'Domain', 'Fertig', 'done'),
  ];

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Website' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    list = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists[0].id;
    server = createServer((req, res) => {
      auth.push(String(req.headers.authorization));
      const u = new URL(req.url!.replace(/^\/jira/, ''), 'http://x');
      const send = (code: number, body: unknown) => {
        res.statusCode = code;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(body));
      };
      if (req.headers.authorization !== 'Bearer pat-richtig-123') return send(401, {});
      if (u.pathname === '/rest/api/2/myself') return send(200, { name: 'werft' });
      const m = u.pathname.match(/^\/rest\/api\/2\/issue\/([A-Z]+-\d+)$/);
      if (m) {
        const i = ISSUES.find((x) => x.key === m[1]);
        return i ? send(200, i) : send(404, {});
      }
      if (u.pathname === '/rest/api/2/project/WEB') return send(200, { key: 'WEB', name: 'Website-Relaunch' });
      if (u.pathname === '/rest/api/2/search') {
        const jql = u.searchParams.get('jql') ?? '';
        const xs = jql.includes('statusCategory != Done') ? ISSUES.filter((i) => i.fields.status.statusCategory.key !== 'done') : ISSUES;
        return send(200, { issues: xs, total: xs.length });
      }
      send(404, {});
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}/jira`;
    (await cfg()).webhookAllowPrivate = true;
  });
  afterAll(async () => {
    server?.close();
    (await cfg()).webhookAllowPrivate = false;
  });

  it('Schlüssel und Beschreibungen lesen', () => {
    expect(parseKey('web-12')).toBe('WEB-12');
    expect(parseKey('https://firma.atlassian.net/browse/WEB-7?focus=1')).toBe('WEB-7');
    expect(parseKey('https://firma.atlassian.net/jira/software/projects/WEB/boards/1?selectedIssue=WEB-9')).toBe('WEB-9');
    expect(parseKey('kein schlüssel')).toBeNull();
    expect(plainDescription({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hallo' }] }, { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'eins' }] }] }] }] })).toBe('Hallo\n\n• eins');
  });

  it('Anbindung: nur Instanz-Admin, nur mit gültigem Zugang gespeichert, Token nie zurück', async () => {
    expect((await as(ana).get('/api/admin/integrations/jira')).status).toBe(403);
    expect((await as(ana).get(`/api/tasks/00000000-0000-4000-8000-000000000000/jira`)).status).toBe(404);
    const wrong = await client(app, admin).put('/api/admin/integrations/jira', { opId: op(), baseUrl: base, auth: 'bearer', token: 'pat-falsch-123' });
    expect(wrong.status).toBe(502);
    expect((await client(app, admin).get('/api/admin/integrations/jira')).data.configured).toBe(false);
    const ok = await client(app, admin).put('/api/admin/integrations/jira', { opId: op(), baseUrl: base + '/', auth: 'bearer', token: 'pat-richtig-123' });
    expect(ok.status).toBe(200);
    expect(ok.data).toMatchObject({ configured: true, baseUrl: base, auth: 'bearer', kind: 'server', hasToken: true });
    expect(JSON.stringify(ok.data)).not.toContain('pat-richtig');
  });

  it('Verknüpfung an der Aufgabe: Status aus Jira, nur wer bearbeiten darf, nicht für Gäste', async () => {
    const t = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Relaunch planen', listId: list })).data;
    expect((await as(ben).get(`/api/tasks/${t.id}/jira`)).data).toEqual({ enabled: true, canEdit: true, items: [] });
    expect((await as(ben).post(`/api/tasks/${t.id}/jira`, { opId: op(), key: 'quatsch' })).status).toBe(400);
    expect((await as(ben).post(`/api/tasks/${t.id}/jira`, { opId: op(), key: 'WEB-99' })).status).toBe(404);
    const r = await as(ben).post(`/api/tasks/${t.id}/jira`, { opId: op(), key: `${base}/browse/web-1` });
    expect(r.status).toBe(201);
    expect(r.data.items).toEqual([{ key: 'WEB-1', summary: 'Startseite bauen', status: 'In Arbeit', category: 'indeterminate', url: `${base}/browse/WEB-1`, fetchedAt: expect.any(String), stale: false }]);
    const g = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'kunde@extern.test', access: 'edit', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${g.data.acceptUrl.split('/').pop()}/accept`, { name: 'Kim', password: 'geheim-1234' });
    const { cookieFrom } = await import('./helpers.js');
    const gast = client(app, cookieFrom(acc.res));
    expect((await gast.get(`/api/tasks/${t.id}/jira`)).data).toEqual({ enabled: false, canEdit: false, items: [] });
    expect((await gast.post(`/api/tasks/${t.id}/jira`, { opId: op(), key: 'WEB-2' })).status).toBe(403);
    const rm = await as(ben).del(`/api/tasks/${t.id}/jira/WEB-1`, { opId: op() });
    expect(rm.data.items).toEqual([]);
  });

  it('Import: Vorschau, dann Aufgaben mit Status, Labels, Person nach Zuordnung und Verknüpfung', async () => {
    expect((await as(ben).get(`/api/projects/${pid}/jira-import?project=WEB`)).status).toBe(403);
    const pv = (await as(ana).get(`/api/projects/${pid}/jira-import?project=WEB`)).data;
    expect(pv).toMatchObject({ project: { key: 'WEB', name: 'Website-Relaunch' }, total: 2, labels: 2 });
    expect(pv.people).toEqual([{ key: 'ben', name: 'ben', email: 'ben@werft.test', count: 1, suggestedUserId: ben.id }]);
    const all = (await as(ana).get(`/api/projects/${pid}/jira-import?project=WEB&done=1`)).data;
    expect(all.total).toBe(3);
    const r = await as(ana).post(`/api/projects/${pid}/jira-import`, { opId: op(), projectKey: 'WEB', includeDone: true, memberMap: { ben: ben.id } });
    expect(r.status).toBe(201);
    expect(r.data).toMatchObject({ tasks: 3, linked: 3 });
    const snap = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data;
    const start = snap.tasks?.find?.((x: { title: string }) => x.title === 'Startseite bauen');
    const tasks = start ? snap.tasks : (await as(ana).get(`/api/projects/${pid}/tasks?state=open`)).data.items;
    const s = tasks.find((x: { title: string }) => x.title === 'Startseite bauen');
    expect(s).toMatchObject({ dueDate: '2026-12-20', priority: 1, assigneeIds: [ben.id] });
    expect(snap.statuses.some((x: { name: string }) => x.name === 'In Arbeit')).toBe(true);
    const links = (await as(ana).get(`/api/tasks/${s.id}/jira`)).data.items;
    expect(links[0].key).toBe('WEB-1');
    const done = (await as(ana).get(`/api/projects/${pid}/tasks?state=done`)).data.items;
    expect(done.map((x: { title: string }) => x.title)).toContain('Domain');
  });
});
