import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DAwPAfAAcAAf9+CLHQAAAAAElFTkSuQmCC';

/**
 * ADR 0322: Project status with longer note (up to 2000 characters) and image – photo of the library or own
 * image, which is delivered only via the project rights; without indication, the image remains, zero removes
 * it, status removes it.
 */
dbDescribe('Project status with picture', () => {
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

  it('Takes long notes with paragraphs and a photo of the library', async () => {
    const note = `Stand\n\n${'x'.repeat(1990)}`;
    expect((await patch({ kind: 'on_track', note, image: '/project-photos/v1/23-apps.jpg', imageFocus: 30, imageFocusX: 80 })).status).toBe(200);
    expect(await health()).toMatchObject({ kind: 'on_track', note, imageUrl: '/project-photos/v1/23-apps.jpg', imageFocus: 30, imageFocusX: 80 });
    // only the image point changes, the image remains
    expect((await patch({ kind: 'on_track', note, imageFocusX: 10 })).status).toBe(200);
    expect(await health()).toMatchObject({ imageUrl: '/project-photos/v1/23-apps.jpg', imageFocus: 30, imageFocusX: 10 });
    expect((await patch({ kind: 'on_track', note: 'y'.repeat(2001) })).status).toBe(400);
    expect((await patch({ kind: 'on_track', note: 'x', image: 'https://example.com/bild.jpg' })).status).toBe(400);
  });

  it('own image: checked, only for project members, remains without specifying, zero and remove status delete it', async () => {
    expect((await patch({ kind: 'at_risk', note: 'kein Bild', image: 'data:image/png;base64,AAAA' })).status).toBe(400);
    expect((await patch({ kind: 'at_risk', note: 'mit Bild', image: PNG })).status).toBe(200);
    const url = (await health()).imageUrl as string;
    expect(url).toMatch(new RegExp(`^/api/projects/${pid}/status-image\\?v=[0-9a-f]{12}$`));
    const img = await as(ben).get(url);
    expect(img.status).toBe(200);
    expect(img.res.headers.get('content-type')).toBe('image/png');
    expect((await as(cara).get(url)).status).toBe(404);
    // Change status without image: image remains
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
