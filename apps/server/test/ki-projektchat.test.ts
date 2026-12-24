import { createServer, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Req = { tools?: unknown[]; messages: { role: string; content: unknown; tool_calls?: unknown }[] };
type Msg = { id: string; body: string; actions?: { id: string; type: string; title?: string; state: string; ref?: { hit: { title: string } } }[]; bot?: string | null; askedBy?: string | null; questionId?: string | null; authorId: string | null; sources?: { hit: { title: string } }[] };

/**
 * ADR 0327: „@KI“ im Projektchat und in Themen – eigener Schalter; Antwort als KI-Nachricht bzw. KI-Antwort im Thema;
 * Verlauf als Zusammenhang; Suche nur im Projekt und nur, was alle Lesenden sehen; einmal je Frage; die fragende Person
 * darf die KI-Antwort entfernen.
 */
dbDescribe('KI im Projektchat und in Themen', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: string, ana: User, ben: User, gast: User, w1: string, pid: string, topic: string;
  let server: Server;
  const got: Req[] = [];
  let script: ((req: Req) => object)[] = [];
  const as = (u: User) => client(app, u.cookie);
  const say = (content: string) => ({ choices: [{ message: { content } }] });
  const call = (name: string, args: object) => ({ choices: [{ message: { content: null, tool_calls: [{ id: `c${got.length}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] });
  const toolResults = (r: Req) => r.messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
  const settled = async () => {
    const { pendingTalkAnswers } = await import('../src/modules/ai/talkMention.js');
    await Promise.all([...pendingTalkAnswers]);
  };
  const send = (u: User, body: string) => as(u).post(`/api/projects/${pid}/chat`, { opId: op(), id: randomUUID(), body });
  const chat = async (u: User) => (await as(u).get(`/api/projects/${pid}/chat`)).data.items as Msg[];
  const reply = (u: User, body: string) => as(u).post(`/api/topics/${topic}/posts`, { opId: op(), id: randomUUID(), body });
  const posts = async (u: User) => (await as(u).get(`/api/topics/${topic}`)).data.posts as Msg[];

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app);
    admin = s.cookie;
    w1 = s.workspaceId;
    ana = await inviteNewUser(app, admin, w1, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, w1, 'ben@werft.test');
    gast = await inviteNewUser(app, admin, w1, 'gast@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${w1}/projects`, { opId: op(), name: 'Spielemesse' })).data.id;
    for (const u of [ben, gast]) await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: u.id });
    const { db, schema } = await import('../src/platform/db/index.js');
    const { and, eq } = await import('drizzle-orm');
    await db.update(schema.projectMember).set({ role: 'guest', guestAccess: 'comment', guestWhole: true }).where(and(eq(schema.projectMember.projectId, pid), eq(schema.projectMember.userId, gast.id)));
    const list = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists[0].id;
    await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Messestand-Plakat', listId: list });
    const priv = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Für mich', private: true })).data.id;
    const privList = (await as(ana).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Merken', areaId: priv })).data.id;
    await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Messestand-Budget privat', listId: privList });
    topic = randomUUID();
    expect((await as(ben).post(`/api/projects/${pid}/topics`, { opId: op(), id: topic, title: 'Standbau', body: 'Wer baut am Freitag mit auf?' })).status).toBe(201);

    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const r = JSON.parse(body) as Req;
        got.push(r);
        const next = script.shift();
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(next ? next(r) : say('OK')));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
    expect((await client(app, admin).put('/api/admin/integrations/ai', { opId: op(), kind: 'openai', baseUrl: base, model: 'test-modell', apiKey: 'sk-x' })).status).toBe(200);
    await client(app, admin).put('/api/admin/assistant', { opId: op(), mode: 'all', comments: true });
  });
  afterAll(() => server?.close());

  it('standardmäßig aus; eigener Schalter neben Chats und Kommentaren', async () => {
    got.length = 0;
    expect((await send(ana, '<@ki> was gibt es Neues?')).status).toBe(201);
    await settled();
    expect(got).toHaveLength(0);
    const on = await client(app, admin).put('/api/admin/assistant', { opId: op(), mode: 'all', comments: true, talk: true });
    expect(on.data).toMatchObject({ talk: true, comments: true, chat: false });
    expect((await as(ana).get('/api/me')).data).toMatchObject({ assistantTalk: true });
  });

  it('Projektchat: Verlauf als Zusammenhang, nur was alle im Chat sehen, Antwort ohne Autor', async () => {
    await send(ben, 'Das Plakat ist beim Drucker.');
    got.length = 0;
    script = [() => call('search', { query: 'Messestand' }), () => say('Das Plakat ist beim Drucker [1].')];
    const q = (await send(ana, '@KI wie steht es ums Plakat?')).data;
    await settled();
    const system = String(got[0]!.messages[0]!.content);
    expect(system).toMatch(/Projektchat des Projekts „Spielemesse“/);
    expect(system).toMatch(/ben \(.+\): Das Plakat ist beim Drucker\./);
    const found = toolResults(got[1]!)[0]!;
    expect(found).toContain('Messestand-Plakat');
    expect(found).not.toContain('Messestand-Budget privat');
    const answer = (await chat(gast)).find((m) => m.bot)!;
    expect(answer).toMatchObject({ bot: 'assistant', authorId: null, askedBy: ana.id, questionId: q.id, body: 'Das Plakat ist beim Drucker [1].' });
    expect(answer.sources).toHaveLength(1);
    // Frage und KI-Antwort zählen für Ben als ungelesen (seine eigene Nachricht davor gilt als gelesen)
    expect((await as(ben).get(`/api/projects/${pid}/talk`)).data.chatUnread).toBe(2);
  });

  it('Thema: Thema und Antworten als Zusammenhang; Gäste rufen die KI nicht; Entfernen durch die Fragende', async () => {
    await reply(ben, 'Ich bringe den Akkuschrauber mit.');
    got.length = 0;
    script = [() => say('Ben hilft am Freitag, er bringt den Akkuschrauber mit.')];
    const q = (await reply(ana, '<@ki> fass bitte zusammen')).data;
    await settled();
    const system = String(got[0]!.messages[0]!.content);
    expect(system).toMatch(/Thema: „Standbau“/);
    expect(system).toMatch(/Wer baut am Freitag mit auf\?/);
    expect(system).toMatch(/ben \(\d{4}-\d{2}-\d{2}\): Ich bringe den Akkuschrauber mit\./);
    expect(String(got[0]!.messages.at(-1)!.content)).toBe('fass bitte zusammen');
    const answer = (await posts(ben)).find((p) => p.bot)!;
    expect(answer).toMatchObject({ authorId: null, askedBy: ana.id, questionId: q.id });

    got.length = 0;
    await reply(gast, '<@ki> und wer noch?');
    await settled();
    expect(got).toHaveLength(0);

    expect((await as(ben).del(`/api/talk-posts/${answer.id}`, { opId: op() })).status).toBe(403);
    expect((await as(ana).del(`/api/talk-posts/${answer.id}`, { opId: op() })).status).toBe(200);
    expect((await posts(ben)).some((p) => p.bot)).toBe(false);
  });
  it('Vorschläge mit Knopf (ADR 0328): im Thema Aufgabe, Termin, Notiz und Verknüpfung; im Chat ohne Verknüpfung; Gäste übernehmen nicht', async () => {
    const pr = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: pr.version, patch: { tools: ['events', 'docs'] } });
    got.length = 0;
    script = [
      () => call('search', { query: 'Plakat' }),
      () => call('propose', { actions: [{ type: 'task', title: 'Akkuschrauber laden', assignee: 'ben' }, { type: 'event', title: 'Aufbau', day: '2027-01-15', time: '09:00' }, { type: 'link', ref: 1 }, { type: 'subtask', title: 'geht hier nicht' }, { type: 'task', title: 'Gast soll', assignee: 'gast' }] }),
      () => say('Ich habe dir Vorschläge angelegt.'),
    ];
    await reply(ana, '<@ki> plane den Aufbau');
    await settled();
    const desc = JSON.stringify(got[0]!.tools);
    expect(desc).toContain('mit diesem Thema verknüpft');
    expect(desc).not.toContain('subtask =');
    const answer = (await posts(ana)).find((p) => p.bot)!;
    expect(answer.actions!.map((a) => a.type)).toEqual(['task', 'event', 'link']);
    expect(answer.actions![2]!.ref!.hit.title).toBe('Messestand-Plakat');
    const result = toolResults(got[2]!).at(-1)!;
    expect(result).toMatch(/subtask: hier nicht möglich/);
    expect(result).toMatch(/„gast“ ist kein Projektmitglied/);
    const a0 = answer.actions![0]!;
    expect((await as(gast).patch(`/api/talk-posts/${answer.id}/actions/${a0.id}`, { opId: op(), state: 'done' })).status).toBe(403);
    const done = await as(ben).patch(`/api/talk-posts/${answer.id}/actions/${a0.id}`, { opId: op(), state: 'done', result: [{ kind: 'task', id: randomUUID(), title: 'Akkuschrauber laden' }] });
    expect(done.status).toBe(200);
    expect(done.data.actions[0]).toMatchObject({ state: 'done', by: ben.id });
    expect((await as(ana).patch(`/api/talk-posts/${answer.id}/actions/${a0.id}`, { opId: op(), state: 'dismissed' })).status).toBe(422);

    got.length = 0;
    script = [() => call('propose', { actions: [{ type: 'note', title: 'Packliste', text: '- Schrauber\n- Kabel' }, { type: 'link', ref: 1 }] }), () => say('Notiz vorgeschlagen.')];
    await send(ana, '@KI mach eine Packliste');
    await settled();
    expect(JSON.stringify(got[0]!.tools)).not.toContain('link =');
    const msg = (await chat(ana)).filter((m) => m.bot).at(-1)!;
    expect(msg.actions!.map((a) => a.type)).toEqual(['note']);
    const d = await as(ana).patch(`/api/talk-messages/${msg.id}/actions/${msg.actions![0]!.id}`, { opId: op(), state: 'dismissed' });
    expect(d.data.actions[0].state).toBe('dismissed');
  });
});
