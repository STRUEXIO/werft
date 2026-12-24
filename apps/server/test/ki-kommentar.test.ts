import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Req = { tools?: unknown[]; messages: { role: string; content: unknown; tool_calls?: unknown }[] };

/**
 * ADR 0324: „@KI“ in Aufgabenkommentaren – eigener Schalter, Antwort als KI-Kommentar im selben Verlauf mit Belegen;
 * nur das Projekt der Aufgabe, nur was alle Lesenden der Aufgabe sehen dürfen (private Bereiche bleiben außen vor);
 * die Aufgabe selbst und der Verlauf gehen als Zusammenhang mit; Gäste können die KI nicht rufen; einmal je Frage.
 */
dbDescribe('KI in Kommentaren', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: string, ana: User, ben: User, gast: User, w1: string, pid: string, task: string;
  let server: Server;
  const got: Req[] = [];
  let script: ((req: Req) => object)[] = [];
  const as = (u: User) => client(app, u.cookie);
  const say = (content: string) => ({ choices: [{ message: { content } }] });
  const call = (name: string, args: object) => ({ choices: [{ message: { content: null, tool_calls: [{ id: `c${got.length}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] });
  const toolResults = (r: Req) => r.messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
  const settled = async () => {
    const { pendingCommentAnswers } = await import('../src/modules/ai/commentMention.js');
    await Promise.all([...pendingCommentAnswers]);
  };
  const comment = async (u: User, body: string) => (await as(u).post(`/api/tasks/${task}/comments`, { opId: op(), body }));
  const thread = async (u: User) => (await as(u).get(`/api/tasks/${task}/comments`)).data.items as { id: string; body: string; bot?: string; askedBy?: string; questionId?: string; authorId: string | null; sources?: { hit: { title: string } }[] }[];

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
    const t = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Messestand planen', listId: list })).data;
    task = t.id;
    await as(ana).patch(`/api/tasks/${task}`, { opId: op(), expectedVersion: t.version, patch: { description: 'Stand 14 in Halle 2, Strom fehlt noch.' } });
    await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Strom bestellen', parentId: task });
    await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Messestand-Plakat', listId: list });
    // privater Bereich von Ana: Ben und der Gast sehen ihn nicht
    const priv = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Für mich', private: true })).data.id;
    const privList = (await as(ana).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Merken', areaId: priv })).data.id;
    await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Messestand-Budget privat', listId: privList });
    // anderes Projekt nur mit Ana
    const other = (await as(ana).post(`/api/workspaces/${w1}/projects`, { opId: op(), name: 'Vorstand' })).data.id;
    const ol = (await as(ana).get(`/api/projects/${other}/snapshot`)).data.lists[0].id;
    await as(ana).post(`/api/projects/${other}/tasks`, { opId: op(), title: 'Messestand im Vorstand', listId: ol });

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
    await client(app, admin).put('/api/admin/assistant', { opId: op(), mode: 'all' });
  });
  afterAll(() => server?.close());

  it('standardmäßig aus; der Schalter ist eigenständig neben dem Chat', async () => {
    got.length = 0;
    expect((await comment(ana, '<@ki> was fehlt noch?')).status).toBe(201);
    await settled();
    expect(got).toHaveLength(0);
    const on = await client(app, admin).put('/api/admin/assistant', { opId: op(), mode: 'all', comments: true });
    expect(on.data).toMatchObject({ comments: true, chat: false });
    expect((await as(ana).get('/api/me')).data).toMatchObject({ assistantComments: true });
    expect((await as(ana).get('/api/me')).data.assistantChat).toBeUndefined();
  });

  it('antwortet als KI-Kommentar: Aufgabe und Verlauf als Zusammenhang, Suche nur im Projekt und nur, was alle Lesenden sehen', async () => {
    await comment(ben, 'Ich kümmere mich um den Strom.');
    got.length = 0;
    script = [() => call('search', { query: 'Messestand' }), () => say('Offen ist noch der Strom; siehe auch [1].')];
    const q = (await comment(ana, '<@ki> was fehlt noch für den Messestand?')).data;
    await settled();
    const system = String(got[0]!.messages[0]!.content);
    expect(system).toMatch(/Aufgabe .*„Messestand planen“ im Projekt „Spielemesse“/);
    expect(system).toMatch(/Beschreibung: Stand 14 in Halle 2, Strom fehlt noch\./);
    expect(system).toMatch(/Unteraufgaben: \[ \] Strom bestellen/);
    expect(system).toMatch(/ben \(\d{4}-\d{2}-\d{2}\): Ich kümmere mich um den Strom\./);
    expect(String(got[0]!.messages.at(-1)!.content)).toBe('was fehlt noch für den Messestand?');
    const found = toolResults(got[1]!)[0]!;
    expect(found).toContain('Messestand-Plakat');
    expect(found).not.toContain('Messestand-Budget privat'); // privater Bereich: Ben und der Gast sehen ihn nicht
    expect(found).not.toContain('Messestand im Vorstand'); // anderes Projekt
    const answer = (await thread(gast)).find((c) => c.bot)!;
    expect(answer).toMatchObject({ bot: 'assistant', authorId: null, askedBy: ana.id, questionId: q.id, body: 'Offen ist noch der Strom; siehe auch [1].' });
    expect(answer.sources!.map((x) => x.hit.title)).toEqual([found.split('\n')[0]!.match(/„(.+?)“/)![1]]);
    const { db, schema } = await import('../src/platform/db/index.js');
    const { and, eq } = await import('drizzle-orm');
    const notes = await db.select().from(schema.notification).where(and(eq(schema.notification.userId, ana.id), eq(schema.notification.taskId, task), eq(schema.notification.kind, 'comment')));
    expect(notes.filter((n) => n.excerpt?.startsWith('KI-Assistent:'))).toHaveLength(1);
  });

  it('Vorschläge mit Knopf: geprüft gegen das Projekt (Werkzeuge, Mitglieder, Datum, Treffer); übernehmen oder verwerfen wird festgehalten', async () => {
    const pol = (await client(app, admin).get(`/api/workspaces/${w1}/policies`)).data;
    await client(app, admin).put(`/api/workspaces/${w1}/policies`, { opId: op(), expectedVersion: pol.version, policies: { ai: true } });
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['events'] } });
    got.length = 0;
    script = [
      () => call('search', { query: 'Plakat' }),
      () => call('propose', { actions: [
        { type: 'subtask', title: 'Strom beim Veranstalter bestellen', due: '2027-02-01', assignee: 'ben' },
        { type: 'checklist', items: ['Verlängerungskabel', 'Mehrfachstecker'] },
        { type: 'event', title: 'Aufbau', day: '2027-02-10', time: '08:30', minutes: 240 },
        { type: 'note', title: 'Packliste', text: 'Bitte mitbringen:\n- Kabel' },
        { type: 'assign', assignee: 'gast' },
        { type: 'due', due: '2027-02-31' },
        { type: 'link', ref: 1 },
      ] }),
      () => say('Ich habe dir einige Schritte vorgeschlagen.'),
    ];
    await comment(ana, '<@ki> plane bitte die nächsten Schritte');
    await settled();
    const back = toolResults(got[2]!).at(-1)!;
    expect(back).toMatch(/Gespeichert als Vorschläge mit Knopf: subtask „Strom beim Veranstalter bestellen“, checklist, event „Aufbau“, link/);
    expect(back).toMatch(/note: hier nicht möglich/); // Notizen sind im Projekt nicht eingeschaltet
    expect(back).toMatch(/„gast“ ist kein Projektmitglied/); // Gäste werden nicht vorgeschlagen
    expect(back).toMatch(/Datum „2027-02-31“ ungültig/);
    const answer = (await thread(ben)).at(-1)! as unknown as { id: string; actions: { id: string; type: string; state: string; assigneeId?: string; items?: string[]; time?: string; minutes?: number; ref?: { hit: { title: string } } }[] };
    expect(answer.actions.map((a) => a.type)).toEqual(['subtask', 'checklist', 'event', 'link']);
    expect(answer.actions[0]).toMatchObject({ assigneeId: ben.id, state: 'open' });
    expect(answer.actions[2]).toMatchObject({ time: '08:30', minutes: 240 });
    expect(answer.actions[3]!.ref!.hit.title).toBe('Messestand-Plakat');
    // übernehmen (durch Ben) und verwerfen; Gäste dürfen nicht; zweimal geht nicht
    const sub = (await as(ben).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Strom beim Veranstalter bestellen', parentId: task })).data;
    const done = await as(ben).patch(`/api/comments/${answer.id}/actions/${answer.actions[0]!.id}`, { opId: op(), state: 'done', result: [{ kind: 'task', id: sub.id, title: sub.title }] });
    expect(done.status).toBe(200);
    expect(done.data.actions[0]).toMatchObject({ state: 'done', by: ben.id, result: [{ kind: 'task', id: sub.id }] });
    expect((await as(gast).patch(`/api/comments/${answer.id}/actions/${answer.actions[1]!.id}`, { opId: op(), state: 'dismissed' })).status).toBe(403);
    expect((await as(ana).patch(`/api/comments/${answer.id}/actions/${answer.actions[1]!.id}`, { opId: op(), state: 'dismissed' })).data.actions[1].state).toBe('dismissed');
    expect((await as(ana).patch(`/api/comments/${answer.id}/actions/${answer.actions[0]!.id}`, { opId: op(), state: 'dismissed' })).status).toBe(422);
  });

  it('Notiz mit Text anlegen (für übernommene Vorschläge)', async () => {
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['events', 'docs'] } });
    const page = await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Packliste', text: 'Bitte mitbringen:\n\n- Kabel\n- Stecker' });
    expect(page.status).toBe(201);
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    const [c] = await db.select().from(schema.docContent).where(eq(schema.docContent.pageId, page.data.id));
    expect(c!.text).toMatch(/Bitte mitbringen:[\s\S]*Kabel[\s\S]*Stecker/);
  });

  it('ADR 0329: liest Verknüpftes mit – Notiz und Datei mit Text, Anhang, Geschwister-Aufgaben; Privates nicht', async () => {
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['events', 'docs', 'files'] } });
    const note = (await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Konzept Messeauftritt', text: 'Teil A: Standbau. Teil B: Programm am Stand. Teil C: Werbung. Teil D: Nachbereitung.' })).data;
    const link = (to: { kind: string; id: string }, from = { kind: 'task', id: task }) => as(ana).put(`/api/projects/${pid}/links`, { opId: op(), from, to, on: true });
    await link({ kind: 'page', id: note.id });
    const list = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists[0].id;
    const sib = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Teil B: Programm planen', listId: list })).data;
    await link({ kind: 'page', id: note.id }, { kind: 'task', id: sib.id });
    const up = await Promise.resolve(app.request(`/api/projects/${pid}/files?opId=${op()}`, { method: 'POST', headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'content-type': 'text/plain', 'x-file-name': encodeURIComponent('Hallenplan.txt'), 'x-werft-upload': '1' }, body: 'Halle 2, Stand 14, Stromanschluss an der Rückwand.' })).then((x) => x.json());
    expect((await as(ana).put(`/api/files/${(up.file ?? up).id}/links`, { opId: op(), taskId: task, on: true })).status).toBe(200);
    const area = ((await as(ana).get(`/api/projects/${pid}/snapshot`)).data.areas as { id: string; name: string }[]).find((a) => a.name === 'Für mich')!.id;
    const secret = (await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Geheime Kalkulation', text: 'Marge 40 Prozent', areaId: area })).data;
    await link({ kind: 'page', id: secret.id });
    got.length = 0;
    script = [() => say('Die Aufteilung in vier Teile passt zum Konzept.')];
    await comment(ana, '<@ki> ist die Aufteilung so sinnvoll?');
    await settled();
    const system = String(got[0]!.messages[0]!.content);
    expect(system).toMatch(/Verknüpft: Notiz „Konzept Messeauftritt“\nTeil A: Standbau\. Teil B: Programm/);
    expect(system).toMatch(/Weitere Aufgaben, die mit dieser Notiz verknüpft sind: .*„Teil B: Programm planen“/);
    expect(system).toMatch(/Verknüpft: Datei „Hallenplan\.txt“\nHalle 2, Stand 14/);
    expect(system).not.toMatch(/Geheime Kalkulation|Marge 40/);
  });

  it('Gäste rufen die KI nicht; Text „@KI“ ohne Auswahl wirkt auch; Arbeitsgruppe mit KI aus: nur Hinweis', async () => {
    got.length = 0;
    await comment(gast, '<@ki> hallo?');
    await settled();
    expect(got).toHaveLength(0);
    script = [() => say('Kurz: Strom fehlt.')];
    await comment(ben, '@KI kurz zusammenfassen bitte');
    await settled();
    expect(got).toHaveLength(1);
    expect((await thread(ana)).at(-1)).toMatchObject({ bot: 'assistant', askedBy: ben.id, body: 'Kurz: Strom fehlt.' });
    const pol = (await client(app, admin).get(`/api/workspaces/${w1}/policies`)).data;
    expect((await client(app, admin).put(`/api/workspaces/${w1}/policies`, { opId: op(), expectedVersion: pol.version, policies: { ai: false } })).status).toBe(200);
    got.length = 0;
    await comment(ana, '<@ki> noch etwas?');
    await settled();
    expect(got).toHaveLength(0);
    expect((await thread(ana)).at(-1)).toMatchObject({ bot: 'assistant', body: expect.stringMatching(/KI abgeschaltet/) });
  });
});
