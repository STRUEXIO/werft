import { afterAll, beforeAll, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import * as Y from 'yjs';
import type { ServerMessage } from '@werft/contracts';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/**
 * Paket P12 „Notizen und Dokumente“: Schema und Umwandlungen, Seitenbaum, gemeinsames Schreiben über den
 * WebSocket, Versionen mit Wiederherstellen, Kommentare an Textstellen mit Benachrichtigung, Export, Suche,
 * Papierkorb und Projektgrenzen.
 */
dbDescribe('Notizen', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let base: string;
  let close: () => Promise<void>;
  let ws: string;
  let ana: { cookie: string; id: string };
  let ben: { cookie: string; id: string };
  let cara: { cookie: string; id: string };
  let pid: string;
  const as = (u: { cookie: string }) => client(app, u.cookie);
  const c = () => as(ana);

  beforeAll(async () => {
    await resetDatabase();
    const { Hono } = await import('hono');
    const { serve } = await import('@hono/node-server');
    const { createNodeWebSocket } = await import('@hono/node-ws');
    const { wsHandlers } = await import('../src/platform/realtime.js');
    const { startEventListeners } = await import('../src/platform/events.js');
    const rooms = await import('../src/modules/docs/rooms.js');
    rooms.setRetryMs(50);
    await startEventListeners();
    app = await makeApp();
    const root = new Hono();
    const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app: root });
    root.get('/api/ws', upgradeWebSocket((ctx) => wsHandlers(ctx.req.raw.headers)));
    root.route('/', app as never);
    const server = serve({ fetch: root.fetch, port: 0, hostname: '127.0.0.1' });
    injectWebSocket(server);
    await new Promise((r) => server.once('listening', r));
    base = `127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => new Promise((r) => {
      (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
      server.close(() => r());
    });
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    cara = await inviteNewUser(app, admin, ws, 'cara@werft.test');
    pid = (await c().post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommercamp' })).data.id;
    await c().post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
  });

  afterAll(async () => close?.());

  /** Ein Browser im Raum: hält ein eigenes Y.Doc, schickt Änderungen und übernimmt die der anderen */
  function writer(user: { cookie: string }) {
    const messages: ServerMessage[] = [];
    const doc = new Y.Doc();
    const sock = new WebSocket(`ws://${base}/api/ws`, { headers: { cookie: user.cookie } } as never);
    let seq = 0;
    sock.onmessage = (e) => {
      const m = JSON.parse(String(e.data)) as ServerMessage;
      messages.push(m);
      if (m.type === 'y-joined' || m.type === 'y-update') Y.applyUpdate(doc, Buffer.from(m.update, 'base64'), 'remote');
    };
    const opened = new Promise((r) => (sock.onopen = r));
    const send = (m: unknown) => sock.send(JSON.stringify(m));
    const until = async (pred: (m: ServerMessage) => boolean, ms = 6000) => {
      const t0 = Date.now();
      for (;;) {
        const m = messages.find(pred);
        if (m) return m;
        if (Date.now() - t0 > ms) throw new Error(`Zeitüberschreitung, erhalten: ${JSON.stringify(messages.map((x) => x.type))}`);
        await new Promise((r) => setTimeout(r, 20));
      }
    };
    let pageId = '';
    doc.on('update', (u: Uint8Array, origin: unknown) => {
      if (origin === 'remote' || !pageId) return;
      send({ type: 'y-update', pageId, update: Buffer.from(u).toString('base64'), seq: ++seq });
    });
    return {
      doc,
      messages,
      until,
      send,
      async join(id: string) {
        await opened;
        pageId = id;
        messages.length = 0;
        send({ type: 'y-join', pageId: id, docId: null, sv: null });
        return until((m) => (m.type === 'y-joined' || m.type === 'y-error') && m.pageId === id);
      },
      /** Absatz ans Ende schreiben (so wie y-prosemirror Absätze ablegt) */
      write(text: string) {
        const p = new Y.XmlElement('paragraph');
        p.insert(0, [new Y.XmlText(text)]);
        const frag = doc.getXmlFragment('default');
        frag.insert(frag.length, [p]);
      },
      text: () => doc.getXmlFragment('default').toString(),
      seq: () => seq,
      close: () => sock.close(),
    };
  }

  it('Schema: jeder Knotentyp übersteht Yjs → HTML/Text/Markdown/Word; unsichere Links und Bilder fliegen raus', async () => {
    const rt = await import('../src/modules/docs/richtext.js');
    const json = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Anreise' }] },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'fett', marks: [{ type: 'bold' }] },
            { type: 'text', text: ' und ' },
            { type: 'text', text: 'Link', marks: [{ type: 'link', attrs: { href: 'https://example.org' } }] },
            { type: 'text', text: ' böse', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] },
            { type: 'text', text: ' markiert', marks: [{ type: 'comment', attrs: { threadId: '11111111-1111-4111-8111-111111111111' } }] },
          ],
        },
        { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Zelte' }] }] }] },
        { type: 'orderedList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Erstens' }] }] }] },
        { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Bus buchen' }] }] }] },
        { type: 'blockquote', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Zitat' }] }] },
        { type: 'codeBlock', content: [{ type: 'text', text: 'x = 1' }] },
        { type: 'horizontalRule' },
        { type: 'image', attrs: { src: 'javascript:alert(1)' } },
        {
          type: 'table',
          content: [
            { type: 'tableRow', content: [{ type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Tag' }] }] }] },
            { type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Montag' }] }] }] },
          ],
        },
      ],
    };
    const doc = new Y.Doc();
    Y.applyUpdate(doc, rt.jsonToState(json));
    const back = rt.docToJson(doc);
    const html = rt.jsonToHtml(back);
    expect(html).toContain('<h2>Anreise</h2>');
    expect(html).toContain('href="https://example.org"');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('data-thread-id="11111111-1111-4111-8111-111111111111"');
    expect(html).toContain('<table');
    expect(html).not.toContain('<img');
    const text = rt.jsonToText(back);
    expect(text).toContain('Bus buchen');
    expect(text).toContain('Tag');
    const md = rt.jsonToMarkdown(back, 'Plan');
    expect(md).toMatch(/^# Plan/);
    expect(md).toContain('## Anreise');
    expect(md).toContain('- [x] Bus buchen');
    expect(md).toContain('[Link](https://example.org)');
    const docx = await rt.jsonToDocx(back, 'Plan', async () => null);
    expect(docx.subarray(0, 2).toString()).toBe('PK');
    // Bildmaße für Word
    const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000280000001e0', 'hex');
    expect(rt.imageSize(Buffer.concat([png, Buffer.alloc(8)]))).toEqual({ width: 640, height: 480 });
  });

  it('Seitenbaum: anlegen, Unterseite, umbenennen mit Version, verschieben ohne Zyklus', async () => {
    const opId = op();
    const a = await c().post(`/api/projects/${pid}/pages`, { opId, title: 'Protokolle' });
    expect(a.status).toBe(201);
    expect(a.data).toMatchObject({ title: 'Protokolle', parentId: null, createdBy: ana.id });
    expect((await c().post(`/api/projects/${pid}/pages`, { opId, title: 'Protokolle' })).data.id).toBe(a.data.id);
    const b = (await c().post(`/api/projects/${pid}/pages`, { opId: op(), parentId: a.data.id })).data;
    expect(b).toMatchObject({ title: 'Ohne Titel', parentId: a.data.id });
    const r = await c().patch(`/api/pages/${b.id}`, { opId: op(), expectedVersion: b.version, patch: { title: 'Treffen 1' } });
    expect(r.data.title).toBe('Treffen 1');
    expect((await c().patch(`/api/pages/${b.id}`, { opId: op(), expectedVersion: b.version, patch: { title: 'X' } })).status).toBe(409);
    expect((await c().post(`/api/pages/${a.data.id}/move`, { opId: op(), expectedVersion: a.data.version, parentId: b.id })).status).toBe(422);
    const moved = await c().post(`/api/pages/${b.id}/move`, { opId: op(), expectedVersion: r.data.version, parentId: null, beforeId: a.data.id });
    expect(moved.data.parentId).toBeNull();
    const items = (await c().get(`/api/projects/${pid}/pages`)).data.items;
    expect(items.map((p: { title: string }) => p.title)).toEqual(['Treffen 1', 'Protokolle']);
  });

  it('gemeinsames Schreiben: Änderungen kommen live an, werden gespeichert und bestätigt; Mitschreibende', async () => {
    const page = (await c().post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Packliste' })).data;
    const a = writer(ana);
    const b = writer(ben);
    expect((await a.join(page.id)).type).toBe('y-joined');
    expect((await b.join(page.id)).type).toBe('y-joined');
    a.write('Schlafsack');
    await new Promise((r) => setTimeout(r, 100));
    b.write('Taschenlampe');
    const ok = async (w: ReturnType<typeof writer>) => w.until((m) => m.type === 'y-saved' && m.seq >= w.seq() && w.seq() > 0);
    await b.until(() => b.text().includes('Schlafsack'));
    await a.until(() => a.text().includes('Taschenlampe'));
    a.send({ type: 'y-flush', pageId: page.id });
    await ok(a);
    await ok(b);
    const detail = (await c().get(`/api/pages/${page.id}`)).data;
    expect([...detail.contributors].sort()).toEqual([ana.id, ben.id].sort());
    const md = await app.request(`/api/pages/${page.id}/export?format=md`, { headers: { cookie: ana.cookie } });
    const body = await md.text();
    expect(body).toContain('Schlafsack');
    expect(body).toContain('Taschenlampe');
    expect(md.headers.get('content-disposition')).toContain('Packliste.md');
    // Erste Speicherung legt eine automatische Version an
    expect((await c().get(`/api/pages/${page.id}/versions`)).data.items[0]).toMatchObject({ number: 1, kind: 'auto' });
    a.close();
    b.close();
  });

  it('Fremde und Nicht-Mitglieder kommen nicht in den Raum; gelöschte Seiten auch nicht', async () => {
    const page = (await c().post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Geheim' })).data;
    const x = writer(cara);
    const m = await x.join(page.id);
    expect(m).toMatchObject({ type: 'y-error', fatal: true });
    x.close();
    expect((await as(cara).get(`/api/pages/${page.id}`)).status).toBe(404);
    expect((await as(cara).get(`/api/pages/${page.id}/export?format=md`)).status).toBe(404);
    expect((await as(cara).get(`/api/projects/${pid}/pages`)).status).toBe(404);
    // Wer drin ist, fliegt beim Löschen hinaus
    const a = writer(ana);
    await a.join(page.id);
    await c().del(`/api/pages/${page.id}`, { opId: op() });
    await a.until((mm) => mm.type === 'y-reset');
    expect((await a.join(page.id)).type).toBe('y-error');
    a.close();
  });

  it('Versionen: von Hand sichern, vergleichen, wiederherstellen (vorher gesichert, alle beginnen neu)', async () => {
    const page = (await c().post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Konzept' })).data;
    const a = writer(ana);
    await a.join(page.id);
    a.write('Erste Fassung');
    a.send({ type: 'y-flush', pageId: page.id });
    await a.until((m) => m.type === 'y-saved' && m.seq >= 1);
    const v = await c().post(`/api/pages/${page.id}/versions`, { opId: op(), label: 'Entwurf' });
    expect(v.data).toMatchObject({ kind: 'manual', label: 'Entwurf' });
    a.write('Zweiter Absatz');
    // Version sichern speichert vorher den offenen Raum
    const v2 = await c().post(`/api/pages/${page.id}/versions`, { opId: op() });
    const d = (await c().get(`/api/pages/${page.id}/versions/${v.data.id}`)).data;
    expect(d.text).toBe('Erste Fassung');
    expect(d.currentText).toBe('Erste Fassung\nZweiter Absatz');
    const r = await c().post(`/api/pages/${page.id}/versions/${v.data.id}/restore`, { opId: op() });
    expect(r.data.restored).toBe(v.data.number);
    await a.until((m) => m.type === 'y-reset');
    const list = (await c().get(`/api/pages/${page.id}/versions`)).data.items;
    expect(list[0]).toMatchObject({ kind: 'restore', number: v2.data.number + 1 });
    // Neu betreten: neues Dokument (fresh), Inhalt der Version
    a.messages.length = 0;
    const fresh = writer(ana);
    const j = await fresh.join(page.id);
    expect(j).toMatchObject({ type: 'y-joined', fresh: true });
    expect(fresh.text()).toContain('Erste Fassung');
    expect(fresh.text()).not.toContain('Zweiter');
    a.close();
    fresh.close();
  });

  it('Kommentare: an Textstellen, Antworten, Erwähnung benachrichtigt, nur eigene bearbeiten, Thread erledigen', async () => {
    const page = (await c().post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Ablauf' })).data;
    const root = crypto.randomUUID();
    const r = await as(ben).post(`/api/pages/${page.id}/comments`, { opId: op(), id: root, body: `Passt das, <@${ana.id}>?`, quote: 'Ankunft 9 Uhr' });
    expect(r.status).toBe(201);
    expect(r.data).toMatchObject({ threadId: root, quote: 'Ankunft 9 Uhr', authorId: ben.id });
    const inbox = (await c().get('/api/notifications')).data.items;
    expect(inbox[0]).toMatchObject({ kind: 'mention', pageId: page.id, title: 'Ablauf' });
    const reply = await c().post(`/api/pages/${page.id}/comments`, { opId: op(), id: crypto.randomUUID(), threadId: root, body: 'Ja.' });
    expect(reply.data.threadId).toBe(root);
    expect((await as(ben).get('/api/notifications')).data.items[0]).toMatchObject({ kind: 'comment', pageId: page.id });
    expect((await as(ben).patch(`/api/page-comments/${reply.data.id}`, { opId: op(), expectedVersion: 1, patch: { body: 'Nein' } })).status).toBe(403);
    expect((await as(ben).patch(`/api/page-comments/${reply.data.id}`, { opId: op(), expectedVersion: 1, patch: { resolved: true } })).status).toBe(422);
    const done = await as(ben).patch(`/api/page-comments/${root}`, { opId: op(), expectedVersion: 1, patch: { resolved: true } });
    expect(done.data.resolvedBy).toBe(ben.id);
    expect((await c().get(`/api/pages/${page.id}`)).data.openComments).toBe(0);
    // Löschen: Projektleitung darf fremde, der erste Kommentar nimmt den Thread mit
    await c().del(`/api/page-comments/${root}`, { opId: op() });
    expect((await c().get(`/api/pages/${page.id}/comments`)).data.items).toEqual([]);
    expect((await as(cara).get(`/api/pages/${page.id}/comments`)).status).toBe(404);
  });

  it('Bilder: nur Rasterbilder, eingebettet mit Sandbox; Word-Export bindet sie ein', async () => {
    const page = (await c().post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Bilder' })).data;
    const up = (type: string, body: Uint8Array) =>
      Promise.resolve(
        app.request(`/api/pages/${page.id}/assets?opId=${op()}`, {
          method: 'POST',
          headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'content-type': type, 'x-werft-upload': '1' },
          body: body as BodyInit,
        }),
      ).then(async (res) => ({ status: res.status, data: await res.json() }));
    expect((await up('image/svg+xml', new TextEncoder().encode('<svg/>'))).status).toBe(422);
    const png = new Uint8Array(Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d494844520000001000000010', 'hex'), Buffer.alloc(32)]));
    const r = await up('image/png', png);
    expect(r.status).toBe(201);
    expect(r.data.src).toBe(`/api/doc-assets/${r.data.id}`);
    const get = await app.request(r.data.src, { headers: { cookie: ana.cookie } });
    expect(get.headers.get('content-type')).toBe('image/png');
    expect(get.headers.get('content-security-policy')).toContain('sandbox');
    expect((await app.request(r.data.src, { headers: { cookie: cara.cookie } })).status).toBe(404);
    const docx = await app.request(`/api/pages/${page.id}/export?format=docx`, { headers: { cookie: ana.cookie } });
    expect(docx.headers.get('content-type'), await docx.clone().text()).toContain('wordprocessingml');
  });

  it('0.309: Druckansicht und PDF im Corporate Design des Projekts', async () => {
    const page = (await c().post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Gestaltet' })).data;
    const html = (await as(ana).get(`/api/pages/${page.id}/export?format=html`)).data;
    expect(html.brand.color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(html.brand.footer).toMatch(/Stand \d{2}\.\d{2}\.\d{4}$/);
    const pdf = await app.request(`/api/pages/${page.id}/export?format=pdf`, { headers: { cookie: ana.cookie } });
    // with LibreOffice a PDF, without it a clear 422 – never a broken file
    if (pdf.status === 200) expect(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');
    else expect(pdf.status).toBe(422);
    expect((await as(cara).get(`/api/pages/${page.id}/export?format=pdf`)).status).toBe(404);
  });

  it('Videos: Typprüfung, Teilabruf und dieselben Zugriffsrechte für jeden Abruf', async () => {
    const page = (await c().post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Videos' })).data;
    const headers = { cookie: ana.cookie, origin: 'http://localhost:3999', 'content-type': 'video/mp4', 'x-werft-upload': '1' };
    const fake = await app.request(`/api/pages/${page.id}/assets?opId=${op()}`, { method: 'POST', headers, body: '<html>Kein Video</html>' });
    expect(fake.status).toBe(422);
    const bytes = Buffer.concat([Buffer.from('000000186674797069736f6d', 'hex'), Buffer.alloc(100)]);
    const uploadUrl = `/api/pages/${page.id}/assets?opId=${op()}`;
    const uploaded = await app.request(uploadUrl, { method: 'POST', headers, body: bytes });
    expect(uploaded.status).toBe(201);
    const a = await uploaded.json();
    const retry = await app.request(uploadUrl, { method: 'POST', headers, body: bytes });
    expect(await retry.json()).toEqual(a);
    const part = await app.request(a.src, { headers: { cookie: ana.cookie, range: 'bytes=4-11' } });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe(`bytes 4-11/${bytes.length}`);
    expect(Buffer.from(await part.arrayBuffer())).toEqual(bytes.subarray(4, 12));
    expect((await app.request(a.src, { headers: { cookie: ana.cookie, range: 'bytes=999-' } })).status).toBe(416);
    expect((await app.request(a.src, { headers: { cookie: cara.cookie, range: 'bytes=0-1' } })).status).toBe(404);
    expect((await app.request(a.src, { headers: { range: 'bytes=0-1' } })).status).not.toBe(206);
  });

  it('Suche findet Seiten (Titel und Inhalt) nur mit zugeschalteten Notizen', async () => {
    let s = (await c().get('/api/search?q=Taschenlampe')).data;
    expect(s.pages).toEqual([]);
    const p = (await c().get(`/api/projects/${pid}`)).data;
    await c().patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['docs'] } });
    s = (await c().get('/api/search?q=Taschenlampe')).data;
    expect(s.pages).toEqual([expect.objectContaining({ title: 'Packliste', excerpt: expect.stringContaining('Taschenlampe') })]);
    expect((await c().get('/api/search?q=Packliste')).data.pages[0]).toMatchObject({ title: 'Packliste', excerpt: null });
    expect((await as(cara).get('/api/search?q=Taschenlampe')).data.pages).toEqual([]);
  });

  it('Papierkorb: mit Unterseiten löschen, zurückholen, nach der Frist endgültig weg', async () => {
    const top = (await c().post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Alt' })).data;
    const sub = (await c().post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Alt-Unter', parentId: top.id })).data;
    await c().del(`/api/pages/${top.id}`, { opId: op() });
    const pages = (await c().get(`/api/projects/${pid}/pages`)).data.items;
    expect(pages.some((x: { id: string }) => x.id === sub.id)).toBe(false);
    expect((await c().get(`/api/projects/${pid}/pages/trash`)).data.items.map((x: { id: string }) => x.id)).toContain(top.id);
    await c().post(`/api/pages/${top.id}/restore`, { opId: op() });
    expect((await c().get(`/api/projects/${pid}/pages`)).data.items.some((x: { id: string }) => x.id === sub.id)).toBe(true);
    await c().del(`/api/pages/${top.id}`, { opId: op() });
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq, sql } = await import('drizzle-orm');
    const { purgeArchived } = await import('../src/modules/docs/service.js');
    expect(await purgeArchived(30)).toBe(0);
    await db.update(schema.docPage).set({ archivedAt: sql`now() - interval '31 days'` }).where(eq(schema.docPage.id, top.id));
    expect(await purgeArchived(30)).toBe(1);
    expect((await c().get(`/api/pages/${sub.id}`)).status).toBe(404);
  });
});
