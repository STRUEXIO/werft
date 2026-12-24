import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DAwPAfAAcAAf9+CLHQAAAAAElFTkSuQmCC';

/**
 * ADR 0322: Projektstand mit längerer Notiz (bis 2000 Zeichen) und Bild – Foto der Bibliothek oder eigenes Bild, das nur
 * über die Projektrechte ausgeliefert wird; ohne Angabe bleibt das Bild, null entfernt es, Status entfernen löscht es.
 */
dbDescribe('Projektstand mit Bild', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: { cookie: string; id: string }, ben: { cookie: string; id: string }, cara: { cookie: string; id: string };
  let pid: string;
  const as = (u: { cookie: string }) => client(app, u.cookie);
  const patch = async (health: unknown) => {
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    return as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { health } });
  };
  const health = async () => (await as(ana).get(`/api/projects/${pid}`)).data.health;

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app);
    ana = await inviteNewUser(app, s.cookie, s.workspaceId, 'ana@werft.test');
    ben = await inviteNewUser(app, s.cookie, s.workspaceId, 'ben@werft.test');
    cara = await inviteNewUser(app, s.cookie, s.workspaceId, 'cara@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${s.workspaceId}/projects`, { opId: op(), name: 'booking.MINT' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
  });

  it('nimmt lange Notizen mit Absätzen und ein Foto der Bibliothek an', async () => {
    const note = `Stand\n\n${'x'.repeat(1990)}`;
    expect((await patch({ kind: 'on_track', note, image: '/project-photos/v1/23-apps.jpg', imageFocus: 30, imageFocusX: 80 })).status).toBe(200);
    expect(await health()).toMatchObject({ kind: 'on_track', note, imageUrl: '/project-photos/v1/23-apps.jpg', imageFocus: 30, imageFocusX: 80 });
    // nur der Bildpunkt ändert sich, das Bild bleibt
    expect((await patch({ kind: 'on_track', note, imageFocusX: 10 })).status).toBe(200);
    expect(await health()).toMatchObject({ imageUrl: '/project-photos/v1/23-apps.jpg', imageFocus: 30, imageFocusX: 10 });
    expect((await patch({ kind: 'on_track', note: 'y'.repeat(2001) })).status).toBe(400);
    expect((await patch({ kind: 'on_track', note: 'x', image: 'https://example.com/bild.jpg' })).status).toBe(400);
  });

  it('eigenes Bild: geprüft, nur für Projektmitglieder, bleibt ohne Angabe, null und Status entfernen löschen es', async () => {
    expect((await patch({ kind: 'at_risk', note: 'kein Bild', image: 'data:image/png;base64,AAAA' })).status).toBe(400);
    expect((await patch({ kind: 'at_risk', note: 'mit Bild', image: PNG })).status).toBe(200);
    const url = (await health()).imageUrl as string;
    expect(url).toMatch(new RegExp(`^/api/projects/${pid}/status-image\\?v=[0-9a-f]{12}$`));
    const img = await as(ben).get(url);
    expect(img.status).toBe(200);
    expect(img.res.headers.get('content-type')).toBe('image/png');
    expect((await as(cara).get(url)).status).toBe(404);
    // Status ändern ohne Bildangabe: Bild bleibt
    expect((await patch({ kind: 'critical', note: 'anders' })).status).toBe(200);
    expect((await health()).imageUrl).toBe(url);
    expect((await patch({ kind: 'critical', note: 'anders', image: null })).status).toBe(200);
    expect((await health()).imageUrl).toBeNull();
    expect((await as(ben).get(url)).status).toBe(404);
    await patch({ kind: 'critical', note: 'wieder', image: PNG });
    expect((await as(ben).get((await health()).imageUrl)).status).toBe(200);
    expect((await patch(null)).status).toBe(200);
    const { db, schema } = await import('../src/platform/db/index.js');
    expect(await db.select().from(schema.projectStatusImage)).toHaveLength(0);
  });
});
