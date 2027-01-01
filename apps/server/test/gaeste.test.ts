import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { ServerMessage } from '@werft/contracts';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Package P15 “Access Area”, Part 2: Guests. Invited to an entire project or areas, View/Comment/Edit levels.
 * Approval: A guest will not find content outside of his/her sharing via any way – checked through all reading
 * paths (individual retrievals, lists, counters, history, search, My Day, entrance, downloads, exports, live,
 * page rooms) and all writing paths (never delete, set or invite).
 */
dbDescribe('Guests', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let base: string;
  let close: () => Promise<void>;
  let ws: string;
  let admin: string;
  let ana: User; // Project management
  let ben: User; // Member, in the team "Personal"
  let gina: User; // Guest: “Technology”, commenting area
  let gerd: User; // Guest: whole project, view
  let edda: User; // Guest: Area “Program”, Editing
  let pid: string;
  let other: string; // Other Projects in the Workspace
  const as = (u: User) => client(app, u.cookie);
  const A = { technik: randomUUID(), buehne: randomUUID(), intern: randomUUID(), programm: randomUUID(), personal: randomUUID() };
  const ids = {} as Record<string, string>;
  const json = JSON.stringify;
  /** Texts outside of Gina’s release (technique including stage, without the team area “Internal”) */
  const OUTSIDE = ['ALLG-', 'PROG-', 'PERS-', 'INTERN-', 'CHAT-', 'FREMD-'];
  const leaks = (x: unknown, words = OUTSIDE) => {
    const s = json(x);
    return words.filter((w) => s.includes(w));
  };

  const upload = (u: User, url: string, name: string, body: string, type = 'text/plain') =>
    Promise.resolve(
      app.request(`${url}${url.includes('?') ? '&' : '?'}opId=${op()}`, {
        method: 'POST',
        headers: { cookie: u.cookie, origin: 'http://localhost:3999', 'content-type': type, 'x-file-name': encodeURIComponent(name), 'x-werft-upload': '1' },
        body,
      }),
    ).then(async (r) => ({ status: r.status, data: await r.json() }));
  const status = async (u: User, path: string) => (await app.request(path, { headers: { cookie: u.cookie } })).status;

  async function acceptAsNew(acceptUrl: string, name: string): Promise<User> {
    const token = acceptUrl.split('/').pop()!;
    const acc = await client(app).post(`/api/invitations/${token}/accept`, { name, password: 'geheim-1234' });
    if (acc.status !== 201) throw new Error(`Annehmen fehlgeschlagen: ${acc.status} ${json(acc.data)}`);
    const cookie = cookieFrom(acc.res);
    return { cookie, id: (await client(app, cookie).get('/api/me')).data.user.id };
  }

  /** Create content by location: List+Task(+Comment, attachment, checklist), Folder+File, Page(+Comment, image), Topic(+Reply) */
  async function content(prefix: string, areaId: string | null) {
    const list = (await as(ana).post(`/api/projects/${pid}/lists`, { opId: op(), name: `${prefix}Liste`, areaId })).data.id;
    const task = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: `${prefix}Aufgabe`, listId: list, assigneeIds: [ben.id] })).data.id;
    const comment = (await as(ana).post(`/api/tasks/${task}/comments`, { opId: op(), body: `${prefix}Kommentar <@${ben.id}>` })).data.id;
    const attachment = (await upload(ana, `/api/tasks/${task}/attachments`, `${prefix}Anhang.txt`, `${prefix}Inhalt`)).data.id;
    const check = (await as(ana).post(`/api/tasks/${task}/checklist`, { opId: op(), text: `${prefix}Punkt` })).data.id;
    const folder = (await as(ana).post(`/api/projects/${pid}/folders`, { opId: op(), name: `${prefix}Ordner`, areaId })).data.id;
    const file = (await upload(ana, `/api/projects/${pid}/files?folder=${folder}`, `${prefix}Datei.txt`, `${prefix}Dateiinhalt`)).data.file.id;
    const page = randomUUID();
    await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), id: page, title: `${prefix}Seite`, areaId });
    const pageComment = randomUUID();
    await as(ana).post(`/api/pages/${page}/comments`, { opId: op(), id: pageComment, body: `${prefix}Seitenkommentar`, quote: 'x' });
    const asset = (await upload(ana, `/api/pages/${page}/assets`, 'b.png', 'png', 'image/png')).data.id;
    const topic = randomUUID();
    await as(ana).post(`/api/projects/${pid}/topics`, { opId: op(), id: topic, title: `${prefix}Thema`, body: `${prefix}Text`, areaId });
    const post = randomUUID();
    await as(ana).post(`/api/topics/${topic}/posts`, { opId: op(), id: post, body: `${prefix}Antwort` });
    const journal = randomUUID();
    expect((await as(ana).post(`/api/projects/${pid}/journal`, { opId: op(), id: journal, title: `${prefix}Journal`, kind: 'update', occurredOn: '2026-11-15', areaId, body: '', bodyDoc: null, attachmentIds: [] })).status).toBe(201);
    return { list, task, comment, attachment, check, folder, file, page, pageComment, asset, topic, post, journal };
  }
  const reads = (c: Awaited<ReturnType<typeof content>>) => [
    `/api/tasks/${c.task}`,
    `/api/tasks/${c.task}/comments`,
    `/api/tasks/${c.task}/attachments`,
    `/api/tasks/${c.task}/checklist`,
    `/api/tasks/${c.task}/subtasks`,
    `/api/tasks/${c.task}/files`,
    `/api/tasks/${c.task}/follow`,
    `/api/attachments/${c.attachment}`,
    `/api/projects/${pid}/tasks?list=${c.list}`,
    `/api/projects/${pid}/files?folder=${c.folder}`,
    `/api/files/${c.file}`,
    `/api/files/${c.file}/versions`,
    `/api/files/${c.file}/download`,
    `/api/pages/${c.page}`,
    `/api/pages/${c.page}/versions`,
    `/api/pages/${c.page}/comments`,
    `/api/pages/${c.page}/export?format=md`,
    `/api/pages/${c.page}/export?format=docx`,
    `/api/doc-assets/${c.asset}`,
    `/api/topics/${c.topic}`,
    `/api/journal/${c.journal}`,
  ];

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
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommercamp' })).data.id;
    other = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Herbstfest' })).data.id;
    await as(ana).post(`/api/projects/${other}/tasks`, { opId: op(), title: 'FREMD-Aufgabe' });
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['overview', 'files', 'docs', 'talk', 'journal'] } });
    await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), id: A.technik, name: 'Technik' });
    await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), id: A.buehne, name: 'Bühne', parentId: A.technik });
    await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), id: A.intern, name: 'INTERN-Bereich', parentId: A.technik });
    await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), id: A.programm, name: 'PROG-Bereich' });
    await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), id: A.personal, name: 'PERS-Bereich' });
    await as(ana).put(`/api/areas/${A.personal}/members/${ben.id}`, { opId: op(), role: 'member' });
    const intern = (await as(ana).get(`/api/projects/${pid}/areas`)).data.items.find((x: { id: string }) => x.id === A.intern);
    await as(ana).patch(`/api/areas/${A.intern}`, { opId: op(), expectedVersion: intern.version, patch: { visibility: 'team' } });
    const pers = (await as(ana).get(`/api/projects/${pid}/areas`)).data.items.find((x: { id: string }) => x.id === A.personal);
    await as(ana).patch(`/api/areas/${A.personal}`, { opId: op(), expectedVersion: pers.version, patch: { visibility: 'team' } });
    Object.assign(ids, { tech: await content('TECH-', A.technik) });
    ids.buehne = (await content('BUEHNE-', A.buehne)) as never;
    ids.intern = (await content('INTERN-', A.intern)) as never;
    ids.allg = (await content('ALLG-', null)) as never;
    ids.prog = (await content('PROG-', A.programm)) as never;
    ids.pers = (await content('PERS-', A.personal)) as never;
    await as(ana).post(`/api/projects/${pid}/chat`, { opId: op(), id: randomUUID(), body: 'CHAT-Nachricht' });
    // Project status with note (project level)
    const p2 = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p2.version, patch: { health: { kind: 'at_risk', note: 'ALLG-Statusnotiz' } } });
  });

  afterAll(async () => close?.());

  const C = (k: string) => ids[k] as unknown as Awaited<ReturnType<typeof content>>;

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

  it('invite: only project management; members of the workspace are not guests; invitation calls the project', async () => {
    const input = { opId: op(), email: 'gina@extern.test', access: 'comment', wholeProject: false, areaIds: [A.technik] };
    expect((await as(ben).post(`/api/projects/${pid}/guests`, input)).status).toBe(403);
    expect((await as(ana).post(`/api/projects/${pid}/guests`, { ...input, opId: op(), email: 'ben@werft.test' })).status).toBe(422);
    expect((await as(ana).post(`/api/projects/${pid}/guests`, { ...input, opId: op(), areaIds: [] })).status).toBe(400);
    expect((await as(ana).post(`/api/projects/${pid}/guests`, { ...input, opId: op(), areaIds: [randomUUID()] })).status).toBe(422);
    const r = await as(ana).post(`/api/projects/${pid}/guests`, input);
    expect(r.status).toBe(201);
    expect(r.data.invitation).toMatchObject({ email: 'gina@extern.test', access: 'comment', wholeProject: false, areaIds: [A.technik] });
    const token = r.data.acceptUrl.split('/').pop();
    expect((await client(app).get(`/api/invitations/${token}`)).data.guestProjects).toEqual(['Sommercamp']);
    expect((await as(ana).get(`/api/projects/${pid}/guests`)).data.invitations).toHaveLength(1);
    gina = await acceptAsNew(r.data.acceptUrl, 'Gina Gast');
    const g = (await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'gerd@extern.test', access: 'view', wholeProject: true, areaIds: [] })).data;
    gerd = await acceptAsNew(g.acceptUrl, 'Gerd Gast');
    const e = (await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'edda@extern.test', access: 'edit', wholeProject: false, areaIds: [A.programm] })).data;
    edda = await acceptAsNew(e.acceptUrl, 'Edda Gast');
    const list = (await as(ana).get(`/api/projects/${pid}/guests`)).data;
    expect(list.guests.map((x: { name: string; access: string }) => `${x.name}:${x.access}`)).toEqual(['Edda Gast:edit', 'Gerd Gast:view', 'Gina Gast:comment']);
    expect(list.invitations).toEqual([]);
    // Lobby: only one project; guests do not see a list of members, do not create projects
    const me = (await as(gina).get('/api/me')).data;
    expect(me.workspaces.map((w: { role: string }) => w.role)).toEqual(['guest']);
    expect((await as(gina).get(`/api/workspaces/${ws}/projects`)).data.items.map((x: { name: string }) => x.name)).toEqual(['Sommercamp']);
    expect((await as(gina).get(`/api/workspaces/${ws}`)).status).toBe(200);
    expect((await as(gina).get(`/api/workspaces/${ws}/members`)).status).toBe(404);
    expect((await as(gina).get(`/api/workspaces/${ws}/invitations`)).status).toBe(404);
    expect((await as(gina).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'X' })).status).toBe(404);
    expect((await as(gina).get(`/api/projects/${other}/snapshot`)).status).toBe(404);
  });

  it('Gina (Technology) won’t find content outside of her release', async () => {
    // within: technology and stage visible
    for (const path of [...reads(C('tech')), ...reads(C('buehne'))]) expect([path, await status(gina, path)]).toEqual([path, 200]);
    // outside: General, program, team areas, also the team area within Release, third-party project
    for (const k of ['allg', 'prog', 'pers', 'intern']) for (const path of reads(C(k))) expect([k, path, await status(gina, path)]).toEqual([k, path, 404]);
    const lists = [
      `/api/projects/${pid}/snapshot`,
      `/api/projects/${pid}`,
      `/api/projects/${pid}/tasks`,
      `/api/projects/${pid}/tasks?state=done`,
      `/api/projects/${pid}/overview?today=2026-10-27`,
      `/api/projects/${pid}/areas`,
      `/api/projects/${pid}/files`,
      `/api/projects/${pid}/files/trash`,
      `/api/projects/${pid}/files/attachments`,
      `/api/projects/${pid}/pages`,
      `/api/projects/${pid}/pages/trash`,
      `/api/projects/${pid}/topics`,
      `/api/projects/${pid}/topics?state=resolved`,
      `/api/projects/${pid}/talk`,
      `/api/projects/${pid}/activity?limit=100`,
      `/api/projects/${pid}/table?state=all&limit=500`,
      `/api/projects/${pid}/calendar?from=2000-01-01&to=2000-02-01`,
      `/api/workspaces/${ws}/projects`,
      '/api/me/day',
      '/api/notifications',
      '/api/me',
    ];
    for (const path of lists) {
      const r = await as(gina).get(path);
      expect([path, r.status]).toEqual([path, 200]);
      expect([path, leaks(r.data)]).toEqual([path, []]);
    }
    expect((await as(gina).get(`/api/projects/${pid}/chat`)).status).toBe(404);
    const snap = (await as(gina).get(`/api/projects/${pid}/snapshot`)).data;
    expect(snap.project).toMatchObject({ role: 'guest', guest: { access: 'comment', wholeProject: false } });
    expect(snap.areas.map((a: { id: string }) => a.id).sort()).toEqual([A.technik, A.buehne].sort());
    expect(snap.members.every((m: { email: string }) => m.email === '')).toBe(true);
    expect(json((await as(gina).get(`/api/projects/${pid}/tasks`)).data)).toContain('TECH-Aufgabe');
    for (const w of ['ALLG', 'PROG', 'PERS', 'INTERN', 'CHAT', 'FREMD', 'Kommentar', 'Datei', 'Seite', 'Thema']) {
      const r = (await as(gina).get(`/api/search?q=${encodeURIComponent(w)}`)).data;
      expect([w, leaks(r)]).toEqual([w, []]);
    }
    // Gerd (whole project): sees general and chat, but no team areas
    expect(await status(gerd, `/api/tasks/${C('allg').task}`)).toBe(200);
    expect((await as(gerd).get(`/api/projects/${pid}/chat`)).status).toBe(200);
    for (const k of ['pers', 'intern']) for (const path of reads(C(k))) expect([k, path, await status(gerd, path)]).toEqual([k, path, 404]);
    expect(leaks((await as(gerd).get(`/api/projects/${pid}/snapshot`)).data, ['PERS-', 'INTERN-'])).toEqual([]);
    expect(leaks((await as(gerd).get('/api/search?q=Aufgabe')).data, ['PERS-', 'INTERN-', 'FREMD-'])).toEqual([]);
  });

  it('Approval Writing: Stairs work; guests delete, hire and never invite', async () => {
    const t = C('tech');
    const task = (await as(ana).get(`/api/tasks/${t.task}`)).data;
    for (const guest of [gerd, gina]) {
      const result = await as(guest).post(`/api/tasks/${t.task}/comments/complete`, {
        opId: op(), body: 'No permission to complete', expectedVersion: task.version,
      });
      expect(result.status).toBe(403);
    }
    // View: not writing anything (personal things already)
    expect((await as(gerd).post(`/api/tasks/${t.task}/comments`, { opId: op(), body: 'x' })).status).toBe(403);
    expect((await as(gerd).put(`/api/tasks/${t.task}/follow`, { opId: op(), on: true })).status).toBe(200);
    expect((await as(gerd).put(`/api/tasks/${t.task}/my-day`, { opId: op(), on: true })).status).toBe(200);
    expect((await as(gerd).post(`/api/projects/${pid}/chat`, { opId: op(), id: randomUUID(), body: 'x' })).status).toBe(403);
    // Comments, responses, reactions – no tasks
    expect((await as(gina).post(`/api/tasks/${t.task}/comments`, { opId: op(), body: 'Gina fragt' })).status).toBe(201);
    expect((await as(gina).post(`/api/topics/${t.topic}/posts`, { opId: op(), id: randomUUID(), body: 'Gina antwortet' })).status).toBe(201);
    expect((await as(gina).post(`/api/pages/${t.page}/comments`, { opId: op(), id: randomUUID(), body: 'Gina merkt an', quote: 'x' })).status).toBe(201);
    expect((await as(gina).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'x', listId: t.list })).status).toBe(403);
    expect((await as(gina).patch(`/api/tasks/${t.task}`, { opId: op(), expectedVersion: task.version, patch: { title: 'x' } })).status).toBe(403);
    // Edit (Edda, program): tasks, files, pages – in their release
    const pr = C('prog');
    const neu = await as(edda).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Edda plant' });
    expect(neu.status).toBe(201);
    expect(neu.data.listId).toBe(pr.list); // without list: first visible
    expect((await as(edda).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'x', listId: C('allg').list })).status).toBe(404);
    expect((await upload(edda, `/api/projects/${pid}/files?folder=${pr.folder}`, 'Plan.txt', 'x')).status).toBe(201);
    expect((await upload(edda, `/api/projects/${pid}/files`, 'Lose.txt', 'x')).status).toBe(422); // Top level = General
    expect((await as(edda).post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Edda Seite', parentId: pr.page })).status).toBe(201);
    expect((await as(edda).post(`/api/projects/${pid}/pages`, { opId: op(), title: 'x' })).status).toBe(422); // General
    expect((await as(edda).post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Edda Bereichsseite', areaId: A.programm })).status).toBe(201);
    // never: delete, set, invite, assign
    const forbidden: [string, Promise<{ status: number }>][] = [
      ['Aufgabe löschen', as(edda).del(`/api/tasks/${neu.data.id}`, { opId: op() })],
      ['Datei löschen', as(edda).del(`/api/files/${pr.file}`, { opId: op() })],
      ['Seite löschen', as(edda).del(`/api/pages/${pr.page}`, { opId: op() })],
      ['Ordner auflösen', as(edda).del(`/api/folders/${pr.folder}`, { opId: op() })],
      ['Checkliste löschen', as(edda).del(`/api/checklist/${pr.check}`, { opId: op() })],
      ['Kommentar löschen', as(gina).del(`/api/comments/${t.comment}`, { opId: op() })],
      ['Thema löschen', as(gina).del(`/api/topics/${t.topic}`, { opId: op() })],
      ['Liste anlegen', as(edda).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'x', areaId: A.programm })],
      ['Liste umbenennen', as(edda).patch(`/api/lists/${pr.list}`, { opId: op(), expectedVersion: 1, patch: { name: 'x' } })],
      ['Liste in Bereich', as(edda).put(`/api/lists/${pr.list}/area`, { opId: op(), areaId: null })],
      ['Abschnitt', as(edda).post(`/api/projects/${pid}/sections`, { opId: op(), listId: pr.list, name: 'x' })],
      ['Status', as(edda).post(`/api/projects/${pid}/statuses`, { opId: op(), name: 'x', category: 'open' })],
      ['Label', as(edda).post(`/api/projects/${pid}/labels`, { opId: op(), name: 'x', color: 'blue' })],
      ['Projekt einstellen', as(edda).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: 1, patch: { name: 'x' } })],
      ['Mitglied hinzufügen', as(edda).post(`/api/projects/${pid}/members`, { opId: op(), userId: gina.id })],
      ['Gast einladen', as(edda).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'x@y.test', access: 'view', wholeProject: true, areaIds: [] })],
      ['Bereich anlegen', as(edda).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'x', parentId: A.programm })],
      ['Bereich ändern', as(edda).patch(`/api/areas/${A.programm}`, { opId: op(), expectedVersion: 1, patch: { name: 'x' } })],
      ['Team beitreten', as(edda).put(`/api/areas/${A.programm}/members/${edda.id}`, { opId: op(), role: 'member' })],
      ['Anheften', as(edda).put(`/api/tasks/${neu.data.id}/pin`, { opId: op(), on: true })],
      ['Workspace einladen', as(edda).post(`/api/workspaces/${ws}/invitations`, { opId: op(), email: 'x@y.test', role: 'member' })],
    ];
    for (const [what, p] of forbidden) expect([what, [403, 404].includes((await p).status)]).toEqual([what, true]);
    // Order: Hidden remains unknown (404), even if the action for guests would be prohibited anyway
    expect((await as(gina).del(`/api/tasks/${C('allg').task}`, { opId: op() })).status).toBe(404);
    expect((await as(gina).del(`/api/tasks/${t.task}`, { opId: op() })).status).toBe(403);
    // Guests do not come into any team; adding as a member does not go
    expect((await as(ana).put(`/api/areas/${A.technik}/members/${gina.id}`, { opId: op(), role: 'member' })).status).toBe(422);
    expect((await as(ana).post(`/api/projects/${other}/members`, { opId: op(), userId: gina.id })).status).toBe(422);
    // Responsible: only those who see the area
    expect((await as(ana).patch(`/api/tasks/${pr.task}/assignees`, { opId: op(), add: [gina.id], remove: [] })).status).toBe(422);
    expect((await as(ana).patch(`/api/tasks/${pr.task}/assignees`, { opId: op(), add: [edda.id], remove: [] })).status).toBe(200);
  });

  it('Live and joint writing: only shared; levels also apply in the page room', async () => {
    const g = connect(gina);
    const e = connect(edda);
    await Promise.all([g.opened, e.opened]);
    const cursor = (await as(gina).get(`/api/projects/${pid}/snapshot`)).data.cursor;
    g.send({ type: 'subscribe', scope: { type: 'workspace', id: ws }, after: 0 });
    await g.until((m) => m.type === 'revoked' && m.scope.type === 'workspace');
    for (const x of [g, e]) x.send({ type: 'subscribe', scope: { type: 'project', id: pid }, after: 0 });
    await g.until((m) => m.type === 'subscribed');
    await e.until((m) => m.type === 'subscribed');
    // Subsequent delivery from 0: nothing from outside, no addresses
    expect(leaks(g.messages)).toEqual([]);
    expect(json(g.messages)).not.toContain('@werft.test');
    expect(cursor).toBeGreaterThan(0);
    // New outside is not coming, new inside already
    await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'ALLG-live', listId: C('allg').list });
    await as(ana).post(`/api/projects/${pid}/chat`, { opId: op(), id: randomUUID(), body: 'CHAT-live' });
    await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'TECH-live', listId: C('tech').list });
    await g.until((m) => m.type === 'event' && (m.event.payload as { title?: string })?.title === 'TECH-live');
    await new Promise((r) => setTimeout(r, 100));
    expect(leaks(g.messages)).toEqual([]);
    // Pages: Gina (Commenting) reads, does not write; outside not at all
    g.send({ type: 'y-join', pageId: C('allg').page, docId: null, sv: null });
    expect((await g.until((m) => (m.type === 'y-joined' || m.type === 'y-error') && m.pageId === C('allg').page)).type).toBe('y-error');
    g.send({ type: 'y-join', pageId: C('tech').page, docId: null, sv: null });
    expect((await g.until((m) => (m.type === 'y-joined' || m.type === 'y-error') && m.pageId === C('tech').page)).type).toBe('y-joined');
    g.send({ type: 'y-update', pageId: C('tech').page, update: Buffer.from([0, 0]).toString('base64'), seq: 1 });
    const err = await g.until((m) => m.type === 'y-error' && m.pageId === C('tech').page);
    expect(err.type === 'y-error' && err.message).toContain('nur lesen');
    // Change stage: Gina is now allowed to edit – and the change arrives live
    const gd = (await as(ana).get(`/api/projects/${pid}/guests`)).data.guests.find((x: { userId: string }) => x.userId === gina.id);
    await as(ana).patch(`/api/projects/${pid}/guests/${gina.id}`, { opId: op(), expectedVersion: gd.version, patch: { access: 'edit' } });
    await g.until((m) => m.type === 'event' && m.event.type === 'access.changed');
    expect((await as(gina).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'TECH-Gina', listId: C('tech').list })).status).toBe(201);
    g.sock.close();
    e.sock.close();
  });

  it('Change sharing, resolve area, remove guest: never more than shared', async () => {
    // Dissolve stage (sub-area of release): content moves to technology – remains visible
    await as(ana).del(`/api/areas/${A.buehne}`, { opId: op() });
    expect(await status(gina, `/api/tasks/${C('buehne').task}`)).toBe(200);
    // Edda loses access when the program is dissolved and its content moves to General
    await as(ana).del(`/api/areas/${A.programm}`, { opId: op() });
    expect(await status(edda, `/api/tasks/${C('prog').task}`)).toBe(404);
    expect((await as(edda).get(`/api/projects/${pid}/snapshot`)).data.lists).toEqual([]);
    // Gina on whole project: General and chat visible, team areas still not
    const gd = (await as(ana).get(`/api/projects/${pid}/guests`)).data.guests.find((x: { userId: string }) => x.userId === gina.id);
    expect(gd.areaIds).toEqual([A.technik]);
    await as(ana).patch(`/api/projects/${pid}/guests/${gina.id}`, { opId: op(), expectedVersion: gd.version, patch: { wholeProject: true } });
    expect(await status(gina, `/api/tasks/${C('allg').task}`)).toBe(200);
    expect(await status(gina, `/api/projects/${pid}/chat`)).toBe(200);
    expect(await status(gina, `/api/tasks/${C('pers').task}`)).toBe(404);
    // Existing guest in the second project: immediately at the same, without invitation
    const r = await as(ana).post(`/api/projects/${other}/guests`, { opId: op(), email: 'gina@extern.test', access: 'view', wholeProject: true, areaIds: [] });
    expect(r.status).toBe(201);
    expect(r.data.guest).toMatchObject({ userId: gina.id, access: 'view' });
    expect((await as(gina).get(`/api/workspaces/${ws}/projects`)).data.items).toHaveLength(2);
    // Remove: everything away, subscription ends
    const c = connect(gina);
    await c.opened;
    c.send({ type: 'subscribe', scope: { type: 'project', id: pid }, after: (await as(gina).get(`/api/projects/${pid}/snapshot`)).data.cursor });
    await c.until((m) => m.type === 'subscribed');
    await as(ana).del(`/api/projects/${pid}/members/${gina.id}`, { opId: op() });
    await c.until((m) => m.type === 'revoked');
    expect(await status(gina, `/api/tasks/${C('tech').task}`)).toBe(404);
    expect(await status(gina, `/api/projects/${pid}/snapshot`)).toBe(404);
    expect(leaks((await as(gina).get('/api/search?q=TECH')).data, ['TECH-'])).toEqual([]);
    c.sock.close();
    // Request for an invitation
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'neu@extern.test', access: 'view', wholeProject: true, areaIds: [] });
    expect((await as(ana).del(`/api/projects/${pid}/guest-invitations/${inv.data.invitation.id}`, { opId: op() })).status).toBe(200);
    expect((await client(app).get(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}`)).status).toBe(404);
  });
});
