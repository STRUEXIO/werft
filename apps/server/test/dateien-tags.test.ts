import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { guestMay } from '../src/modules/access/guests.js';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Tag = { id: string; name: string; n: number; curated: boolean; version: number; color: string | null };

/**
 * 0.152 (ADR 0154): Tags an Dateien – mehrere je Datei, hinzufügen/entfernen ohne Ersetzen, Pflege durch die Leitung,
 * nichts Verborgenes in Vorschlägen und Zählern, Filter „einer“/„alle“, Suche, Transfer, Kopie; Datei-Ansichten.
 */
dbDescribe('Dateien: Tags und Ansichten', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User; // Leitung
  let ben: User; // Mitglied
  let pid: string;
  let dst: string;
  let geheim: string;
  const as = (u: User) => client(app, u.cookie);
  const upload = async (name: string, folder?: string, pidTo = pid) => {
    const r = await app.request(`/api/projects/${pidTo}/files?opId=${op()}${folder ? `&folder=${folder}` : ''}`, {
      method: 'POST',
      headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'content-type': 'application/pdf', 'x-file-name': encodeURIComponent(name), 'x-werft-upload': '1' },
      body: `${name} ${randomUUID()}`,
    });
    expect(r.status).toBeLessThan(300);
    return ((await r.json()) as { file: { id: string } }).file.id;
  };
  const tags = async (u: User, p = pid) => (await as(u).get(`/api/projects/${p}/file-tags`)).data.items as Tag[];
  const mk = async (u: User, name: string, color: string | null = null) => as(u).post(`/api/projects/${pid}/file-tags`, { opId: op(), id: randomUUID(), name, color });
  const set = (u: User, fileIds: string[], add: string[], remove: string[] = []) => as(u).post(`/api/projects/${pid}/files/tags`, { opId: op(), fileIds, add, remove });
  const names = async (u: User, qs: string) => ((await as(u).get(`/api/projects/${pid}/files/query?scope=project&${qs}`)).data.files as { name: string }[]).map((f) => f.name);

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    const project = async (name: string) => {
      const p = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name })).data;
      const full = (await as(ana).get(`/api/projects/${p.id}`)).data;
      await as(ana).patch(`/api/projects/${p.id}`, { opId: op(), expectedVersion: full.version, patch: { tools: ['files'] } });
      return p.id as string;
    };
    pid = await project('Festival');
    dst = await project('Festival 2027');
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const area = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Vertrag' })).data;
    await as(ana).patch(`/api/areas/${area.id}`, { opId: op(), expectedVersion: area.version, patch: { visibility: 'team' } });
    geheim = (await as(ana).post(`/api/projects/${pid}/folders`, { opId: op(), name: 'Intern', areaId: area.id })).data.id;
  });

  it('Rechte: Mitglieder legen an und weisen zu; Pflege nur Leitung; Gäste nur zuweisen', async () => {
    const presse = await mk(ben, 'Presse', '#1d4ed8');
    expect(presse.status).toBe(201);
    expect(presse.data).toMatchObject({ name: 'Presse', curated: false });
    expect((await mk(ben, 'presse')).status).toBe(422); // gleicher Name (ohne Groß/Klein)
    expect((await mk(ana, 'Vertrag')).data.curated).toBe(true); // Leitung = gepflegter Begriff
    expect((await as(ben).patch(`/api/projects/${pid}/file-tags/${presse.data.id}`, { opId: op(), expectedVersion: 1, patch: { name: 'PR' } })).status).toBe(403);
    expect((await as(ben).del(`/api/projects/${pid}/file-tags/${presse.data.id}`, { opId: op() })).status).toBe(403);
    expect(guestMay('edit', 'POST', `/api/projects/${pid}/files/tags`)).toBe(true);
    expect(guestMay('comment', 'POST', `/api/projects/${pid}/files/tags`)).toBe(false);
    expect(guestMay('edit', 'POST', `/api/projects/${pid}/file-tags`)).toBe(false);
  });

  it('Zuweisen: mehrere Tags, hinzufügen/entfernen ersetzt nie alles; Wiederholung gleich; Ergebnis mit Gründen', async () => {
    const all = await tags(ana);
    const presse = all.find((t) => t.name === 'Presse')!;
    const vertrag = all.find((t) => t.name === 'Vertrag')!;
    const bild = (await mk(ben, 'Bildmaterial')).data as Tag;
    const a = await upload('Pressefoto.pdf');
    const b = await upload('Vertrag Bühne.pdf');
    let r = await set(ben, [a, b], [presse.id]);
    expect(r.data).toEqual({ changed: 2, unchanged: 0, skipped: [] });
    r = await set(ben, [a], [bild.id]);
    expect(r.data.changed).toBe(1);
    const fa = (await as(ben).get(`/api/files/${a}`)).data;
    expect(new Set(fa.tagIds)).toEqual(new Set([presse.id, bild.id])); // Presse blieb
    // Wiederholung derselben Operation: kein Doppel
    const opId = op();
    const once = await as(ben).post(`/api/projects/${pid}/files/tags`, { opId, fileIds: [b], add: [vertrag.id], remove: [presse.id] });
    const twice = await as(ben).post(`/api/projects/${pid}/files/tags`, { opId, fileIds: [b], add: [vertrag.id], remove: [presse.id] });
    expect(twice.data).toEqual(once.data);
    expect((await as(ben).get(`/api/files/${b}`)).data.tagIds).toEqual([vertrag.id]);
    // unverändert + nicht mehr da
    r = await set(ben, [a, randomUUID()], [presse.id]);
    expect(r.data).toMatchObject({ changed: 0, unchanged: 1, skipped: [{ reason: 'gone' }] });
    expect((await set(ben, [a], [randomUUID()])).status).toBe(422);
  });

  it('Sichtbarkeit: Begriffe nur an verborgenen Dateien bleiben verborgen; Zähler zählen nur Sichtbares', async () => {
    const intern = (await mk(ana, 'Geheimprojekt')).data as Tag;
    // gepflegt → für alle sichtbar; ungepflegter Begriff nur an verborgener Datei → für Ben unsichtbar
    await as(ana).patch(`/api/projects/${pid}/file-tags/${intern.id}`, { opId: op(), expectedVersion: 1, patch: { curated: false } });
    const doc = await upload('Interner Vertrag.pdf', geheim);
    const presse = (await tags(ana)).find((t) => t.name === 'Presse')!;
    await set(ana, [doc], [intern.id, presse.id]);
    expect((await tags(ana)).find((t) => t.id === intern.id)?.n).toBe(1);
    const forBen = await tags(ben);
    expect(forBen.some((t) => t.name === 'Geheimprojekt')).toBe(false);
    expect(forBen.find((t) => t.name === 'Presse')?.n).toBe(1); // nur Pressefoto, nicht der verborgene Vertrag
    expect((await tags(ana)).find((t) => t.name === 'Presse')?.n).toBe(2);
    expect(await names(ben, 'q=geheimprojekt')).toEqual([]);
    expect(await names(ana, 'q=geheimprojekt')).toEqual(['Interner Vertrag.pdf']);
    // Zuweisen an verborgene Datei: übersprungen, nicht verraten
    expect((await set(ben, [doc], [presse.id])).data).toMatchObject({ changed: 0, skipped: [{ id: doc, reason: 'gone' }] });
  });

  it('Filter: einer der Tags (Standard) oder alle; Zähler je Tag; Suche findet Tag-Namen', async () => {
    const all = await tags(ana);
    const id = (n: string) => all.find((t) => t.name === n)!.id;
    expect(await names(ben, `tag=${id('Presse')},${id('Vertrag')}`)).toEqual(['Pressefoto.pdf', 'Vertrag Bühne.pdf']);
    expect(await names(ben, `tag=${id('Presse')},${id('Bildmaterial')}&tagMode=all`)).toEqual(['Pressefoto.pdf']);
    const q = (await as(ben).get(`/api/projects/${pid}/files/query?scope=project&tag=${id('Presse')}`)).data;
    expect(q.tagCounts[id('Vertrag')]).toBe(1);
    expect(q.tagCounts[id('Geheimprojekt')]).toBeUndefined();
    expect(await names(ben, 'q=bildmat')).toEqual(['Pressefoto.pdf']);
  });

  it('Pflege: umbenennen, zusammenführen, löschen (Dateien bleiben)', async () => {
    const all = await tags(ana);
    const bild = all.find((t) => t.name === 'Bildmaterial')!;
    const presse = all.find((t) => t.name === 'Presse')!;
    expect((await as(ana).patch(`/api/projects/${pid}/file-tags/${bild.id}`, { opId: op(), expectedVersion: bild.version, patch: { name: 'presse' } })).status).toBe(422);
    const ren = await as(ana).patch(`/api/projects/${pid}/file-tags/${bild.id}`, { opId: op(), expectedVersion: bild.version, patch: { name: 'Bilder', color: '#15803d' } });
    expect(ren.data).toMatchObject({ name: 'Bilder', color: '#15803d', version: bild.version + 1 });
    const merged = await as(ana).post(`/api/projects/${pid}/file-tags/${bild.id}/merge`, { opId: op(), into: presse.id });
    expect(merged.status).toBe(200);
    expect((await tags(ana)).some((t) => t.id === bild.id)).toBe(false);
    expect((await tags(ana)).find((t) => t.id === presse.id)?.n).toBe(2);
    const vertrag = (await tags(ana)).find((t) => t.name === 'Vertrag')!;
    expect((await as(ana).del(`/api/projects/${pid}/file-tags/${vertrag.id}`, { opId: op() })).status).toBe(200);
    expect(await names(ana, 'q=vertrag')).toContain('Vertrag Bühne.pdf');
  });

  it('Transfer: Vorschau nennt zugeordnete und neue Tags; im Ziel hängen sie an der Datei; Kopie nimmt Sichtbares mit', async () => {
    const a = (await as(ana).get(`/api/projects/${pid}/files/query?scope=project&q=Pressefoto`)).data.files[0];
    await as(ana).post(`/api/projects/${dst}/file-tags`, { opId: op(), id: randomUUID(), name: 'presse', color: null });
    const pv = (await as(ana).post(`/api/projects/${pid}/files/transfer`, { opId: op(), targetProjectId: dst, fileIds: [a.id], dryRun: true })).data;
    expect(pv.tags).toEqual({ mapped: ['Presse'], created: [] });
    const r = await as(ana).post(`/api/projects/${pid}/files/transfer`, { opId: op(), targetProjectId: dst, fileIds: [a.id], expectedPlan: pv.planKey, allowLoss: true });
    expect(r.status).toBe(200);
    const moved = (await as(ana).get(`/api/files/${a.id}`)).data;
    const target = await tags(ana, dst);
    expect(moved.tagIds).toEqual([target.find((t) => t.name === 'presse')!.id]);
    expect(target).toHaveLength(1);
  });

  it('Ansichten: persönlich Standard, geteilt nur Leitung, für jede Person neu gefiltert', async () => {
    const state = { umfang: 'projekt', sort: 'updated', dir: 'desc', layout: 'raster', tag: randomUUID() };
    expect((await as(ben).post(`/api/projects/${pid}/file-views`, { opId: op(), name: 'Meine Bilder', state, shared: true })).status).toBe(403);
    const mine = await as(ben).post(`/api/projects/${pid}/file-views`, { opId: op(), name: 'Meine Bilder', state });
    expect(mine.status).toBe(200);
    const team = await as(ana).post(`/api/projects/${pid}/file-views`, { opId: op(), name: 'Pressebilder – aktuell', state, shared: true });
    expect(team.data.shared).toBe(true);
    const benViews = (await as(ben).get(`/api/projects/${pid}/file-views`)).data.items as { name: string; mine: boolean }[];
    expect(benViews.map((v) => [v.name, v.mine])).toEqual([
      ['Meine Bilder', true],
      ['Pressebilder – aktuell', false],
    ]);
    expect((await as(ana).get(`/api/projects/${pid}/file-views`)).data.items.map((v: { name: string }) => v.name)).toEqual(['Pressebilder – aktuell']);
    expect((await as(ben).del(`/api/projects/${pid}/file-views/${team.data.id}`, { opId: op() })).status).toBe(403);
    expect((await as(ben).post(`/api/projects/${pid}/file-views`, { opId: op(), name: 'x', state: { ...state, boese: 1 } })).status).toBe(400);
  });
});
