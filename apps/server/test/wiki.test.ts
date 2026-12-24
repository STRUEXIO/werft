import { beforeAll, expect, it } from 'vitest';
import * as Y from 'yjs';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * ADR 0136 (Briefing Paket E, Stufe 1–3): Wiki-Orientierung und -Pflege. Seitenverweise mit stabiler ID und
 * automatischen Rückverweisen (nur Sichtbares, auch im Export), wählbare Startseite, optionale Wissenspflege,
 * Duplizieren zeigt auf die kopierten Seiten.
 */
dbDescribe('Wiki', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let pid: string;
  let area: string;
  let admin: string;
  const as = (u: User) => client(app, u.cookie);
  const page = async (title: string, extra: Record<string, unknown> = {}) => (await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), title, ...extra })).data as { id: string; version: number };

  /** Inhalt wie aus dem Editor speichern (leitet Seitenverweise ab) */
  async function write(pageId: string, content: import('@tiptap/core').JSONContent[]) {
    const rt = await import('../src/modules/docs/richtext.js');
    const service = await import('../src/modules/docs/service.js');
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    const [c] = await db.select({ docId: schema.docContent.docId }).from(schema.docContent).where(eq(schema.docContent.pageId, pageId));
    const doc = new Y.Doc();
    Y.applyUpdate(doc, rt.jsonToState({ type: 'doc', content }));
    expect(await service.persistContent({ pageId, projectId: pid, workspaceId: ws }, c!.docId, doc, [ana.id])).toBe('ok');
  }
  const link = (id: string) => ({ type: 'werftPageLink', attrs: { pageId: id } });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Teamwiki' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const a = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Personal' })).data;
    await as(ana).patch(`/api/areas/${a.id}`, { opId: op(), expectedVersion: a.version, patch: { visibility: 'team' } });
    area = a.id;
  });

  it('Seitenverweis mit stabiler ID: Rückverweise nur sichtbar; umbenannt/verschoben bleibt gültig; Export löst mit Rechten auf', async () => {
    const start = await page('Handbuch');
    const anreise = await page('Anreise', { parentId: start.id });
    const geheim = await page('Gehälter', { areaId: area });
    await write(start.id, [{ type: 'paragraph', content: [{ type: 'text', text: 'Siehe ' }, link(anreise.id), { type: 'text', text: ' und ' }, link(geheim.id)] }]);
    await write(geheim.id, [{ type: 'paragraph', content: [link(anreise.id)] }]);
    // Rückverweise auf „Anreise“: Ana sieht beide, Ben nur das Handbuch (Gehälter liegen im Team-Bereich)
    const back = async (u: User) => ((await as(u).get(`/api/pages/${anreise.id}/backlinks`)).data.items as { title: string }[]).map((x) => x.title);
    expect(await back(ana)).toEqual(['Gehälter', 'Handbuch']);
    expect(await back(ben)).toEqual(['Handbuch']);
    // umbenennen und verschieben ändert nichts am Verweis
    const cur = (await as(ana).get(`/api/pages/${anreise.id}`)).data;
    await as(ana).patch(`/api/pages/${anreise.id}`, { opId: op(), expectedVersion: cur.version, patch: { title: 'Anreise & Parken' } });
    const cur2 = (await as(ana).get(`/api/pages/${anreise.id}`)).data;
    await as(ana).post(`/api/pages/${anreise.id}/move`, { opId: op(), expectedVersion: cur2.version, parentId: null });
    const md = await (await app.request(`/api/pages/${start.id}/export?format=md`, { headers: { cookie: ana.cookie } })).text();
    expect(md).toContain('[Anreise & Parken](/p/');
    expect(md).toContain('[Gehälter]');
    const mdBen = await (await app.request(`/api/pages/${start.id}/export?format=md`, { headers: { cookie: ben.cookie } })).text();
    expect(mdBen).toContain('[Anreise & Parken]');
    expect(mdBen).not.toContain('Gehälter');
    expect(mdBen).toContain('nicht verfügbare Notiz');
    // Text der Suche verrät keine Titel aus Verweisen
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    const [c] = await db.select({ text: schema.docContent.text }).from(schema.docContent).where(eq(schema.docContent.pageId, start.id));
    expect(c!.text).not.toContain('Gehälter');
    // ungültige Verweise fliegen raus
    const rt = await import('../src/modules/docs/richtext.js');
    expect(JSON.stringify(rt.sanitize({ type: 'werftPageLink', attrs: { pageId: 'javascript:1' } }))).not.toContain('werftPageLink');
  });

  it('Startseite: setzen und lesen; nur sichtbare Seite; Gäste nicht', async () => {
    const home = await page('Willkommen');
    expect((await as(ana).put(`/api/projects/${pid}/docs-home`, { opId: op(), pageId: home.id })).status).toBe(200);
    expect((await as(ben).get(`/api/projects/${pid}/pages`)).data.home).toBe(home.id);
    const geheim = (await as(ana).get(`/api/projects/${pid}/pages`)).data.items.find((p: { title: string }) => p.title === 'Gehälter');
    expect((await as(ben).put(`/api/projects/${pid}/docs-home`, { opId: op(), pageId: geheim.id })).status).toBe(404);
    await as(ana).put(`/api/projects/${pid}/docs-home`, { opId: op(), pageId: geheim.id });
    // Ben sieht die Startseite nicht – also keine
    expect((await as(ben).get(`/api/projects/${pid}/pages`)).data.home).toBeNull();
    await as(ana).put(`/api/projects/${pid}/docs-home`, { opId: op(), pageId: home.id });
  });

  it('Wissenspflege: optional, mit Version; verantwortlich nur Projektmitglied', async () => {
    const p = await page('Notfallplan');
    const r = await as(ana).patch(`/api/pages/${p.id}/review`, { opId: op(), expectedVersion: p.version, patch: { ownerId: ben.id, reviewedOn: '2026-10-01', reviewDue: '2027-04-01' } });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ reviewOwnerId: ben.id, reviewedOn: '2026-10-01', reviewDue: '2027-04-01' });
    expect((await as(ana).patch(`/api/pages/${p.id}/review`, { opId: op(), expectedVersion: p.version, patch: { reviewDue: null } })).status).toBe(409);
    const stranger = await inviteNewUser(app, admin, ws, 'cara@werft.test');
    expect((await as(ana).patch(`/api/pages/${p.id}/review`, { opId: op(), expectedVersion: r.data.version, patch: { ownerId: stranger.id } })).status).toBe(422);
    const list = (await as(ben).get(`/api/projects/${pid}/pages`)).data.items.find((x: { id: string }) => x.id === p.id);
    expect(list.reviewDue).toBe('2027-04-01');
  });

  it('Notizangaben und Vorlagen: idempotent, Konflikte, Sichtbarkeit, Export und Löschen einzelner Angaben', async () => {
    const request = { opId: op(), title: 'Jour fixe', template: 'meeting', noteDate: '2026-11-05', tags: ['Team', ' Planung '] };
    const created = await as(ana).post(`/api/projects/${pid}/pages`, request);
    expect(created.status).toBe(201);
    expect((await as(ana).post(`/api/projects/${pid}/pages`, request)).data).toEqual(created.data);
    const p = created.data;
    expect(p).toMatchObject({ noteDate: '2026-11-05', tags: ['Team', 'Planung'] });
    const renamed = await as(ana).patch(`/api/pages/${p.id}`, { opId: op(), expectedVersion: p.version, patch: { title: 'Jour fixe Team' } });
    expect(renamed.data).toMatchObject({ noteDate: p.noteDate, tags: p.tags });
    const conflict = await as(ana).patch(`/api/pages/${p.id}`, { opId: op(), expectedVersion: p.version, patch: { tags: ['Alt'] } });
    expect(conflict.status).toBe(409);
    expect(conflict.data.current.tags).toEqual(p.tags);
    const md = await (await app.request(`/api/pages/${p.id}/export?format=md`, { headers: { cookie: ana.cookie } })).text();
    expect(md).toContain('Vorbereitung');
    expect(md).toContain('Notizdatum: 05.11.2026');
    expect(md).toContain('Tags: Team, Planung');
    const secret = await page('Vertrauliche Besprechung', { areaId: area, tags: ['Geheimtag'], noteDate: '2026-11-06' });
    expect(JSON.stringify((await as(ben).get(`/api/projects/${pid}/pages`)).data)).not.toContain('Geheimtag');
    expect((await as(ben).patch(`/api/pages/${secret.id}`, { opId: op(), expectedVersion: secret.version, patch: { tags: [] } })).status).toBe(404);
    const cleared = await as(ana).patch(`/api/pages/${p.id}`, { opId: op(), expectedVersion: renamed.data.version, patch: { noteDate: null, tags: [] } });
    expect(cleared.data).toMatchObject({ noteDate: null, tags: [], title: 'Jour fixe Team' });
  });

  it('Duplizieren: Verweise zeigen auf die kopierten Seiten, Rückverweise und Angaben im Duplikat', async () => {
    await page('Datierte Notiz', { noteDate: '2026-11-05', tags: ['Team'] });
    const copy = (await as(ana).post(`/api/projects/${pid}/duplicate`, { opId: op(), name: 'Teamwiki 2', include: { pages: true } })).data.id as string;
    const pages = (await as(ana).get(`/api/projects/${copy}/pages`)).data.items as { id: string; title: string }[];
    const anreise = pages.find((p) => p.title === 'Anreise & Parken')!;
    expect(pages.find(p => p.title === 'Datierte Notiz')).toMatchObject({ noteDate: '2026-11-05', tags: ['Team'] });
    const back = (await as(ana).get(`/api/pages/${anreise.id}/backlinks`)).data.items.map((x: { title: string }) => x.title);
    expect(back).toContain('Handbuch');
  });
});
