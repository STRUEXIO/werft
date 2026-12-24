import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Req = { tools?: unknown[]; messages: { role: string; content: unknown; tool_calls?: unknown }[] };

/**
 * ADR 0323: „@KI“ in Gruppen- und Direktchats – eigener Schalter (nur zusammen mit dem Assistenten), Antwort als
 * Nachricht im Chat mit Belegen, nur Inhalte, die alle Teilnehmenden sehen dürfen; Arbeitsgruppen mit KI aus bekommen
 * einen Hinweis; jede Frage wird nur einmal beantwortet.
 */
dbDescribe('KI im Gruppenchat', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: string, ana: User, ben: User, cara: User, w1: string;
  let team: string, direct: string;
  let server: Server;
  const got: Req[] = [];
  let script: ((req: Req) => object)[] = [];
  const as = (u: User) => client(app, u.cookie);
  const say = (content: string) => ({ choices: [{ message: { content } }] });
  const call = (name: string, args: object) => ({ choices: [{ message: { content: null, tool_calls: [{ id: `c${got.length}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] });
  const toolResults = (r: Req) => r.messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
  const settled = async () => {
    const { pendingAnswers } = await import('../src/modules/ai/chatMention.js');
    await Promise.all([...pendingAnswers]);
  };
  const send = async (u: User, cid: string, body: string, opId = op()) => (await as(u).post(`/api/messenger/${cid}/messages`, { opId, id: randomUUID(), body })).data;
  const chat = async (u: User, cid: string) => (await as(u).get(`/api/messenger/${cid}/messages`)).data.items as { id: string; body: string; bot?: string; askedBy?: string; replyTo: { id: string } | null; sources?: { n: number; hit: { title: string } }[] }[];

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app);
    admin = s.cookie;
    w1 = s.workspaceId;
    ana = await inviteNewUser(app, admin, w1, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, w1, 'ben@werft.test');
    cara = await inviteNewUser(app, admin, w1, 'cara@werft.test');
    const project = async (name: string, members: User[], task: string) => {
      const pid = (await as(ana).post(`/api/workspaces/${w1}/projects`, { opId: op(), name })).data.id as string;
      for (const m of members) await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: m.id });
      const list = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists[0].id;
      await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: task, listId: list });
      return pid;
    };
    await project('Spielemesse', [ben, cara], 'Messestand planen');
    await project('Vorstand', [ben], 'Messestand-Budget freigeben');
    team = (await as(ana).post('/api/messenger', { opId: op(), id: randomUUID(), workspaceId: w1, kind: 'group', name: 'Messeteam', userIds: [ben.id, cara.id] })).data.id;
    direct = (await as(ana).post('/api/messenger', { opId: op(), id: randomUUID(), workspaceId: w1, kind: 'direct', userIds: [ben.id] })).data.id;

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
  });
  afterAll(() => server?.close());

  it('erkennt @KI nur als eigenes Wort', async () => {
    const { MENTION } = await import('../src/modules/ai/chatMention.js');
    for (const yes of ['@KI wo ist das?', 'Frage an @ki: wann?', '(@AI) bitte', 'Hey @KI!']) expect(MENTION.test(yes)).toBe(true);
    for (const no of ['@KIosk', 'mail@KI.de', 'KI hilft', '@Kira']) expect(MENTION.test(no)).toBe(false);
  });

  it('standardmäßig aus – auch mit Assistent; der Schalter gilt nur, solange der Assistent an ist', async () => {
    await client(app, admin).put('/api/admin/assistant', { opId: op(), mode: 'all' });
    expect((await as(ana).get('/api/me')).data.assistantChat).toBeUndefined();
    got.length = 0;
    await send(ana, team, '@KI wo ist der Messestand?');
    await settled();
    expect(got).toHaveLength(0);
    expect((await chat(ana, team)).some((m) => m.bot)).toBe(false);
    expect((await client(app, admin).put('/api/admin/assistant', { opId: op(), mode: 'off', chat: true })).data.chat).toBe(false);
    const on = await client(app, admin).put('/api/admin/assistant', { opId: op(), mode: 'all', chat: true });
    expect(on.data).toMatchObject({ mode: 'all', chat: true });
    expect((await as(cara).get('/api/me')).data.assistantChat).toBe(true);
  });

  it('Gruppenchat: Antwort als Nachricht mit Belegen – nur was alle sehen dürfen; Verlauf als Kontext; einmal je Frage', async () => {
    await send(ben, team, 'Wir brauchen noch den Plan für die Halle.');
    got.length = 0;
    script = [() => call('search', { query: 'Messestand' }), () => say('Das steht in [1].')];
    const opId = op();
    const q = await send(ana, team, '@KI wo hatten wir den Messestand geplant?', opId);
    await settled();
    // gleiche Operation noch einmal: keine zweite Antwort
    await as(ana).post(`/api/messenger/${team}/messages`, { opId, id: q.id, body: q.body });
    await settled();
    const result = toolResults(got[1]!)[0]!;
    expect(result).toContain('Messestand planen');
    expect(result).not.toContain('Messestand-Budget'); // Cara ist nicht im Projekt Vorstand
    const system = String(got[0]!.messages[0]!.content);
    expect(system).toMatch(/Gruppenchat „Messeteam“/);
    expect(system).toMatch(/Gefragt hat ana/);
    expect(got[0]!.messages.some((m) => String(m.content).startsWith('ben: Wir brauchen noch den Plan'))).toBe(true);
    const items = await chat(cara, team);
    const bots = items.filter((m) => m.bot);
    expect(bots).toHaveLength(1);
    expect(bots[0]).toMatchObject({ bot: 'assistant', askedBy: ana.id, body: 'Das steht in [1].', replyTo: { id: q.id } });
    expect(bots[0]!.sources!.map((x) => x.hit.title)).toEqual(['Messestand planen']);
    // zählt für die anderen als ungelesen
    const inbox = (await as(cara).get('/api/messenger')).data;
    expect(inbox.conversations.find((c: { id: string }) => c.id === team).lastMessage.bot).toBe(true);
  });

  it('Direktchat: was beide sehen dürfen, also auch das gemeinsame Vorstandsprojekt', async () => {
    got.length = 0;
    script = [() => call('search', { query: 'Messestand' }), () => say('Siehe [1] und [2].')];
    await send(ben, direct, '@KI was gibt es zum Messestand?');
    await settled();
    const result = toolResults(got[1]!)[0]!;
    expect(result).toContain('Messestand planen');
    expect(result).toContain('Messestand-Budget freigeben');
    expect((await chat(ana, direct)).filter((m) => m.bot)[0]!.sources).toHaveLength(2);
  });

  it('Arbeitsgruppe mit KI aus: nur ein Hinweis, nichts geht an die KI', async () => {
    const pol = (await client(app, admin).get(`/api/workspaces/${w1}/policies`)).data;
    expect((await client(app, admin).put(`/api/workspaces/${w1}/policies`, { opId: op(), expectedVersion: pol.version, policies: { ai: false } })).status).toBe(200);
    got.length = 0;
    await send(ana, team, '@KI noch eine Frage');
    await settled();
    expect(got).toHaveLength(0);
    expect((await chat(ana, team)).at(-1)).toMatchObject({ bot: 'assistant', body: expect.stringMatching(/KI abgeschaltet/) });
  });
});
