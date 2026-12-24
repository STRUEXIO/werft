import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, expect, it } from 'vitest';
import { PROJECT_PHOTOS, brandingSchema, isProjectPhotoUrl } from '@werft/contracts';
import { CATALOG } from '../src/modules/blueprints/catalog.js';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

it('alle 103 Motive und Vorschaubilder sind vorhanden; jede Vorlage hat eine gültige Zuordnung', () => {
  expect(PROJECT_PHOTOS).toHaveLength(103);
  expect(new Set(PROJECT_PHOTOS.map(p => p.url)).size).toBe(103);
  for (const photo of PROJECT_PHOTOS) {
    for (const url of [photo.url, photo.thumbnail]) {
      const path = fileURLToPath(new URL(`../../web/public${url}`, import.meta.url));
      expect(existsSync(path), url).toBe(true);
      expect(readFileSync(path).subarray(0, 3).toString('hex'), url).toBe('ffd8ff');
    }
  }
  for (const bp of CATALOG) expect(isProjectPhotoUrl(bp.coverUrl ?? ''), bp.key).toBe(true);
});

it('nur bekannte lokale Motive oder Raster-Uploads sind als Hintergrund erlaubt', () => {
  const base = { color: null, logo: null, teamId: null };
  for (const cover of [PROJECT_PHOTOS[0]!.url, 'data:image/png;base64,aGVsbG8=']) expect(brandingSchema.safeParse({ ...base, cover }).success).toBe(true);
  for (const cover of ['https://example.org/photo.jpg', '/project-photos/v1/missing.jpg', '/project-photos/v1/../../private.jpg', 'data:image/svg+xml;base64,aGVsbG8=']) expect(brandingSchema.safeParse({ ...base, cover }).success).toBe(false);
});

it('Orte, Säle und Gastronomie nutzen die Motive aus 0.354', () => {
  for (const [key, filename] of [['T98', '94-saal-rednerpult'], ['T99', '92-wohnstrasse'], ['T112', '96-restaurant-tisch'], ['T79', '89-altstadt-platz']]) {
    expect(CATALOG.find(bp => bp.key === key)?.coverUrl).toBe(`/project-photos/v1/${filename}.jpg`);
  }
});

it('Wettbewerbe und Spendenaktionen verwenden die neuen spezifischen Motive', () => {
  for (const [key, filename] of [['T18', '83-wettbewerb-projektpraesentation'], ['T61', '85-preisverleihung-buehne'], ['T62', '84-jury-beratung'], ['T23', '86-spenden-sammelaktion']]) {
    expect(CATALOG.find(bp => bp.key === key)?.coverUrl).toBe(`/project-photos/v1/${filename}.jpg`);
  }
});

dbDescribe('Fotobibliothek und Vorlagenbilder', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, ws: string, cookie: string;
  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const setup = await setupInstance(app);
    ws = setup.workspaceId;
    cookie = setup.cookie;
  });

  it('Katalogmotiv wird mit angelegt, bleibt idempotent und erscheint in der Lobby', async () => {
    const a = client(app, cookie);
    const input = { opId: op(), name: 'Workshop mit Bild', color: '#123456', anchors: {}, roles: {}, modules: [] };
    const installed = await a.post(`/api/workspaces/${ws}/blueprints/T13/install`, input);
    expect(installed.status, JSON.stringify(installed.data)).toBe(201);
    const id = installed.data.id;
    expect((await a.post(`/api/workspaces/${ws}/blueprints/T13/install`, input)).data.id).toBe(id);
    const appearance = (await a.get(`/api/appearance/project/${id}`)).data;
    expect(appearance.branding.cover).toBe(PROJECT_PHOTOS[0]!.url);
    expect(appearance.effective.color).toBe('#123456');
    const image = await a.get(appearance.cover.url);
    expect(image.status).toBe(302);
    expect(image.res.headers.get('location')).toBe(PROJECT_PHOTOS[0]!.url);
    const other = await inviteNewUser(app, cookie, ws, 'other-photo@werft.test');
    expect((await client(app, other.cookie).get(appearance.cover.url)).status).toBe(404);
    const cards = (await a.get(`/api/workspaces/${ws}/projects`)).data.items;
    expect(cards.find((p: { id: string }) => p.id === id).coverUrl).toBe(appearance.cover.url);
  });

  it('Bibliotheksauswahl, Upload, Fokus und feste eigene Vorlagenfassungen bleiben unabhängig', async () => {
    const a = client(app, cookie);
    const id = (await a.post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Eigene Fotovorlage' })).data.id;
    const first = (await a.get(`/api/appearance/project/${id}`)).data;
    const selected = await a.put(`/api/appearance/project/${id}`, { opId: op(), expectedVersion: first.version, branding: { ...first.branding, cover: PROJECT_PHOTOS[1]!.url, coverFocus: 25 } });
    expect(selected.status).toBe(200);
    const upload = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const uploaded = await a.put(`/api/appearance/project/${id}`, { opId: op(), expectedVersion: selected.data.version, branding: { ...selected.data.branding, cover: upload, coverFocus: 70 } });
    expect(uploaded.status).toBe(200);
    expect((await a.get(uploaded.data.cover.url)).status).toBe(200);
    const release = await a.post(`/api/projects/${id}/template-release`, { opId: op() });
    expect(release.status, JSON.stringify(release.data)).toBe(201);
    await a.put(`/api/appearance/project/${id}`, { opId: op(), expectedVersion: uploaded.data.version, branding: { ...uploaded.data.branding, cover: null } });
    const copyInput = { opId: op(), name: 'Aus eigener Fotovorlage', include: { tasks: false, files: false, pages: false } };
    const copy = await a.post(`/api/projects/${release.data.id}/duplicate`, copyInput);
    expect(copy.status, JSON.stringify(copy.data)).toBe(201);
    const copiedAppearance = (await a.get(`/api/appearance/project/${copy.data.id}`)).data;
    expect(copiedAppearance.branding.cover).toBe(upload);
    expect(copiedAppearance.cover.focus).toBe(70);
    expect((await a.post(`/api/projects/${release.data.id}/duplicate`, copyInput)).data.id).toBe(copy.data.id);
  });

  it('veröffentlichte Vorlagen halten auch geerbte Bilder mit ihrem Ausschnitt fest', async () => {
    const a = client(app, cookie);
    const initial = (await a.get(`/api/appearance/workspace/${ws}`)).data;
    const inherited = await a.put(`/api/appearance/workspace/${ws}`, { opId: op(), expectedVersion: initial.version, branding: { ...initial.branding, cover: PROJECT_PHOTOS[80]!.url, coverFocus: 35 } });
    expect(inherited.status).toBe(200);
    expect(inherited.data.cover.url).toContain(`/api/appearance/workspace/${ws}/cover`);
    const workspaceCover = await a.get(inherited.data.cover.url);
    expect(workspaceCover.status).toBe(302);
    expect(workspaceCover.res.headers.get('location')).toBe(PROJECT_PHOTOS[80]!.url);
    expect((await app.request(inherited.data.cover.url)).status).not.toBe(200);
    const id = (await a.post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Geerbtes Vorlagenbild' })).data.id;
    const release = await a.post(`/api/projects/${id}/template-release`, { opId: op() });
    expect(release.status).toBe(201);
    await a.put(`/api/appearance/workspace/${ws}`, { opId: op(), expectedVersion: inherited.data.version, branding: { ...inherited.data.branding, cover: PROJECT_PHOTOS[81]!.url } });
    const copy = await a.post(`/api/projects/${release.data.id}/duplicate`, { opId: op(), name: 'Geerbtes Bild festgehalten', include: {} });
    expect(copy.status).toBe(201);
    const appearance = (await a.get(`/api/appearance/project/${copy.data.id}`)).data;
    expect(appearance.branding.cover).toBe(PROJECT_PHOTOS[80]!.url);
    expect(appearance.cover.focus).toBe(35);
  });
});
