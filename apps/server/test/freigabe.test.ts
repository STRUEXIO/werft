import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { beforeAll, expect, it } from 'vitest';
import { addDays, todayIn } from '@werft/domain';
import { config } from '../src/app/config.js';
import { db, schema } from '../src/platform/db/index.js';
import { resetRateLimits } from '../src/platform/ratelimit.js';
import { jsonToHtml, jsonToState, jsonToText } from '../src/modules/docs/richtext.js';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Paket P20 „Freigabelinks“: Seite, Datei oder Aufgabe ohne Konto lesbar – Ablauf, Passwort, Widerruf, Protokoll,
 * Projekteinstellung „wer darf teilen“, nie aus Bereichen „nur fürs Team“, keine Gäste.
 */
dbDescribe('Freigabelinks', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let gina: User;
  let pid: string;
  let page: string;
  let other: string;
  let img: string;
  let task: string;
  let file: string;
  let pic: string;
  const today = todayIn(config.timeZone);
  const as = (u: User) => client(app, u.cookie);
  const anon = () => client(app);
  const pathOf = (url: string) => new URL(url).pathname;
  const pub = async (url: string, pass?: string) => {
    const r = await app.request(`/api${pathOf(url)}`, { headers: pass ? { 'x-share-pass': pass } : {} });
    return { status: r.status, data: await r.json().catch(() => null), res: r };
  };
  const share = (u: User, kind: string, targetId: string, extra: Record<string, unknown> = {}) => as(u).post(`/api/projects/${pid}/shares`, { opId: op(), kind, targetId, ...extra });
  const upload = (u: User, url: string, name: string, body: string | Uint8Array, type = 'text/plain') =>
    Promise.resolve(
      app.request(`${url}${url.includes('?') ? '&' : '?'}opId=${op()}`, {
        method: 'POST',
        headers: { cookie: u.cookie, origin: 'http://localhost:3999', 'content-type': type, 'x-file-name': encodeURIComponent(name), 'x-werft-upload': '1' },
        body: body as BodyInit,
      }),
    ).then(async (r) => ({ status: r.status, data: await r.json() }));
  const png = new Uint8Array(Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d494844520000001000000010', 'hex'), Buffer.alloc(32)]));

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommercamp' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const t = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Packliste prüfen', dueDate: '2026-12-01', assigneeIds: [ben.id] })).data;
    task = t.id;
    await as(ana).post(`/api/tasks/${task}/checklist`, { opId: op(), text: 'Schlafsack' });
    await as(ana).post(`/api/tasks/${task}/comments`, { opId: op(), body: 'interner Kommentar' });
    page = randomUUID();
    await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), id: page, title: 'Infos für Eltern' });
    other = randomUUID();
    await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), id: other, title: 'Andere Seite' });
    img = (await upload(ana, `/api/pages/${page}/assets`, 'b.png', png, 'image/png')).data.id;
    const otherImg = (await upload(ana, `/api/pages/${other}/assets`, 'c.png', png, 'image/png')).data.id;
    const json = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Anreise um 9 Uhr', marks: [{ type: 'comment', attrs: { threadId: 'x' } }] }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Aufgabe', marks: [{ type: 'link', attrs: { href: `/p/${pid}?aufgabe=${task}` } }] }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Website', marks: [{ type: 'link', attrs: { href: 'https://natec.de' } }] }] },
        { type: 'image', attrs: { src: `/api/doc-assets/${img}` } },
      ],
    };
    await db.update(schema.docContent).set({ state: Buffer.from(jsonToState(json)), html: jsonToHtml(json), text: jsonToText(json) }).where(eq(schema.docContent.pageId, page));
    expect(otherImg).toBeTruthy();
    pic = otherImg;
    file = (await upload(ana, `/api/projects/${pid}/files`, 'Anmeldung.txt', 'Formular-Inhalt')).data.file.id;
    const g = (await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'gina@extern.test', access: 'edit', wholeProject: true, areaIds: [] })).data;
    const acc = await anon().post(`/api/invitations/${g.acceptUrl.split('/').pop()}/accept`, { name: 'Gina Gast', password: 'geheim-1234' });
    const cookie = cookieFrom(acc.res);
    gina = { cookie, id: (await client(app, cookie).get('/api/me')).data.user.id };
  });

  it('Seite teilen: ohne Konto lesbar, Bilder über den Link, interne Links als Text, keine Kommentarmarken', async () => {
    const r = await share(ana, 'page', page);
    expect(r.status).toBe(201);
    expect(r.data).toMatchObject({ kind: 'page', title: 'Infos für Eltern', hasPassword: false, expiresOn: null, accessCount: 0, canManage: true });
    expect(r.data.url).toMatch(/\/s\/[A-Za-z0-9_-]{30,}$/);
    const v = await pub(r.data.url);
    expect(v.status).toBe(200);
    expect(v.res.headers.get('x-robots-tag')).toContain('noindex');
    expect(v.data).toMatchObject({ kind: 'page', title: 'Infos für Eltern', project: 'Sommercamp' });
    expect(v.data.page.html).toContain('Anreise um 9 Uhr');
    expect(v.data.page.html).toContain('href="https://natec.de"');
    expect(v.data.page.html).not.toContain('/p/');
    expect(v.data.page.html).not.toContain('data-thread-id');
    expect(v.data.page.html).not.toContain('/api/doc-assets/');
    const src = /src="([^"]+)"/.exec(v.data.page.html)![1]!;
    expect(src).toBe(`/api${pathOf(r.data.url)}/assets/${img}`);
    expect((await app.request(src)).status).toBe(200);
    // Bild einer anderen Seite gibt es über diesen Link nicht
    expect((await app.request(`/api${pathOf(r.data.url)}/assets/${pic}`)).status).toBe(404);
    // Mitglieder sehen den Link (zum erneuten Kopieren), Zähler und Protokoll
    const list = (await as(ben).get(`/api/projects/${pid}/shares?target=${page}`)).data.items;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ url: r.data.url, accessCount: 1, canManage: false, createdByName: expect.any(String) });
    expect(list[0].log.map((x: { result: string }) => x.result)).toEqual(['view']);
  });

  it('Aufgabe und Datei teilen: nur das Nötigste, Download zählt', async () => {
    const t = (await share(ana, 'task', task)).data;
    const v = (await pub(t.url)).data;
    expect(v).toMatchObject({ kind: 'task', title: 'Packliste prüfen', task: { dueDate: '2026-12-01', done: false, checklist: [{ text: 'Schlafsack', done: false }] } });
    expect(JSON.stringify(v)).not.toContain('interner Kommentar');
    expect(JSON.stringify(v)).not.toContain(ben.id);
    const f = (await share(ben, 'file', file)).data;
    const fv = (await pub(f.url)).data;
    expect(fv.file).toMatchObject({ mime: 'text/plain', image: false, previewUrl: null });
    const dl = await app.request(fv.file.downloadUrl);
    expect(dl.headers.get('content-disposition')).toContain('attachment');
    expect(await dl.text()).toBe('Formular-Inhalt');
    const after = (await as(ana).get(`/api/shares/${f.id}`)).data;
    expect(after.accessCount).toBe(2);
    expect(after.log.map((x: { result: string }) => x.result)).toEqual(['download', 'view']);
  });

  it('Passwort: erst entsperren, falsches wird protokolliert und gebremst; Ausweis gilt für Bilder und Download', async () => {
    const r = (await share(ana, 'page', page, { password: 'zelt2026' })).data;
    expect(r.hasPassword).toBe(true);
    const locked = await pub(r.url);
    expect(locked.status).toBe(401);
    expect(locked.data.code).toBe('password_required');
    expect(JSON.stringify(locked.data)).not.toContain('Infos für Eltern');
    const wrong = await anon().post(`/api${pathOf(r.url)}/unlock`, { password: 'falsch' });
    expect(wrong.status).toBe(403);
    const ok = await anon().post(`/api${pathOf(r.url)}/unlock`, { password: 'zelt2026' });
    expect(ok.status).toBe(200);
    const v = await pub(r.url, ok.data.pass);
    expect(v.status).toBe(200);
    const src = /src="([^"]+)"/.exec(v.data.page.html)![1]!;
    expect(src).toContain('?p=');
    expect((await app.request(src)).status).toBe(200);
    expect((await pub(r.url, `${ok.data.pass}x`)).status).toBe(401);
    const log = (await as(ana).get(`/api/shares/${r.id}`)).data.log.map((x: { result: string }) => x.result);
    expect(log).toEqual(['view', 'denied']);
    // neues Passwort: alter Ausweis gilt nicht mehr
    await as(ana).patch(`/api/shares/${r.id}`, { opId: op(), patch: { password: 'neu-2026' } });
    expect((await pub(r.url, ok.data.pass)).status).toBe(401);
    // Raten wird gebremst
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await anon().post(`/api${pathOf(r.url)}/unlock`, { password: `x${i}` })).status;
    expect(last).toBe(429);
    await resetRateLimits();
    // ohne Passwort wieder offen
    await as(ana).patch(`/api/shares/${r.id}`, { opId: op(), patch: { password: null } });
    expect((await pub(r.url)).status).toBe(200);
  });

  it('Ablauf, Widerruf, neuer Link; nur wer ihn erzeugt hat oder die Leitung ändert', async () => {
    expect((await share(ana, 'task', task, { expiresOn: addDays(today, -1) })).status).toBe(422);
    const r = (await share(ana, 'task', task, { expiresOn: today })).data;
    expect((await pub(r.url)).status).toBe(200);
    await db.update(schema.shareLink).set({ expiresOn: addDays(today, -1) }).where(eq(schema.shareLink.id, r.id));
    expect((await pub(r.url)).status).toBe(404);
    expect((await as(ana).get(`/api/shares/${r.id}`)).data.expired).toBe(true);
    const u = await as(ana).patch(`/api/shares/${r.id}`, { opId: op(), patch: { expiresOn: addDays(today, 7) } });
    expect(u.data.expiresOn).toBe(addDays(today, 7));
    expect((await pub(r.url)).status).toBe(200);
    // Ben darf Anas Link nicht zurückziehen, Ana (Leitung) Bens schon
    expect((await as(ben).del(`/api/shares/${r.id}`, { opId: op() })).status).toBe(403);
    const f = (await as(ana).get(`/api/projects/${pid}/shares?target=${file}`)).data.items[0];
    expect((await as(ana).del(`/api/shares/${f.id}`, { opId: op() })).status).toBe(200);
    expect((await pub(f.url)).status).toBe(404);
    // neu erzeugen: neue Adresse, die alte gilt nicht mehr
    const n = (await share(ana, 'task', task)).data;
    expect(n.url).not.toBe(r.url);
    expect((await pub(r.url)).status).toBe(404);
    expect((await pub(n.url)).status).toBe(200);
    const act = (await as(ana).get(`/api/projects/${pid}/activity`)).data.items;
    expect(act.some((x: { meta: { action?: string } }) => x.meta?.action === 'unshared')).toBe(true);
  });

  it('Projekteinstellung: nur Leitung, aus legt alle Links still; Gäste teilen nie', async () => {
    const link = (await as(ana).get(`/api/projects/${pid}/shares?target=${page}`)).data.items[0];
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    expect(p.sharing).toBe('members');
    expect((await as(ben).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { sharing: 'off' } })).status).toBe(403);
    let r = await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { sharing: 'leads' } });
    expect((await share(ben, 'page', other)).status).toBe(403);
    expect((await share(ana, 'page', other)).status).toBe(201);
    r = await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: r.data.version, patch: { sharing: 'off' } });
    expect((await pub(link.url)).status).toBe(404);
    expect((await share(ana, 'page', other)).status).toBe(403);
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: r.data.version, patch: { sharing: 'members' } });
    expect((await pub(link.url)).status).toBe(200);
    expect((await as(gina).get(`/api/projects/${pid}/shares`)).status).toBe(404);
    expect((await share(gina, 'page', page)).status).toBe(403);
  });

  it('Bereiche „nur fürs Team“: nicht teilbar; wird ein geteilter Inhalt verborgen oder gelöscht, gilt der Link nicht', async () => {
    const area = randomUUID();
    await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), id: area, name: 'Personal' });
    const secret = randomUUID();
    await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), id: secret, title: 'Gehälter', areaId: area });
    const a = (await as(ana).get(`/api/projects/${pid}/areas`)).data.items[0];
    await as(ana).patch(`/api/areas/${area}`, { opId: op(), expectedVersion: a.version, patch: { visibility: 'team' } });
    expect((await share(ana, 'page', secret)).status).toBe(422);
    // geteilte Seite rutscht in den Team-Bereich → Link tot
    const link = (await as(ana).get(`/api/projects/${pid}/shares?target=${other}`)).data.items[0];
    expect((await pub(link.url)).status).toBe(200);
    await as(ana).put(`/api/pages/${other}/area`, { opId: op(), areaId: area });
    expect((await pub(link.url)).status).toBe(404);
    await as(ana).put(`/api/pages/${other}/area`, { opId: op(), areaId: null });
    expect((await pub(link.url)).status).toBe(200);
    // Seite im Papierkorb → Link tot
    const pg = (await as(ana).get(`/api/pages/${other}`)).data;
    await as(ana).del(`/api/pages/${other}`, { opId: op(), expectedVersion: pg.version });
    expect((await pub(link.url)).status).toBe(404);
    expect((await pub('https://x/s/kaputt')).status).toBe(404);
  });
});
