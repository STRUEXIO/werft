import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { addDays, todayIn } from '@werft/domain';
import { PROJECT_PHOTOS } from '@werft/contracts';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
const W = { id: '00000000-0000-4000-8000-000000000001', zone: 'above', width: 'half', kind: 'tasks', who: 'me', when: 'week', limit: 8 } as const;

/** ADR 0332: Lobby-Widgets – Anordnung, Vorgabe der Arbeitsgruppe, Aufgaben/Termine nur mit eigener Sicht, Begrüßung, Ablage-Vorschlag */
dbDescribe('Lobby-Widgets', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: string, ws: string, ana: User, ben: User, pid: string, other: string;
  let server: Server;
  const prompts: string[] = [];
  const as = (u: User | string) => client(app, typeof u === 'string' ? u : u.cookie);
  const day = todayIn('Europe/Berlin');

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    const p = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommerfest Planung' })).data;
    pid = p.id;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['events', 'files', 'polls', 'approvals'] } });
    other = (await as(ben).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Geheimprojekt' })).data.id;
    await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Zelt bestellen', dueDate: addDays(day, -2), assigneeIds: [ana.id] });
    await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Getränke zählen', dueDate: day, assigneeIds: [ana.id] });
    await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Fremde Aufgabe', dueDate: addDays(day, 2) });
    const ms = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Aufbau fertig', dueDate: addDays(day, 3) })).data;
    await as(ana).patch(`/api/tasks/${ms.id}`, { opId: op(), expectedVersion: ms.version, patch: { milestone: true } });
    await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: crypto.randomUUID(), title: 'Treffen Helfer', when: { allDay: true, startDay: addDays(day, 1) } });
    await as(ben).post(`/api/projects/${other}/tasks`, { opId: op(), title: 'Darf Ana nicht sehen', dueDate: day });
    server = createServer((req, res) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        const body = b ? JSON.parse(b) : {};
        const sys = String(body.messages?.[0]?.content ?? '');
        prompts.push(`${sys}\n${String(body.messages?.at(-1)?.content ?? '')}`);
        const text = /Fasse auf Deutsch in 2–4 kurzen Sätzen/.test(sys) ? 'Ben hat Getränke organisiert.' : /persönliche Zeile unter der Begrüßung/.test(sys) ? 'Heute sind die Getränke dran – und morgen triffst du die Helfer.' : /Ordne Dateien/.test(sys) ? '{"n":1,"reason":"Passt zum Fest."}' : 'OK';
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content: text } }] }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  });
  afterAll(() => server?.close());

  it('Anordnung: ohne alles leer; eigene speichern, ungültige Bilder abgelehnt; Vorgabe der Arbeitsgruppe nur durch die Verwaltung', async () => {
    expect((await as(ana).get(`/api/workspaces/${ws}/lobby`)).data).toMatchObject({ layout: { widgets: [], aiGreeting: false }, source: 'none', canSetDefault: false, ai: false });
    expect((await as(ana).put(`/api/workspaces/${ws}/lobby`, { layout: { widgets: [{ ...W, image: 'https://evil.example/x.jpg' }], aiGreeting: false } })).status).toBe(400);
    const ok = await as(ana).put(`/api/workspaces/${ws}/lobby`, { layout: { widgets: [W, { id: '00000000-0000-4000-8000-000000000002', zone: 'below', width: 'third', kind: 'clock', zone2: 'America/New_York', image: PROJECT_PHOTOS[0]!.url }], aiGreeting: true } });
    expect(ok.status).toBe(200);
    const own = (await as(ana).get(`/api/workspaces/${ws}/lobby`)).data;
    expect(own.source).toBe('own');
    expect(own.layout.widgets).toHaveLength(2);
    expect(own.layout.aiGreeting).toBe(false); // keine KI eingerichtet
    expect((await as(ben).put(`/api/workspaces/${ws}/lobby/default`, { layout: { widgets: [W], aiGreeting: false } })).status).toBe(403);
    expect((await as(admin).put(`/api/workspaces/${ws}/lobby/default`, { layout: { widgets: [W], aiGreeting: false } })).status).toBe(200);
    expect((await as(ben).get(`/api/workspaces/${ws}/lobby`)).data).toMatchObject({ source: 'workspace', hasDefault: true });
    expect((await as(ana).get(`/api/workspaces/${ws}/lobby`)).data.source).toBe('own');
    expect((await as(ana).del(`/api/workspaces/${ws}/lobby`)).data.source).toBe('workspace');
    await as(admin).del(`/api/workspaces/${ws}/lobby/default`);
    expect((await as(ben).get(`/api/workspaces/${ws}/lobby`)).data.source).toBe('none');
  });

  it('Aufgaben und Termine: nur Sichtbares, nach Fälligkeit; Meilensteine bei den Terminen', async () => {
    const titles = async (qs: string) => ((await as(ana).get(`/api/workspaces/${ws}/lobby/tasks?${qs}`)).data.items as { title: string }[]).map((x) => x.title);
    expect(await titles('who=me&when=overdue')).toEqual(['Zelt bestellen']);
    expect(await titles('who=me&when=today')).toEqual(['Zelt bestellen', 'Getränke zählen']);
    expect(await titles('who=all&when=week')).toEqual(['Zelt bestellen', 'Getränke zählen', 'Fremde Aufgabe', 'Aufbau fertig']);
    expect(await titles('who=all&when=open')).not.toContain('Darf Ana nicht sehen');
    const t = (await as(ana).get(`/api/workspaces/${ws}/lobby/tasks?who=me&when=today`)).data.items[0];
    expect(t).toMatchObject({ projectName: 'Sommerfest Planung', canComplete: true, due: addDays(day, -2) });
    const ev = (await as(ana).get(`/api/workspaces/${ws}/lobby/events?days=7`)).data;
    expect(ev.items.map((x: { kind: string; title: string }) => `${x.kind}:${x.title}`)).toEqual(['event:Treffen Helfer', 'milestone:Aufbau fertig']);
    expect((await as(ana).get(`/api/workspaces/00000000-0000-4000-8000-00000000ffff/lobby/tasks`)).status).toBe(404);
  });

  it('Begrüßung: ohne KI nach Regeln, mit KI einmal am Tag aus den eigenen Fakten; Ablage-Vorschlag', async () => {
    const plain = (await as(ana).get(`/api/workspaces/${ws}/lobby/greeting`)).data;
    expect(plain.ai).toBe(false);
    expect(plain.text).toBe('Eine Aufgabe ist überfällig, heute ist „Getränke zählen“ fällig, morgen steht „Treffen Helfer“ an.');
    // ohne KI: Vorschlag nach Wortüberschneidung
    expect((await as(ana).post(`/api/workspaces/${ws}/lobby/drop-suggest`, { names: ['Sommerfest-Flyer.pdf'] })).data.projectId).toBe(pid);
    expect((await as(ana).post(`/api/workspaces/${ws}/lobby/drop-suggest`, { names: ['Rechnung.pdf'] })).data.projectId).toBeNull();
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
    expect((await as(admin).put('/api/admin/integrations/ai', { opId: op(), kind: 'openai', baseUrl: base, model: 'test-modell', apiKey: 'sk-x' })).status).toBe(200);
    const lay = await as(ana).put(`/api/workspaces/${ws}/lobby`, { layout: { widgets: [], aiGreeting: true } });
    expect(lay.data).toMatchObject({ ai: true, layout: { aiGreeting: true } });
    const g = (await as(ana).get(`/api/workspaces/${ws}/lobby/greeting`)).data;
    expect(g).toEqual({ text: 'Heute sind die Getränke dran – und morgen triffst du die Helfer.', ai: true });
    const sent = prompts.find((x) => /persönliche Zeile unter der Begrüßung/.test(x))!;
    expect(sent).toMatch(/Getränke zählen/);
    expect(sent).not.toMatch(/Darf Ana nicht sehen|Geheimprojekt/);
    const n = prompts.length;
    await as(ana).get(`/api/workspaces/${ws}/lobby/greeting`);
    expect(prompts.length).toBe(n); // einmal am Tag
    const s = (await as(ana).post(`/api/workspaces/${ws}/lobby/drop-suggest`, { names: ['Rechnung.pdf'] })).data;
    expect(s).toMatchObject({ projectId: pid, reason: 'Passt zum Fest.' });
    expect(prompts.at(-1)).not.toMatch(/Geheimprojekt/);
  });

  it('ADR 0333: wartet auf dich – offene Entscheidung, Abstimmung ohne eigene Stimme; Neuigkeiten mit KI; gemeinsamer Notizzettel', async () => {
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const dq = crypto.randomUUID();
    expect((await as(ben).post(`/api/projects/${pid}/decisions`, { opId: op(), id: dq, question: 'Zelt oder Halle?', responsibleId: ana.id, dueDate: addDays(day, 4) })).status).toBe(201);
    const poll = crypto.randomUUID();
    const opt = crypto.randomUUID();
    expect((await as(ben).post(`/api/projects/${pid}/polls`, { opId: op(), id: poll, kind: 'choice', title: 'Welche Band?', multiple: false, allowMaybe: false, hideVotes: false, options: [{ id: opt, label: 'Die Ärzte' }, { id: crypto.randomUUID(), label: 'Tocotronic' }] })).status).toBe(201);
    const w = (await as(ana).get(`/api/workspaces/${ws}/lobby/waiting`)).data.items as { kind: string; title: string }[];
    expect(w.map((x) => `${x.kind}:${x.title}`)).toEqual(['decision:Zelt oder Halle?', 'poll:Welche Band?']);
    expect((await as(ben).get(`/api/workspaces/${ws}/lobby/waiting`)).data.items.map((x: { kind: string }) => x.kind)).toEqual(['poll']);
    // Neuigkeiten von anderen (Ben) mit KI zusammengefasst
    const sum = (await as(ana).post(`/api/workspaces/${ws}/lobby/news/summary`, { days: 7 })).data;
    expect(sum).toMatchObject({ text: 'Ben hat Getränke organisiert.' });
    expect(sum.count).toBeGreaterThan(0);
    expect(prompts.at(-1)).toMatch(/Welche Band\?/);
    expect(prompts.at(-1)).not.toMatch(/Darf Ana nicht sehen/);
    // Notizzettel: gemeinsam, mit Versionsprüfung
    expect((await as(ana).get(`/api/workspaces/${ws}/lobby/note`)).data).toMatchObject({ text: '', version: 0 });
    const n1 = (await as(ana).put(`/api/workspaces/${ws}/lobby/note`, { text: 'Schlüssel bei Ben', expectedVersion: 0 })).data;
    expect(n1).toMatchObject({ text: 'Schlüssel bei Ben', version: 1, updatedBy: 'ana' });
    expect((await as(ben).get(`/api/workspaces/${ws}/lobby/note`)).data.text).toBe('Schlüssel bei Ben');
    expect((await as(ben).put(`/api/workspaces/${ws}/lobby/note`, { text: 'alt', expectedVersion: 0 })).status).toBe(409);
    expect((await as(ben).put(`/api/workspaces/${ws}/lobby/note`, { text: 'Schlüssel liegt im Büro', expectedVersion: 1 })).data).toMatchObject({ version: 2, updatedBy: 'ben' });
    // persönlicher Zettel und neue Arten in der Anordnung
    const lay = await as(ana).put(`/api/workspaces/${ws}/lobby`, { layout: { aiGreeting: false, widgets: [
      { id: crypto.randomUUID(), zone: 'above', width: 'third', kind: 'note', shared: false, text: 'Nur für mich' },
      { id: crypto.randomUUID(), zone: 'above', width: 'third', kind: 'news', days: 7 },
      { id: crypto.randomUUID(), zone: 'below', width: 'half', kind: 'health', onlyAttention: true },
      { id: crypto.randomUUID(), zone: 'below', width: 'half', kind: 'quick', projectId: pid },
      { id: crypto.randomUUID(), zone: 'below', width: 'full', kind: 'waiting' },
      { id: crypto.randomUUID(), zone: 'below', width: 'full', kind: 'ask' },
    ] } });
    expect(lay.status).toBe(200);
    expect(lay.data.layout.widgets[0].text).toBe('Nur für mich');
  });

  it('ADR 0334: Widgets der Projektübersicht – nur die Leitung speichert, alle lesen; Termine und Wartendes je Projekt', async () => {
    const p0 = (await as(ana).get(`/api/projects/${pid}`)).data;
    expect(p0.overviewWidgets).toBeNull();
    const widgets = [
      { id: crypto.randomUUID(), width: 'full', kind: 'status', style: 'cover', image: PROJECT_PHOTOS[1]!.url },
      { id: crypto.randomUUID(), width: 'half', kind: 'state' },
      { id: crypto.randomUUID(), width: 'half', kind: 'tasks', who: 'all', when: 'week', limit: 5 },
      { id: crypto.randomUUID(), width: 'third', kind: 'text', text: 'Ansprechpartner: Ana' },
    ];
    expect((await as(ben).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p0.version, patch: { overviewWidgets: widgets } })).status).toBe(403);
    expect((await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p0.version, patch: { overviewWidgets: [{ ...widgets[0], kind: 'unbekannt' }] } })).status).toBe(400);
    const r = await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p0.version, patch: { overviewWidgets: widgets } });
    expect(r.status).toBe(200);
    expect((await as(ben).get(`/api/projects/${pid}`)).data.overviewWidgets).toEqual(widgets);
    const ev = (await as(ana).get(`/api/workspaces/${ws}/lobby/events?days=7&project=${other}`)).data.items;
    expect(ev).toEqual([]); // Ana ist im Geheimprojekt nicht Mitglied
    expect((await as(ana).get(`/api/workspaces/${ws}/lobby/events?days=7&project=${pid}`)).data.items.length).toBeGreaterThan(0);
    expect((await as(ana).get(`/api/workspaces/${ws}/lobby/waiting?project=${other}`)).data.items).toEqual([]);
    const back = (await as(ana).get(`/api/projects/${pid}`)).data;
    expect((await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: back.version, patch: { overviewWidgets: null } })).data.overviewWidgets).toBeNull();
  });
});
