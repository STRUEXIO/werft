import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { ServerMessage } from '@werft/contracts';
import { visibleAreas } from '../src/modules/access/service.js';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

describe('Zugriffsbereich – Regel', () => {
  const rows = [
    { id: 'a', parentId: null, visibility: 'team' },
    { id: 'a1', parentId: 'a', visibility: 'project' },
    { id: 'a2', parentId: 'a', visibility: 'team' },
    { id: 'b', parentId: null, visibility: 'project' },
    { id: 'b1', parentId: 'b', visibility: 'team' },
  ];
  it('nur fürs Team: Team und Teams darüber sehen; Unterbereiche verborgener Bereiche sind mit verborgen', () => {
    expect([...visibleAreas(rows, new Set())].sort()).toEqual(['b']);
    expect([...visibleAreas(rows, new Set(['a']))].sort()).toEqual(['a', 'a1', 'a2', 'b']);
    // Team des Unterbereichs allein reicht nicht, wenn der Oberbereich verborgen ist
    expect([...visibleAreas(rows, new Set(['a2']))].sort()).toEqual(['b']);
    expect([...visibleAreas(rows, new Set(['b1']))].sort()).toEqual(['b', 'b1']);
    expect([...visibleAreas(rows, new Set(['b']))].sort()).toEqual(['b', 'b1']);
  });
});

/**
 * Paket P15 „Zugriffsbereich“, Teil 1: Bereiche „nur fürs Team“. Grenztests über ALLE Wege: Snapshot, Listen,
 * Einzelabrufe, Unterobjekte, Downloads und Exporte, Verlauf, Suche, Mein Tag, Benachrichtigungen, Zähler,
 * Schreibwege (anlegen, verschieben, verknüpfen, zuordnen), Live-Ereignisse und gemeinsames Schreiben.
 */
dbDescribe('Zugriffsbereich: Bereiche nur fürs Team', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let base: string;
  let close: () => Promise<void>;
  let ws: string;
  let ana: User; // Projektleitung
  let ben: User; // im Team „Personal“
  let cara: User; // Projektmitglied ohne Team
  let pid: string;
  const as = (u: User) => client(app, u.cookie);
  const personal = randomUUID();
  const gehalt = randomUUID();
  const technik = randomUUID();
  const ids = {} as Record<string, string>;

  const upload = (u: User, url: string, name: string, body: string, type = 'text/plain') =>
    Promise.resolve(
      app.request(`${url}${url.includes('?') ? '&' : '?'}opId=${op()}`, {
        method: 'POST',
        headers: { cookie: u.cookie, origin: 'http://localhost:3999', 'content-type': type, 'x-file-name': encodeURIComponent(name), 'x-werft-upload': '1' },
        body,
      }),
    ).then(async (r) => ({ status: r.status, data: await r.json() }));
  const raw = async (u: User, path: string) => (await app.request(path, { headers: { cookie: u.cookie } })).status;
  const json = JSON.stringify;
  /** Texte, die nur im verborgenen Bereich vorkommen */
  const SECRET = ['Vertrag Geheimrat', 'Unterlage Geheimrat', 'Zeugnis', 'Bitte', 'Lebenslauf', 'Akten', 'Geheimrat.txt', 'Geheimrat Handbuch', 'Geheimrat Anhang', 'Kommentar Geheimrat', 'Geheimrat Gespräch', 'Antwort Geheimrat', 'Einstellungen', 'Bewerbungen', 'Personal', 'Gehälter'];
  const noSecrets = (x: unknown) => {
    const s = json(x);
    expect(SECRET.filter((w) => s.includes(w))).toEqual([]);
  };

  beforeAll(async () => {
    await resetDatabase();
    const { Hono } = await import('hono');
    const { serve } = await import('@hono/node-server');
    const { createNodeWebSocket } = await import('@hono/node-ws');
    const { wsHandlers } = await import('../src/platform/realtime.js');
    const { startEventListeners } = await import('../src/platform/events.js');
    await startEventListeners();
    app = await makeApp();
    const root = new Hono();
    const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app: root });
    root.get('/api/ws', upgradeWebSocket((c) => wsHandlers(c.req.raw.headers)));
    root.route('/', app as never);
    const server = serve({ fetch: root.fetch, port: 0, hostname: '127.0.0.1' });
    injectWebSocket(server);
    await new Promise((r) => server.once('listening', r));
    base = `127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () =>
      new Promise((r) => {
        (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
        server.close(() => r());
      });
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    cara = await inviteNewUser(app, admin, ws, 'cara@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommercamp' })).data.id;
    for (const u of [ben, cara]) await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: u.id });
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['overview', 'files', 'docs', 'talk', 'journal'] } });

    // Bereiche: Personal (mit Unterbereich Gehälter) und Technik; Ben im Team Personal
    await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), id: personal, name: 'Personal' });
    await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), id: gehalt, name: 'Gehälter', parentId: personal });
    await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), id: technik, name: 'Technik' });
    await as(ana).put(`/api/areas/${personal}/members/${ben.id}`, { opId: op(), role: 'member' });

    // Inhalte in „Personal“ (solange der Bereich noch projektweit ist – Cara arbeitet mit)
    ids.list = (await as(ana).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Einstellungen', areaId: personal })).data.id;
    ids.section = (await as(ana).post(`/api/projects/${pid}/sections`, { opId: op(), listId: ids.list, name: 'Bewerbungen' })).data.id;
    ids.task = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Vertrag Geheimrat', listId: ids.list, assigneeIds: [cara.id], dueDate: '2026-10-27' })).data.id;
    ids.sub = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Unterlage Geheimrat', parentId: ids.task })).data.id;
    ids.check = (await as(ana).post(`/api/tasks/${ids.task}/checklist`, { opId: op(), text: 'Zeugnis prüfen' })).data.id;
    ids.comment = (await as(ana).post(`/api/tasks/${ids.task}/comments`, { opId: op(), body: `Bitte <@${cara.id}> ansehen` })).data.id;
    ids.attachment = (await upload(ana, `/api/tasks/${ids.task}/attachments`, 'Lebenslauf.txt', 'geheim')).data.id;
    ids.folder = (await as(ana).post(`/api/projects/${pid}/folders`, { opId: op(), name: 'Akten', areaId: personal })).data.id;
    ids.subfolder = (await as(ana).post(`/api/projects/${pid}/folders`, { opId: op(), name: 'Unterakten', parentId: ids.folder })).data.id;
    ids.file = (await upload(ana, `/api/projects/${pid}/files?folder=${ids.subfolder}`, 'Geheimrat.txt', 'vertraulich')).data.file.id;
    await as(ana).put(`/api/files/${ids.file}/links`, { opId: op(), taskId: ids.task, on: true });
    ids.page = randomUUID();
    await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), id: ids.page, title: 'Geheimrat Handbuch', areaId: personal });
    ids.subpage = randomUUID();
    await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), id: ids.subpage, title: 'Geheimrat Anhang', parentId: ids.page });
    ids.pageComment = randomUUID();
    await as(ana).post(`/api/pages/${ids.page}/comments`, { opId: op(), id: ids.pageComment, body: 'Kommentar Geheimrat', quote: 'x' });
    ids.asset = (await upload(ana, `/api/pages/${ids.page}/assets`, 'bild.png', 'png', 'image/png')).data.id;
    ids.journal = randomUUID();
    expect((await as(ana).post(`/api/projects/${pid}/journal`, { opId: op(), id: ids.journal, title: 'Geheimrat Gespräch', kind: 'update', occurredOn: '2026-11-15', areaId: personal, body: '', bodyDoc: null, attachmentIds: [] })).status).toBe(201);
    ids.topic = randomUUID();
    await as(ana).post(`/api/projects/${pid}/topics`, { opId: op(), id: ids.topic, title: 'Geheimrat Gespräch', body: 'Worum es geht', areaId: personal });
    ids.post = randomUUID();
    await as(ana).post(`/api/topics/${ids.topic}/posts`, { opId: op(), id: ids.post, body: 'Antwort Geheimrat' });
    // Etwas Sichtbares daneben
    ids.techList = (await as(ana).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Bühne', areaId: technik })).data.id;
    ids.techTask = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Bühne Geheimrat-frei', listId: ids.techList })).data.id;
  });

  afterAll(async () => close?.());

  function connect(u: User) {
    const messages: ServerMessage[] = [];
    const sock = new WebSocket(`ws://${base}/api/ws`, { headers: { cookie: u.cookie } } as never);
    sock.onmessage = (e) => messages.push(JSON.parse(String(e.data)));
    const opened = new Promise((r) => (sock.onopen = r));
    const until = async (pred: (m: ServerMessage) => boolean, ms = 4000) => {
      const t0 = Date.now();
      for (;;) {
        const m = messages.find(pred);
        if (m) return m;
        if (Date.now() - t0 > ms) throw new Error(`Zeitüberschreitung, erhalten: ${json(messages).slice(0, 2000)}`);
        await new Promise((r) => setTimeout(r, 20));
      }
    };
    return { sock, messages, opened, until, send: (m: unknown) => sock.send(json(m)) };
  }

  /** Alle Lesewege zu verborgenen Inhalten – jeder muss für Cara 404 liefern */
  const hiddenReads = () => [
    `/api/tasks/${ids.task}`,
    `/api/tasks/${ids.sub}`,
    `/api/tasks/${ids.task}/subtasks`,
    `/api/tasks/${ids.task}/comments`,
    `/api/tasks/${ids.task}/attachments`,
    `/api/tasks/${ids.task}/checklist`,
    `/api/tasks/${ids.task}/files`,
    `/api/tasks/${ids.task}/follow`,
    `/api/attachments/${ids.attachment}`,
    `/api/projects/${pid}/files?folder=${ids.folder}`,
    `/api/projects/${pid}/files?folder=${ids.subfolder}`,
    `/api/files/${ids.file}`,
    `/api/files/${ids.file}/versions`,
    `/api/files/${ids.file}/download`,
    `/api/pages/${ids.page}`,
    `/api/pages/${ids.subpage}`,
    `/api/pages/${ids.page}/versions`,
    `/api/pages/${ids.page}/comments`,
    `/api/pages/${ids.page}/export?format=md`,
    `/api/pages/${ids.page}/export?format=html`,
    `/api/pages/${ids.page}/export?format=docx`,
    `/api/doc-assets/${ids.asset}`,
    `/api/topics/${ids.topic}`,
    `/api/journal/${ids.journal}`,
  ];

  it('projektweit sieht Cara alles; „nur Team“ schaltet nur Projekt- und Bereichsleitung', async () => {
    expect((await as(cara).get(`/api/tasks/${ids.task}`)).status).toBe(200);
    expect((await as(cara).get(`/api/projects/${pid}/snapshot`)).data.areas).toHaveLength(3);
    const a = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.areas.find((x: { id: string }) => x.id === personal);
    expect(a.visibility).toBe('project');
    expect((await as(ben).patch(`/api/areas/${personal}`, { opId: op(), expectedVersion: a.version, patch: { visibility: 'team' } })).status).toBe(403);
    const r = await as(ana).patch(`/api/areas/${personal}`, { opId: op(), expectedVersion: a.version, patch: { visibility: 'team' } });
    expect(r.status).toBe(200);
    expect(r.data.visibility).toBe('team');
  });

  it('Lesen: Snapshot, Listen und jeder Einzelabruf verbergen den Bereich – samt Unterbereich', async () => {
    const snap = (await as(cara).get(`/api/projects/${pid}/snapshot`)).data;
    expect(snap.areas.map((x: { id: string }) => x.id)).toEqual([technik]);
    expect(snap.lists.map((l: { id: string }) => l.id)).not.toContain(ids.list);
    expect(snap.sections.map((s: { id: string }) => s.id)).not.toContain(ids.section);
    noSecrets(snap);
    for (const path of hiddenReads()) expect([path, await raw(cara, path)]).toEqual([path, 404]);
    // Team und Leitung sehen alles
    for (const u of [ana, ben]) for (const path of hiddenReads()) expect([path, await raw(u, path)]).toEqual([path, 200]);
    const bens = (await as(ben).get(`/api/projects/${pid}/snapshot`)).data;
    expect(bens.areas.map((x: { id: string }) => x.id).sort()).toEqual([personal, gehalt, technik].sort());
  });

  it('Lesen: Sammelabfragen, Zähler, Verlauf, Suche, Mein Tag und Eingang zeigen nichts Verborgenes', async () => {
    const tasks = (await as(cara).get(`/api/projects/${pid}/tasks`)).data;
    expect(tasks.items.map((t: { id: string }) => t.id)).toEqual([ids.techTask]);
    expect((await as(cara).get(`/api/projects/${pid}/tasks?list=${ids.list}`)).status).toBe(404);
    const overview = (await as(cara).get(`/api/projects/${pid}/overview?today=2026-10-27`)).data;
    noSecrets(overview);
    expect(overview.open).toBe(1);
    // Lobby-Karte: Zähler nur über Sichtbares
    const card = (await as(cara).get(`/api/workspaces/${ws}/projects`)).data.items.find((p: { id: string }) => p.id === pid);
    expect(card.openTasks).toBe(1);
    expect((await as(ben).get(`/api/workspaces/${ws}/projects`)).data.items.find((p: { id: string }) => p.id === pid).openTasks).toBe(3);
    const files = (await as(cara).get(`/api/projects/${pid}/files`)).data;
    expect(files.folders).toEqual([]);
    expect(files.attachmentCount).toBe(0);
    expect((await as(cara).get(`/api/projects/${pid}/files/attachments`)).data.items).toEqual([]);
    expect((await as(cara).get(`/api/projects/${pid}/pages`)).data.items).toEqual([]);
    expect((await as(cara).get(`/api/projects/${pid}/topics`)).data.items).toEqual([]);
    expect((await as(cara).get(`/api/projects/${pid}/talk`)).data.topicsUnread).toBe(0);
    expect((await as(ben).get(`/api/projects/${pid}/talk`)).data.topicsUnread).toBe(1);
    expect((await as(cara).get(`/api/projects/${pid}/areas`)).data.items.map((x: { id: string }) => x.id)).toEqual([technik]);
    const act = (await as(cara).get(`/api/projects/${pid}/activity?limit=100`)).data;
    expect(act.items.length).toBeGreaterThan(0);
    noSecrets(act);
    expect((await as(cara).get(`/api/projects/${pid}/activity?task=${ids.task}`)).data.items).toEqual([]);
    expect(json((await as(ben).get(`/api/projects/${pid}/activity?limit=100`)).data)).toContain('Geheimrat');
    const found = (await as(cara).get('/api/search?q=Geheimrat')).data;
    expect([...found.tasks, ...found.files, ...found.pages, ...found.topics].map((x: { title?: string; name?: string }) => x.title ?? x.name)).toEqual(['Bühne Geheimrat-frei']);
    const bensSearch = (await as(ben).get('/api/search?q=Geheimrat')).data;
    expect(bensSearch.tasks.length + bensSearch.files.length + bensSearch.pages.length + bensSearch.topics.length).toBe(7);
    // Mein Tag: Cara war zuständig – die Aufgabe verschwindet mit dem Bereich
    const day = (await as(cara).get('/api/me/day')).data;
    noSecrets(day);
    // Eingang: die alten Hinweise (zugewiesen, erwähnt) sind nicht mehr lesbar und zählen nicht
    const inbox = (await as(cara).get('/api/notifications')).data;
    expect(inbox.items).toEqual([]);
    expect(inbox.unread).toBe(0);
    expect((await as(cara).get('/api/notifications/unread')).data.unread).toBe(0);
  });

  it('Schreiben: nichts in verborgene Bereiche anlegen, verschieben, verknüpfen oder zuordnen', async () => {
    const tech = (await as(cara).get(`/api/tasks/${ids.techTask}`)).data;
    const checks: [string, Promise<{ status: number }>, number][] = [
      ['Liste im Bereich', as(cara).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'X', areaId: personal }), 422],
      ['Liste im Unterbereich', as(cara).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'X', areaId: gehalt }), 422],
      ['Aufgabe in verborgene Liste', as(cara).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'X', listId: ids.list }), 404],
      ['Unteraufgabe', as(cara).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'X', parentId: ids.task }), 404],
      ['Mehrere Aufgaben', as(cara).post(`/api/projects/${pid}/tasks/bulk`, { opId: op(), titles: ['X'], listId: ids.list }), 404],
      ['Aufgabe verschieben', as(cara).post(`/api/tasks/${ids.techTask}/move`, { opId: op(), expectedVersion: tech.version, listId: ids.list }), 404],
      ['Aufgabe ändern', as(cara).patch(`/api/tasks/${ids.task}`, { opId: op(), expectedVersion: 1, patch: { title: 'X' } }), 404],
      ['Aufgabe löschen', as(cara).del(`/api/tasks/${ids.task}`, { opId: op() }), 404],
      ['Kommentieren', as(cara).post(`/api/tasks/${ids.task}/comments`, { opId: op(), body: 'X' }), 404],
      ['Kommentar ändern', as(cara).patch(`/api/comments/${ids.comment}`, { opId: op(), expectedVersion: 1, body: 'X' }), 404],
      ['Checkliste', as(cara).patch(`/api/checklist/${ids.check}`, { opId: op(), expectedVersion: 1, patch: { done: true } }), 404],
      ['Abschnitt', as(cara).post(`/api/projects/${pid}/sections`, { opId: op(), listId: ids.list, name: 'X' }), 404],
      ['Abschnitt ändern', as(cara).patch(`/api/sections/${ids.section}`, { opId: op(), expectedVersion: 1, patch: { name: 'X' } }), 404],
      ['Liste ändern', as(cara).patch(`/api/lists/${ids.list}`, { opId: op(), expectedVersion: 1, patch: { name: 'X' } }), 404],
      ['Liste in Bereich ziehen', as(cara).put(`/api/lists/${ids.techList}/area`, { opId: op(), areaId: personal }), 422],
      ['Listen zusammenführen', as(cara).post(`/api/lists/${ids.techList}/merge`, { opId: op(), targetListId: ids.list }), 404],
      ['Mein Tag', as(cara).put(`/api/tasks/${ids.task}/my-day`, { opId: op(), on: true }), 404],
      ['Folgen', as(cara).put(`/api/tasks/${ids.task}/follow`, { opId: op(), on: true }), 404],
      ['Ordner im Ordner', as(cara).post(`/api/projects/${pid}/folders`, { opId: op(), name: 'X', parentId: ids.folder }), 422],
      ['Ordner im Bereich', as(cara).post(`/api/projects/${pid}/folders`, { opId: op(), name: 'X', areaId: personal }), 422],
      ['Datei ändern', as(cara).patch(`/api/files/${ids.file}`, { opId: op(), expectedVersion: 1, patch: { name: 'X' } }), 404],
      ['Seite darunter', as(cara).post(`/api/projects/${pid}/pages`, { opId: op(), title: 'X', parentId: ids.page }), 422],
      ['Seite im Bereich', as(cara).post(`/api/projects/${pid}/pages`, { opId: op(), title: 'X', areaId: personal }), 422],
      ['Seite kommentieren', as(cara).post(`/api/pages/${ids.page}/comments`, { opId: op(), id: randomUUID(), body: 'X', quote: 'x' }), 404],
      ['Thema im Bereich', as(cara).post(`/api/projects/${pid}/topics`, { opId: op(), id: randomUUID(), title: 'X', body: 'X', areaId: personal }), 422],
      ['Antworten', as(cara).post(`/api/topics/${ids.topic}/posts`, { opId: op(), id: randomUUID(), body: 'X' }), 404],
      ['Antwort reagieren', as(cara).put(`/api/talk-posts/${ids.post}/reactions`, { opId: op(), emoji: '👍', on: true }), 404],
      ['Thema als Aufgabe', as(cara).post(`/api/topics/${ids.topic}/task`, { opId: op(), title: 'X' }), 404],
      ['Bereich ändern', as(cara).patch(`/api/areas/${personal}`, { opId: op(), expectedVersion: 1, patch: { name: 'X' } }), 404],
      ['Team ändern', as(cara).put(`/api/areas/${personal}/members/${cara.id}`, { opId: op(), role: 'member' }), 404],
      ['Unterbereich anlegen', as(cara).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'X', parentId: personal }), 422],
    ];
    for (const [what, p, status] of checks) expect([what, (await p).status]).toEqual([what, status]);
    // Datei in verborgenen Ordner hochladen bzw. verschieben; mit verborgener Aufgabe verknüpfen
    const mine = (await upload(cara, `/api/projects/${pid}/files`, 'Offen.txt', 'x')).data.file;
    expect((await upload(cara, `/api/projects/${pid}/files?folder=${ids.folder}`, 'X.txt', 'x')).status).toBe(422);
    expect((await as(cara).patch(`/api/files/${mine.id}`, { opId: op(), expectedVersion: mine.version, patch: { folderId: ids.folder } })).status).toBe(422);
    expect((await as(cara).put(`/api/files/${mine.id}/links`, { opId: op(), taskId: ids.task, on: true })).status).toBe(422);
    // Aufgabe ohne Liste landet in der ersten sichtbaren Liste
    const t = (await as(cara).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Ohne Liste' })).data;
    expect(t.listId).not.toBe(ids.list);
    // Zuständigkeit und Erwähnung: nur, wer den Bereich sieht
    expect((await as(ana).patch(`/api/tasks/${ids.task}/assignees`, { opId: op(), add: [cara.id], remove: [] })).status).toBe(422);
    const neu = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Neu Geheimrat', listId: ids.list })).data;
    expect((await as(ana).patch(`/api/tasks/${neu.id}/assignees`, { opId: op(), add: [cara.id], remove: [] })).status).toBe(422);
    expect((await as(ana).patch(`/api/tasks/${neu.id}/assignees`, { opId: op(), add: [ben.id], remove: [] })).status).toBe(200);
    await as(ana).post(`/api/tasks/${neu.id}/comments`, { opId: op(), body: `Hallo <@${cara.id}> und <@${ben.id}>` });
    expect((await as(cara).get('/api/notifications')).data.items).toEqual([]);
    expect((await as(ben).get('/api/notifications')).data.items.map((n: { kind: string }) => n.kind)).toContain('mention');
  });

  it('Live: Ereignisse aus dem verborgenen Bereich kommen nicht an; Teamwechsel schließt offene Seiten', async () => {
    const c = connect(cara);
    const b = connect(ben);
    await Promise.all([c.opened, b.opened]);
    const cursor = (await as(cara).get(`/api/projects/${pid}/snapshot`)).data.cursor;
    for (const x of [c, b]) x.send({ type: 'subscribe', scope: { type: 'project', id: pid }, after: cursor });
    await c.until((m) => m.type === 'subscribed');
    await b.until((m) => m.type === 'subscribed');
    // Seiten: Cara kommt nicht in den Raum, Ben schon
    c.send({ type: 'y-join', pageId: ids.page, docId: null, sv: null });
    expect((await c.until((m) => (m.type === 'y-joined' || m.type === 'y-error') && m.pageId === ids.page)).type).toBe('y-error');
    b.send({ type: 'y-join', pageId: ids.page, docId: null, sv: null });
    expect((await b.until((m) => (m.type === 'y-joined' || m.type === 'y-error') && m.pageId === ids.page)).type).toBe('y-joined');
    await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Live Geheimrat', listId: ids.list });
    await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Live sichtbar', listId: ids.techList });
    await b.until((m) => m.type === 'event' && (m.event.payload as { title?: string })?.title === 'Live Geheimrat');
    await c.until((m) => m.type === 'event' && (m.event.payload as { title?: string })?.title === 'Live sichtbar');
    await new Promise((r) => setTimeout(r, 150));
    expect(json(c.messages)).not.toContain('Geheimrat');
    // Ben verlässt das Team: Raum zu, ab jetzt nichts mehr aus „Personal“
    await as(ana).del(`/api/areas/${personal}/members/${ben.id}`, { opId: op() });
    await b.until((m) => m.type === 'y-error' && m.pageId === ids.page);
    await b.until((m) => m.type === 'event' && m.event.type === 'access.changed');
    const before = b.messages.length;
    await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Nach Austritt Geheim', listId: ids.list });
    await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Nach Austritt sichtbar', listId: ids.techList });
    await b.until((m) => m.type === 'event' && (m.event.payload as { title?: string })?.title === 'Nach Austritt sichtbar');
    expect(json(b.messages.slice(before))).not.toContain('Nach Austritt Geheim');
    expect((await as(ben).get(`/api/tasks/${ids.task}`)).status).toBe(404);
    // Wieder ins Team: sieht wieder alles, inklusive des Verlaufs
    await as(ana).put(`/api/areas/${personal}/members/${ben.id}`, { opId: op(), role: 'member' });
    expect((await as(ben).get(`/api/tasks/${ids.task}`)).status).toBe(200);
    c.sock.close();
    b.sock.close();
  });

  it('Verschieben in einen verborgenen Bereich: Verlauf wandert mit; Zugriffsänderung kommt live', async () => {
    const c = connect(cara);
    await c.opened;
    const cursor = (await as(cara).get(`/api/projects/${pid}/snapshot`)).data.cursor;
    c.send({ type: 'subscribe', scope: { type: 'project', id: pid }, after: cursor });
    await c.until((m) => m.type === 'subscribed');
    const extra = (await as(ana).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Bald Personal', areaId: technik })).data;
    const t = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Wandert mit', listId: extra.id })).data;
    expect(json((await as(cara).get(`/api/projects/${pid}/activity?task=${t.id}`)).data)).toContain('Wandert mit');
    await as(ana).put(`/api/lists/${extra.id}/area`, { opId: op(), areaId: gehalt });
    await c.until((m) => m.type === 'event' && m.event.type === 'access.changed');
    expect((await as(cara).get(`/api/tasks/${t.id}`)).status).toBe(404);
    expect((await as(cara).get(`/api/projects/${pid}/activity?task=${t.id}`)).data.items).toEqual([]);
    expect(json((await as(cara).get(`/api/projects/${pid}/activity?limit=100`)).data)).not.toContain('Wandert mit');
    // Einzelne Aufgabe aus dem sichtbaren in den verborgenen Bereich
    const t2 = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Einzeln weg', listId: ids.techList })).data;
    await as(ana).post(`/api/tasks/${t2.id}/move`, { opId: op(), expectedVersion: t2.version, listId: ids.list });
    expect((await as(cara).get(`/api/tasks/${t2.id}`)).status).toBe(404);
    expect(json((await as(cara).get(`/api/projects/${pid}/activity?limit=100`)).data)).not.toContain('Einzeln weg');
    c.sock.close();
  });

  it('wieder projektweit: alles ist zurück; Auflösen eines verborgenen Bereichs macht Inhalte sichtbar', async () => {
    const a = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.areas.find((x: { id: string }) => x.id === personal);
    await as(ana).patch(`/api/areas/${personal}`, { opId: op(), expectedVersion: a.version, patch: { visibility: 'project' } });
    for (const path of hiddenReads()) expect([path, await raw(cara, path)]).toEqual([path, 200]);
    // Unterbereich nur fürs Team, Oberbereich projektweit
    const g = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.areas.find((x: { id: string }) => x.id === gehalt);
    await as(ana).patch(`/api/areas/${gehalt}`, { opId: op(), expectedVersion: g.version, patch: { visibility: 'team' } });
    expect((await as(cara).get(`/api/projects/${pid}/areas`)).data.items.map((x: { id: string }) => x.id).sort()).toEqual([personal, technik].sort());
    expect((await as(cara).get(`/api/tasks/${ids.task}`)).status).toBe(200);
    // Auflösen: Inhalte wandern nach oben (Personal, projektweit) und sind damit für alle sichtbar
    await as(ana).del(`/api/areas/${gehalt}`, { opId: op() });
    const lists = (await as(cara).get(`/api/projects/${pid}/snapshot`)).data.lists.map((l: { name: string }) => l.name);
    expect(lists).toContain('Bald Personal');
  });
});
