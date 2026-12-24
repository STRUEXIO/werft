import { afterAll, beforeAll, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import * as Y from 'yjs';
import type { ServerMessage } from '@werft/contracts';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Paket P22 „Mitschreiben per Link“: Wer einen Mitschreib-Link hat, schreibt an genau dieser Seite live mit – ohne
 * Konto, mit Namen. Gespeichert wie bei Mitgliedern (Versionen als Rückweg), zugeordnet als „~Name“. Zurückziehen,
 * neues Passwort oder „nur lesen“ werfen sofort hinaus.
 */
dbDescribe('Mitschreiben per Link', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let base = '';
  let close: () => Promise<void>;
  let ws: string;
  let ana: User;
  let pid: string;
  let page: string;
  let other: string;
  const as = (u: User) => client(app, u.cookie);
  const tokenOf = (url: string) => new URL(url).pathname.split('/').pop()!;

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const { Hono } = await import('hono');
    const { serve } = await import('@hono/node-server');
    const { createNodeWebSocket } = await import('@hono/node-ws');
    const { wsHandlers } = await import('../src/platform/realtime.js');
    const { linkCollabHandlers } = await import('../src/modules/shares/collab.js');
    const { config } = await import('../src/app/config.js');
    const { startEventListeners } = await import('../src/platform/events.js');
    await startEventListeners();
    const root = new Hono();
    const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app: root });
    root.get('/api/ws', upgradeWebSocket((ctx) => wsHandlers(ctx.req.raw.headers)));
    root.get(
      '/api/s/:token/collab',
      upgradeWebSocket((ctx) => linkCollabHandlers(ctx.req.param('token')!, ctx.req.query('p') || undefined, ctx.req.query('name'), ctx.req.header('origin'), config.publicUrl)),
    );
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
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommercamp' })).data.id;
    page = randomUUID();
    other = randomUUID();
    await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), id: page, title: 'Programm' });
    await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), id: other, title: 'Intern' });
  });

  afterAll(async () => close?.());

  /** Ein Browser im Raum – mit Konto (/api/ws) oder über einen Link (/api/s/:token/collab) */
  function writer(opts: { cookie?: string; link?: { token: string; name: string; pass?: string } }) {
    const messages: ServerMessage[] = [];
    const doc = new Y.Doc();
    const url = opts.link
      ? `ws://${base}/api/s/${opts.link.token}/collab?name=${encodeURIComponent(opts.link.name)}${opts.link.pass ? `&p=${encodeURIComponent(opts.link.pass)}` : ''}`
      : `ws://${base}/api/ws`;
    const sock = new WebSocket(url, { headers: opts.cookie ? { cookie: opts.cookie } : {} } as never);
    let seq = 0;
    let closedWith = 0;
    sock.onclose = (e) => (closedWith = e.code);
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
      messages,
      until,
      send,
      closed: () => closedWith,
      async join(id: string) {
        await opened;
        pageId = id;
        messages.length = 0;
        send({ type: 'y-join', pageId: id, docId: null, sv: null });
        return until((m) => (m.type === 'y-joined' || m.type === 'y-error') && m.pageId === id);
      },
      write(text: string) {
        const p = new Y.XmlElement('paragraph');
        p.insert(0, [new Y.XmlText(text)]);
        const frag = doc.getXmlFragment('default');
        frag.insert(frag.length, [p]);
      },
      text: () => doc.getXmlFragment('default').toString(),
      seq: () => seq,
      sock,
    };
  }

  it('Mitschreib-Link: nur für Seiten; ohne Konto live mit Mitgliedern, gespeichert und zugeordnet', async () => {
    const t = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'x' })).data.id;
    expect((await as(ana).post(`/api/projects/${pid}/shares`, { opId: op(), kind: 'task', targetId: t, edit: true })).status).toBe(422);
    const link = (await as(ana).post(`/api/projects/${pid}/shares`, { opId: op(), kind: 'page', targetId: page, edit: true })).data;
    expect(link.edit).toBe(true);
    // öffentliche Ansicht kündigt Mitschreiben an und setzt das Bild-Cookie (nur für /api/doc-assets)
    const v = await app.request(`/api/s/${tokenOf(link.url)}`);
    const body = await v.json();
    expect(body.page).toMatchObject({ edit: true, pageId: page });
    expect(v.headers.get('set-cookie')).toMatch(/werft_s=.*Path=\/api\/doc-assets.*HttpOnly/i);

    const member = writer({ cookie: ana.cookie });
    const guest = writer({ link: { token: tokenOf(link.url), name: 'Petra Presse' } });
    expect((await member.join(page)).type).toBe('y-joined');
    expect((await guest.join(page)).type).toBe('y-joined');
    guest.write('Grußwort der Presse');
    await member.until(() => member.text().includes('Grußwort der Presse'));
    member.write('Programmpunkt 1');
    await guest.until(() => guest.text().includes('Programmpunkt 1'));
    guest.send({ type: 'y-flush', pageId: page });
    await guest.until((m) => m.type === 'y-saved' && m.seq >= guest.seq());
    const d = (await as(ana).get(`/api/pages/${page}`)).data;
    expect(d.contributors).toContain('~Petra Presse');
    // andere Seite über denselben Link: nein
    const g2 = writer({ link: { token: tokenOf(link.url), name: 'Petra Presse' } });
    expect((await g2.join(other)).type).toBe('y-error');
    // Protokoll nennt den Namen
    const log = (await as(ana).get(`/api/shares/${link.id}`)).data.log;
    expect(log.some((x: { result: string; name?: string }) => x.result === 'edit' && x.name === 'Petra Presse')).toBe(true);
    // zuletzt über Link bearbeitet (wenn die Presse zuletzt schrieb)
    guest.write('Schlusswort');
    guest.send({ type: 'y-flush', pageId: page });
    await guest.until((m) => m.type === 'y-saved' && m.seq >= guest.seq());
    const p = (await as(ana).get(`/api/pages/${page}`)).data;
    expect(p).toMatchObject({ updatedBy: null, updatedByLink: 'Petra Presse' });
    member.sock.close();
    guest.sock.close();
    g2.sock.close();
  });

  it('Nur-lesen-Link und ohne Namen: nicht schreiben; Zurückziehen und Passwort werfen sofort hinaus', async () => {
    const link = (await as(ana).post(`/api/projects/${pid}/shares`, { opId: op(), kind: 'page', targetId: page, edit: true })).data;
    const token = tokenOf(link.url);
    const noName = writer({ link: { token, name: '' } });
    await new Promise((r) => setTimeout(r, 300));
    expect(noName.closed()).toBe(4400);
    const g = writer({ link: { token, name: 'Rita' } });
    expect((await g.join(page)).type).toBe('y-joined');
    // auf „nur lesen“ umstellen: hinausgeworfen; neu beitreten geht, schreiben nicht
    await as(ana).patch(`/api/shares/${link.id}`, { opId: op(), patch: { edit: false } });
    await g.until((m) => m.type === 'y-error' && m.fatal);
    const r = writer({ link: { token, name: 'Rita' } });
    expect((await r.join(page)).type).toBe('y-joined');
    r.write('darf nicht');
    await r.until((m) => m.type === 'y-error' && !m.fatal && /nur lesen/.test(m.message));
    // Passwort setzen: ohne Ausweis kein Zutritt
    await as(ana).patch(`/api/shares/${link.id}`, { opId: op(), patch: { edit: true, password: 'presse26' } });
    await r.until((m) => m.type === 'y-error' && m.fatal);
    const noPass = writer({ link: { token, name: 'Rita' } });
    expect((await noPass.join(page)).type).toBe('y-error');
    const pass = (await client(app).post(`/api/s/${token}/unlock`, { password: 'presse26' })).data.pass;
    const withPass = writer({ link: { token, name: 'Rita', pass } });
    expect((await withPass.join(page)).type).toBe('y-joined');
    // zurückziehen: sofort draußen
    await as(ana).del(`/api/shares/${link.id}`, { opId: op() });
    await withPass.until((m) => m.type === 'y-error' && m.fatal);
    const again = writer({ link: { token, name: 'Rita', pass } });
    expect((await again.join(page)).type).toBe('y-error');
    for (const w of [noName, g, r, noPass, withPass, again]) w.sock.close();
  });

  it('Versionen nennen Link-Bearbeiter; Wiederherstellen ist der Rückweg', async () => {
    const versions = (await as(ana).get(`/api/pages/${page}/versions`)).data.items as { id: string; authors: string[] }[];
    expect(versions.length).toBeGreaterThan(0);
    expect(versions.some((x) => x.authors.includes('~Petra Presse'))).toBe(true);
    const v = versions.at(-1)!;
    const p = (await as(ana).get(`/api/pages/${page}`)).data;
    expect((await as(ana).post(`/api/pages/${page}/versions/${v.id}/restore`, { opId: op(), expectedVersion: p.version })).status).toBe(200);
  });
});
