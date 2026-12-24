import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { beforeAll, expect, it } from 'vitest';
import { db, schema } from '../src/platform/db/index.js';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Audit F07 „Projektmitte“: Startseite kann jedes zugeschaltete Werkzeug sein, kurzer Zweck des Projekts, und
 * Seiten, Dateien und Themen lassen sich gleichwertig zu Aufgaben an die Übersicht heften – nur Sichtbares, nichts
 * aus dem Papierkorb, nur aus zugeschalteten Werkzeugen; Gäste heften nicht an; Kopien nehmen Angeheftetes mit.
 */
dbDescribe('Startseite und Angeheftetes (Audit F07)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let pid: string;
  let page: string;
  let secret: string;
  let fileId: string;
  let topic: string;
  const as = (u: User) => client(app, u.cookie);
  const project = async () => (await as(ana).get(`/api/projects/${pid}`)).data;
  const patch = async (p: Record<string, unknown>) => as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: (await project()).version, patch: p });
  const pin = (u: User, kind: string, targetId: string, on = true) => as(u).put(`/api/projects/${pid}/pins`, { opId: op(), kind, targetId, on });
  const items = async (u: User, projectId = pid) => ((await as(u).get(`/api/projects/${projectId}/overview?today=2026-10-27`)).data.items as { kind: string; title: string }[]).map((x) => `${x.kind}:${x.title}`);

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Tag der offenen Werft' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    await patch({ tools: ['overview', 'docs', 'files', 'talk'] });
    page = (await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), id: randomUUID(), title: 'Konzept' })).data.id;
    // Team-Bereich, in dem Ben nicht ist
    const area = randomUUID();
    await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), id: area, name: 'Leitung' });
    secret = (await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), id: randomUUID(), title: 'Budget', areaId: area })).data.id;
    const a = (await as(ana).get(`/api/projects/${pid}/areas`)).data.items[0];
    await as(ana).patch(`/api/areas/${area}`, { opId: op(), expectedVersion: a.version, patch: { visibility: 'team' } });
    const up = await app.request(`/api/projects/${pid}/files?opId=${op()}`, {
      method: 'POST',
      headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'content-type': 'text/plain', 'x-file-name': 'Ablauf.txt', 'x-werft-upload': '1' },
      body: 'Ablauf',
    });
    fileId = (await up.json()).file.id;
    topic = randomUUID();
    await as(ana).post(`/api/projects/${pid}/topics`, { opId: op(), id: topic, title: 'Catering', body: 'Wer kümmert sich?' });
  });

  it('Startseite: jedes zugeschaltete Werkzeug; Ausblenden der Startseite verlangt eine andere (W07)', async () => {
    expect((await patch({ home: 'docs' })).data.home).toBe('docs');
    const refused = await patch({ tools: ['overview', 'files', 'talk'] });
    expect(refused.status).toBe(422);
    const off = await patch({ tools: ['overview', 'files', 'talk'], home: 'files' });
    expect(off.data.home).toBe('files');
    expect((await patch({ home: 'docs' })).status).toBe(422);
    await patch({ tools: ['overview', 'docs', 'files', 'talk'], home: 'tasks' });
  });

  it('W07: Reihenfolge getrennt von Startseite; Zuschalten hängt an, Ausblenden entfernt, Unbekanntes wird ignoriert', async () => {
    const start = await patch({ home: 'tasks' });
    expect(start.data.order[0]).toBe('tasks');
    const docsFirst = await patch({ order: ['docs', 'tasks', 'files', 'overview', 'talk'] });
    expect(docsFirst.data.order).toEqual(['docs', 'tasks', 'files', 'overview', 'talk']);
    // Startseite ändern sortiert nicht um
    expect((await patch({ home: 'files' })).data.order).toEqual(['docs', 'tasks', 'files', 'overview', 'talk']);
    // Ausblenden und wieder zuschalten: aus der Reihenfolge, dann hinten
    expect((await patch({ tools: ['overview', 'docs', 'files'] })).data.order).toEqual(['docs', 'tasks', 'files', 'overview']);
    expect((await patch({ tools: ['overview', 'docs', 'files', 'talk'] })).data.order).toEqual(['docs', 'tasks', 'files', 'overview', 'talk']);
    // Reihenfolge ohne Aufgaben: Aufgaben bleiben enthalten (vorn), Fehlendes hinten
    expect((await patch({ order: ['talk', 'docs'] })).data.order).toEqual(['tasks', 'talk', 'docs', 'overview', 'files']);
    // ungültiges Werkzeug
    expect((await patch({ order: ['nope'] })).status).toBe(400);
    // Mitglieder sehen dieselbe Reihenfolge
    const seen = (await as(ben).get(`/api/projects/${pid}`)).data;
    expect(seen.order).toEqual(['tasks', 'talk', 'docs', 'overview', 'files']);
    await patch({ home: 'tasks', order: ['tasks', 'overview', 'files', 'docs', 'talk'] });
  });

  it('Zweck: setzen, leeren, höchstens 280 Zeichen', async () => {
    expect((await patch({ purpose: '  Ein Tag, an dem alle die Werft kennenlernen.  ' })).data.purpose).toBe('Ein Tag, an dem alle die Werft kennenlernen.');
    expect((await patch({ purpose: 'x'.repeat(281) })).status).toBe(400);
    expect((await patch({ purpose: '' })).data.purpose).toBeNull();
  });

  it('Anheften: Seite, Datei und Thema auf der Übersicht; wiederholt sicher; lösen', async () => {
    const opId = op();
    const r = await as(ana).put(`/api/projects/${pid}/pins`, { opId, kind: 'page', targetId: page, on: true });
    expect(r.data).toEqual({ kind: 'page', targetId: page, on: true });
    expect((await as(ana).put(`/api/projects/${pid}/pins`, { opId, kind: 'page', targetId: page, on: true })).status).toBe(200);
    await pin(ben, 'file', fileId);
    await pin(ana, 'topic', topic);
    expect((await items(ana)).sort()).toEqual(['file:Ablauf.txt', 'page:Konzept', 'topic:Catering']);
    expect((await as(ana).get(`/api/projects/${pid}/pins`)).data.items).toHaveLength(3);
    await pin(ana, 'topic', topic, false);
    expect(await items(ana)).not.toContain('topic:Catering');
  });

  it('Grenzen: verborgener Bereich, fremde ID, falsches Projekt, Papierkorb, ausgeblendetes Werkzeug', async () => {
    await pin(ana, 'page', secret);
    expect(await items(ana)).toContain('page:Budget');
    expect(await items(ben)).not.toContain('page:Budget');
    // Ben kann Verborgenes nicht anheften – sieht aus wie unbekannt
    expect((await pin(ben, 'page', secret, false)).status).toBe(404);
    expect((await pin(ana, 'page', randomUUID())).status).toBe(404);
    expect((await pin(ana, 'file', page)).status).toBe(404);
    // Papierkorb: weg von der Übersicht
    await as(ana).del(`/api/files/${fileId}`, { opId: op() });
    expect(await items(ana)).not.toContain('file:Ablauf.txt');
    await as(ana).post(`/api/files/${fileId}/restore`, { opId: op() });
    expect(await items(ana)).toContain('file:Ablauf.txt');
    // Ausgeblendet: aus dem Weg, Markierung bleibt
    await patch({ tools: ['overview', 'files', 'talk'] });
    expect(await items(ana)).toEqual(['file:Ablauf.txt']);
    await patch({ tools: ['overview', 'docs', 'files', 'talk'] });
    expect(await items(ana)).toContain('page:Konzept');
  });

  it('Gäste heften nicht an; Projektkopie nimmt Angeheftetes mit (aufs Kopierte, nie aufs Original)', async () => {
    const g = (await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'gina@extern.test', access: 'edit', wholeProject: true, areaIds: [] })).data;
    const acc = await client(app).post(`/api/invitations/${g.acceptUrl.split('/').pop()}/accept`, { name: 'Gina Gast', password: 'geheim-1234' });
    const gina = { cookie: cookieFrom(acc.res), id: '' };
    expect((await pin(gina, 'page', page, false)).status).toBe(403);
    const copy = (await as(ana).post(`/api/projects/${pid}/duplicate`, { opId: op(), name: 'Tag der offenen Werft 2027', include: {} })).data.id;
    const copied = await items(ana, copy);
    expect(copied.sort()).toEqual(['file:Ablauf.txt', 'page:Budget', 'page:Konzept']);
    const pages = (await as(ana).get(`/api/projects/${copy}/pages`)).data.items as { id: string; title: string }[];
    const ids = (await as(ana).get(`/api/projects/${copy}/pins`)).data.items.map((x: { targetId: string }) => x.targetId);
    expect(ids).toContain(pages.find((p) => p.title === 'Konzept')!.id);
    expect(ids).not.toContain(page);
  });

  it('ADR 0250: Vorschauzeilen der Notizen – nur sichtbare Seiten, Leerraum zusammengezogen, höchstens 240 Zeichen', async () => {
    await db.update(schema.docContent).set({ text: `Ziel\n\n  des   Tages ${'x'.repeat(400)}` }).where(eq(schema.docContent.pageId, page));
    await db.update(schema.docContent).set({ text: 'Geheime Zahlen' }).where(eq(schema.docContent.pageId, secret));
    const mine = (await as(ana).get(`/api/projects/${pid}/pages/excerpts`)).data.items as { pageId: string; excerpt: string }[];
    expect(mine.find((x) => x.pageId === page)!.excerpt.startsWith('Ziel des Tages x')).toBe(true);
    expect(mine.find((x) => x.pageId === page)!.excerpt.length).toBeLessThanOrEqual(240);
    expect(mine.some((x) => x.pageId === secret)).toBe(true);
    const bens = (await as(ben).get(`/api/projects/${pid}/pages/excerpts`)).data.items as { pageId: string }[];
    expect(bens.some((x) => x.pageId === page)).toBe(true);
    expect(bens.some((x) => x.pageId === secret)).toBe(false);
  });

  it('ADR 0250: zuletzt aktiv – nur Kalendertag, nur für Mitglieder, nur wer im Projekt etwas geändert hat', async () => {
    const items = (await as(ben).get(`/api/projects/${pid}/members/activity`)).data.items as { userId: string; lastActiveDay: string }[];
    const today = new Date().toISOString().slice(0, 10);
    expect(items.find((x) => x.userId === ana.id)?.lastActiveDay).toBe(today);
    expect(Object.keys(items[0]!).sort()).toEqual(['lastActiveDay', 'userId']);
    expect((await as(ben).get(`/api/projects/${randomUUID()}/members/activity`)).status).toBe(404);
  });
});
