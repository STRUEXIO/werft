import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Req = { tools?: unknown[]; messages: { role: string; content: unknown; tool_calls?: unknown }[] };

/**
 * ADR 0319: AI assistant in chat – own activation (from / all / selected people), searches with the rights of
 * the person about all projects and workspaces, current project first; never guest projects, never workspaces
 * with switched off AI; receipts [n]; progression only for the person; relapse without tools.
 */
dbDescribe('AI assistant', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: string, ana: User, ben: User;
  let messe: string, website: string, geheim: string, gast: string, w1: string;
  let server: Server;
  const got: Req[] = [];
  let script: ((req: Req) => object)[] = [];
  const as = (u: User) => client(app, u.cookie);
  const say = (content: string) => ({ choices: [{ message: { content } }] });
  const call = (name: string, args: object) => ({ choices: [{ message: { content: null, tool_calls: [{ id: `c${got.length}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] });
  const toolResults = (r: Req) => r.messages.filter((m) => m.role === 'tool').map((m) => String(m.content));

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app);
    admin = s.cookie;
    w1 = s.workspaceId;
    ana = await inviteNewUser(app, admin, w1, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, w1, 'ben@werft.test');
    const task = async (pid: string, title: string, description?: string) => {
      const list = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists[0].id;
      const t = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title, listId: list })).data;
      if (description) await as(ana).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { description } });
      return t.id as string;
    };
    messe = (await as(ana).post(`/api/workspaces/${w1}/projects`, { opId: op(), name: 'Spielemesse' })).data.id;
    await task(messe, 'Messestand planen', 'Stand 14 in Halle 2');
    // Second workspace with its own project
    const { db, schema } = await import('../src/platform/db/index.js');
    const { and, eq } = await import('drizzle-orm');
    const space = async (name: string) => {
      const id = (await client(app, admin).post('/api/workspaces', { opId: op(), name })).data.workspace.id as string;
      await db.insert(schema.workspaceMember).values({ workspaceId: id, userId: ana.id, role: 'admin' });
      return id;
    };
    const w2 = await space('STRUEX');
    website = (await as(ana).post(`/api/workspaces/${w2}/projects`, { opId: op(), name: 'Website' })).data.id;
    await task(website, 'Messestand-Plakat gestalten');
    // Third workspace: AI by directive
    const w3 = await space('Privat');
    geheim = (await as(ana).post(`/api/workspaces/${w3}/projects`, { opId: op(), name: 'Geheim' })).data.id;
    await task(geheim, 'Messestand privat');
    const pol = (await as(ana).get(`/api/workspaces/${w3}/policies`)).data;
    expect((await as(ana).put(`/api/workspaces/${w3}/policies`, { opId: op(), expectedVersion: pol.version, policies: { ai: false } })).status).toBe(200);
    // Project in which Ana is only a guest
    gast = (await as(ben).post(`/api/workspaces/${w1}/projects`, { opId: op(), name: 'Bens Projekt' })).data.id;
    await as(ben).post(`/api/projects/${gast}/members`, { opId: op(), userId: ana.id });
    const list = (await as(ben).get(`/api/projects/${gast}/snapshot`)).data.lists[0].id;
    await as(ben).post(`/api/projects/${gast}/tasks`, { opId: op(), title: 'Messestand als Gast', listId: list });
    await db.update(schema.projectMember).set({ role: 'guest', guestAccess: 'comment', guestWhole: true }).where(and(eq(schema.projectMember.projectId, gast), eq(schema.projectMember.userId, ana.id)));

    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', async () => {
        const r = JSON.parse(body) as Req;
        got.push(r);
        const next = script.shift();
        const out = next ? await next(r) : say('OK');
        res.setHeader('content-type', 'application/json');
        if ('status' in out) {
          res.statusCode = (out as { status: number }).status;
          return res.end(JSON.stringify((out as unknown as { body: object }).body));
        }
        res.end(JSON.stringify(out));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
    expect((await client(app, admin).put('/api/admin/integrations/ai', { opId: op(), kind: 'openai', baseUrl: base, model: 'test-modell', apiKey: 'sk-x' })).status).toBe(200);
  });
  afterAll(() => server?.close());

  it('Unlock: off by default, then only selected people, then all; only instance admins', async () => {
    expect((await as(ana).get('/api/me')).data.assistant).toBeUndefined();
    expect((await as(ana).get('/api/assistant')).status).toBe(404);
    expect((await as(ana).put('/api/admin/assistant', { opId: op(), mode: 'all' })).status).toBe(403);
    expect((await client(app, admin).get('/api/admin/assistant')).data).toMatchObject({ mode: 'off', userIds: [] });
    const people = await client(app, admin).put('/api/admin/assistant', { opId: op(), mode: 'people', userIds: [ben.id, 'gibt-es-nicht'] });
    expect(people.data).toMatchObject({ mode: 'people', userIds: [ben.id] });
    expect(people.data.people.map((p: { id: string }) => p.id)).toEqual([ben.id]);
    expect((await as(ana).get('/api/assistant')).status).toBe(404);
    expect((await as(ben).get('/api/me')).data.assistant).toBe(true);
    expect((await as(ben).get('/api/assistant')).data).toMatchObject({ model: 'test-modell', items: [] });
    await client(app, admin).put('/api/admin/assistant', { opId: op(), mode: 'all' });
    expect((await as(ana).get('/api/me')).data.assistant).toBe(true);
  });

  it('searches for all workspaces with priority of the current project, never guest projects or workspaces without AI; evidence', async () => {
    got.length = 0;
    script = [() => call('search', { query: 'Messestand' }), () => call('open', { ref: 1 }), () => say('Die Aufgabe liegt im Projekt Spielemesse [1]; ein Plakat dazu gibt es in Website [2].')];
    const r = await as(ana).post('/api/assistant', { opId: op(), text: 'Wo hatten wir die Aufgabe Messestand angelegt?', projectId: messe });
    expect(r.status).toBe(200);
    const [search, open] = [toolResults(got[1]!)[0]!, toolResults(got[2]!)[1]!];
    const lines = search.split('\n');
    expect(lines[0]).toMatch(/^\[1\] Aufgabe .*„Messestand planen“ · Projekt Spielemesse .*aktuelles Projekt/);
    expect(search).toContain('Messestand-Plakat gestalten');
    expect(search).toContain('(STRUEX)');
    expect(search).not.toContain('privat');
    expect(search).not.toContain('als Gast');
    expect(open).toContain('Stand 14 in Halle 2');
    expect(got[0]!.tools).toHaveLength(4);
    expect(JSON.stringify(got[0]!.messages[0])).toContain('Spielemesse');
    const reply = r.data.items[1];
    expect(reply).toMatchObject({ role: 'assistant' });
    expect(reply.sources.map((s: { n: number; hit: { projectId: string }; workspaceName: string }) => [s.n, s.hit.projectId, s.workspaceName])).toEqual([[1, messe, 'Arbeitsgruppe'], [2, website, 'STRUEX']].map(([n, p, w]) => [n, p, w === 'Arbeitsgruppe' ? expect.any(String) : w]));
    // Process only for Ana – and as a conversation in the next request
    expect((await as(ana).get('/api/assistant')).data.items).toHaveLength(2);
    expect((await as(ben).get('/api/assistant')).data.items).toHaveLength(0);
    script = [() => say('Gern.')];
    await as(ana).post('/api/assistant', { opId: op(), text: 'Danke' });
    expect(got.at(-1)!.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    const logged = await db.select({ detail: schema.auditLog.detail }).from(schema.auditLog).where(eq(schema.auditLog.action, 'ai.assistant'));
    expect(logged.length).toBe(2);
    expect(JSON.stringify(logged)).not.toContain('Messestand');
    expect((await as(ana).del('/api/assistant', {})).data).toEqual({ cleared: true });
    expect((await as(ana).get('/api/assistant')).data.items).toHaveLength(0);
  });

  it('My week: own due tasks (also overdue), events, unanswered votes – by date, with receipts', async () => {
    const { addDays, todayIn } = await import('@werft/domain');
    const { config } = await import('../src/app/config.js');
    const today = todayIn(config.timeZone);
    const pr = (await as(ana).get(`/api/projects/${messe}`)).data;
    await as(ana).patch(`/api/projects/${messe}`, { opId: op(), expectedVersion: pr.version, patch: { tools: ['events', 'polls'] } });
    const mk = async (pid: string, title: string, due: string, mine = true) => {
      const list = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists[0].id;
      const t = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title, listId: list })).data;
      await as(ana).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { dueDate: due } });
      if (mine) await as(ana).patch(`/api/tasks/${t.id}/assignees`, { opId: op(), add: [ana.id], remove: [] });
    };
    await mk(messe, 'Flyer drucken', addDays(today, 2));
    await mk(website, 'Rechnung schreiben', addDays(today, -1));
    await mk(website, 'Später erledigen', addDays(today, 40));
    await mk(messe, 'Nicht meins', addDays(today, 1), false);
    await mk(geheim, 'Geheime Frist', addDays(today, 1));
    expect((await as(ana).post(`/api/projects/${messe}/events`, { opId: op(), id: randomUUID(), title: 'Aufbau Halle 2', when: { allDay: true, startDay: addDays(today, 1) } })).status).toBe(201);
    // ADR 0327: multi-day, since the day before yesterday and until tomorrow; an already completed missing
    expect((await as(ana).post(`/api/projects/${messe}/events`, { opId: op(), id: randomUUID(), title: 'Messe läuft', when: { allDay: true, startDay: addDays(today, -2), endDay: addDays(today, 1) } })).status).toBe(201);
    expect((await as(ana).post(`/api/projects/${messe}/events`, { opId: op(), id: randomUUID(), title: 'Vorbei', when: { allDay: true, startDay: addDays(today, -5), endDay: addDays(today, -1) } })).status).toBe(201);
    const poll = async (title: string) => {
      const ids = [randomUUID(), randomUUID()];
      const r = await as(ana).post(`/api/projects/${messe}/polls`, { opId: op(), id: randomUUID(), kind: 'dates', title, deadline: addDays(today, 3), options: ids.map((id, i) => ({ id, when: { allDay: true, startDay: addDays(today, 10 + i) } })) });
      expect(r.status).toBe(201);
      return { id: r.data.id as string, ids };
    };
    await poll('Termin Nachtreffen');
    const beantwortet = await poll('Schon beantwortet');
    expect((await as(ana).put(`/api/projects/${messe}/polls/${beantwortet.id}/vote`, { opId: op(), answers: { [beantwortet.ids[0]!]: 'yes' } })).status).toBe(200);

    got.length = 0;
    script = [() => call('my_week', { days: 7 }), () => say('Diese Woche: [1], [2] …')];
    const r = await as(ana).post('/api/assistant', { opId: op(), text: 'Was steht diese Woche bei mir an?', projectId: messe });
    expect(r.status).toBe(200);
    const week = toolResults(got[1]!)[0]!;
    const lines = week.split('\n').slice(1);
    expect(lines[0]).toMatch(/überfällig.*Rechnung schreiben.*Website \(STRUEX\)/);
    expect(week).toMatch(/Aufbau Halle 2/);
    expect(week).toMatch(new RegExp(`${today} · läuft seit ${addDays(today, -2)} bis ${addDays(today, 1)} · \\[\\d+\\] Termin „Messe läuft“`));
    expect(week).toMatch(/Flyer drucken.*du bist zuständig.*aktuelles Projekt/);
    expect(week).toMatch(/Abstimmung „Termin Nachtreffen“.*noch nicht geantwortet/);
    for (const no of ['Später erledigen', 'Nicht meins', 'Geheime Frist', 'Schon beantwortet', 'Vorbei']) expect(week).not.toContain(no);
    const days = lines.map((l) => l.slice(0, 10));
    expect([...days].sort()).toEqual(days);
    expect(r.data.items[1].sources.map((x: { n: number }) => x.n)).toEqual([1, 2]);
  });

  it('What is new: Changes of others in a project, own only on request; never from workspaces without AI', async () => {
    await as(ana).post(`/api/projects/${messe}/members`, { opId: op(), userId: ben.id });
    const list = (await as(ben).get(`/api/projects/${messe}/snapshot`)).data.lists[0].id;
    await as(ben).post(`/api/projects/${messe}/tasks`, { opId: op(), title: 'Catering bestellen', listId: list });
    got.length = 0;
    script = [() => call('whats_new', { project: 'hier' }), () => call('whats_new', { include_mine: true, days: 3 }), () => say('Ben hat [1] angelegt.')];
    const r = await as(ana).post('/api/assistant', { opId: op(), text: 'Was ist hier neu?', projectId: messe });
    expect(r.status).toBe(200);
    const [others, mine] = [toolResults(got[1]!)[0]!, toolResults(got[2]!)[1]!];
    expect(others).toMatch(/ben.*angelegt – Aufgabe \[\d+\] „Catering bestellen“ · Projekt Spielemesse/i);
    expect(others).not.toContain('Flyer drucken');
    expect(mine).toContain('Flyer drucken');
    expect(mine).toContain('Rechnung schreiben');
    expect(mine).not.toContain('Geheim');
    expect(r.data.items[1].sources[0].hit.title).toBe('Catering bestellen');
  });

  it('Relapse for models without tools: keywords, a search, answer from the hits', async () => {
    got.length = 0;
    script = [(r) => (r.tools ? { status: 400, body: { error: { message: 'tools is not supported for this model' } } } : say('?')), () => say('Messestand'), (r) => say(`Gefunden [1] – ${String(r.messages[1]!.content).includes('Messestand planen') ? 'ok' : 'leer'}`)];
    const r = await as(ana).post('/api/assistant', { opId: op(), text: 'Was gibt es zum Messestand?', projectId: messe });
    expect(r.status).toBe(200);
    expect(r.data.items[1].text).toBe('Gefunden [1] – ok');
    expect(r.data.items[1].sources).toHaveLength(1);
  });

  it.each(['revoke', 'replace', 'before-open'])('discards an in-flight answer after file access changes (%s)', async action => {
    const owner = as(ben);
    const project = (await owner.post(`/api/workspaces/${w1}/projects`, { opId: op(), name: 'File review' })).data;
    const root = '/api/projects/' + project.id;
    await owner.patch(root, { opId: op(), expectedVersion: project.version, patch: { tools: ['files'] } });
    await owner.post(root + '/members', { opId: op(), userId: ana.id });
    const file = (await owner.post(root + '/files/text', {
      opId: op(), name: 'Report.txt', folderId: null, content: 'OrchardEvidence private',
    })).data.file;
    const path = '/api/files/' + file.id;
    expect((await as(ana).get(path)).status).toBe(200);
    let status = 0;
    got.length = 0;
    script = [() => call('search', { query: 'OrchardEvidence', kind: 'file' }), async () => {
      status = action !== 'replace'
        ? (await owner.del(root + '/members/' + ana.id, { opId: op() })).status
        : (await owner.put(path + '/text', { opId: op(), expectedVersion: file.version, content: 'Replacement' })).status;
      return action === 'before-open' ? call('open', { ref: 1 }) : say('OutdatedAnswer');
    }];
    const response = await as(ana).post('/api/assistant', { opId: op(), text: 'Find the report', projectId: project.id });
    expect(status).toBe(action === 'replace' ? 201 : 200);
    expect(got).toHaveLength(2);
    expect(toolResults(got[1]!)[0]).toContain('Report.txt');
    expect(response.status).toBe(404);
    expect(JSON.stringify((await as(ana).get('/api/assistant')).data)).not.toContain('OutdatedAnswer');
  });
});
