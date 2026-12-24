import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/** 1×1 PNG (valid image for source and thumbnail) */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

/**
 * Project Island W03/W04: Accent color from the palette, cover image from a visible project image file with
 * small thumbnail image (never public, source in the trash → no image anymore, remove does not delete the
 * source), presentation specification of the project (project management only), copy via template takes accent
 * and cover image in a controlled manner.
 */
dbDescribe('Design: Accent, cover picture, presentation (W03/W04)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let pid: string;
  let taskId: string;
  let imageId: string;
  let textId: string;
  const as = (u: User) => client(app, u.cookie);
  const raw = (u: User, method: string, url: string, body: Buffer | null, headers: Record<string, string> = {}) =>
    app.request(url, { method, headers: { cookie: u.cookie, origin: 'http://localhost:3999', 'x-werft-upload': '1', ...headers }, body: body ? new Uint8Array(body) : undefined });
  const upload = async (name: string, type: string, body: Buffer | string) => (await (await raw(ana, 'POST', `/api/projects/${pid}/files?opId=${op()}`, Buffer.from(body), { 'content-type': type, 'x-file-name': name })).json()).file.id as string;
  const setCover = (u: User, q: Record<string, string | number>, body: Buffer | null = PNG) =>
    raw(u, 'PUT', `/api/tasks/${taskId}/cover?${new URLSearchParams({ opId: op(), ...Object.fromEntries(Object.entries(q).map(([k, v]) => [k, String(v)])) })}`, body, body ? { 'content-type': 'image/png' } : {});
  const task = async (u: User = ana) => (await as(u).get(`/api/tasks/${taskId}`)).data;

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    const p = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Entwürfe' })).data;
    pid = p.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['files'] } });
    taskId = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Plakat' })).data.id;
    imageId = await upload('Entwurf.png', 'image/png', PNG);
    textId = await upload('Notiz.txt', 'text/plain', 'Text');
  });

  it('Accent color from the palette or own color (ADR 0134); otherwise rejected', async () => {
    const t0 = await task();
    expect(t0.accent).toBeNull();
    const set = await as(ana).patch(`/api/tasks/${taskId}`, { opId: op(), expectedVersion: t0.version, patch: { accent: 'teal' } });
    expect(set.data.accent).toBe('teal');
    const own = await as(ana).patch(`/api/tasks/${taskId}`, { opId: op(), expectedVersion: set.data.version, patch: { accent: '#ff00ff' } });
    expect(own.data.accent).toBe('#FF00FF');
    for (const bad of ['#f0f', 'url(x)', 'magenta', 'rgb(1,2,3)']) expect((await as(ana).patch(`/api/tasks/${taskId}`, { opId: op(), expectedVersion: own.data.version, patch: { accent: bad } })).status).toBe(400);
    const back = await as(ana).patch(`/api/tasks/${taskId}`, { opId: op(), expectedVersion: own.data.version, patch: { accent: 'teal' } });
    expect(back.data.accent).toBe('teal');
  });

  it('Image selection: only visible images, nothing from the trash', async () => {
    const items = (await as(ana).get(`/api/projects/${pid}/files/images`)).data.items as { id: string }[];
    expect(items.map((x) => x.id)).toEqual([imageId]);
  });

  it('Cover image: only images, with preview image, detail/alternative text without new image changeable', async () => {
    expect((await setCover(ana, { fileId: textId, y: 50, ratio: 1.5, alt: 'x' })).status).toBe(422);
    expect((await setCover(ana, { fileId: imageId, y: 50, ratio: 1.5, alt: 'Entwurf' }, null)).status).toBe(422); // First time without a thumbnail
    const r = await setCover(ana, { fileId: imageId, y: 30, ratio: 1.5, alt: 'Plakatentwurf' });
    expect(r.status).toBe(200);
    const t = await task();
    expect(t.cover).toMatchObject({ fileId: imageId, y: 30, alt: 'Plakatentwurf', ratio: 1.5 });
    const img = await app.request(`/api/tasks/${taskId}/cover?v=${t.cover.v}`, { headers: { cookie: ana.cookie } });
    expect(img.status).toBe(200);
    expect(img.headers.get('content-type')).toBe('image/png');
    expect(img.headers.get('cache-control')).toContain('private');
    // Change only the section – same thumbnail
    expect((await setCover(ana, { fileId: imageId, y: 70, ratio: 1.5, alt: 'Plakatentwurf' }, null)).status).toBe(200);
    const t2 = await task();
    expect([t2.cover.y, t2.cover.v]).toEqual([70, t.cover.v]);
  });

  it('Image never publicly; Kolleg:in sees it; source in the waste bin → no image, restored → back there', async () => {
    expect((await app.request(`/api/tasks/${taskId}/cover`)).status).toBe(401);
    expect((await app.request(`/api/tasks/${taskId}/cover`, { headers: { cookie: ben.cookie } })).status).toBe(200);
    await as(ana).del(`/api/files/${imageId}`, { opId: op() });
    expect((await app.request(`/api/tasks/${taskId}/cover`, { headers: { cookie: ana.cookie } })).status).toBe(404);
    await as(ana).post(`/api/files/${imageId}/restore`, { opId: op() });
    expect((await app.request(`/api/tasks/${taskId}/cover`, { headers: { cookie: ana.cookie } })).status).toBe(200);
  });

  it('Presentation specification: Project management only; initial state without specification', async () => {
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    expect(p.display.board.mode).toBe('normal');
    const display = { list: { density: 'compact', wrap: true, props: ['due'] }, board: { mode: 'visual', props: ['cover', 'labels'] } };
    expect((await as(ben).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { display } })).status).toBe(403);
    const r = await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { display } });
    expect(r.data.display).toEqual(display);
    expect((await as(ben).get(`/api/projects/${pid}`)).data.display.board.mode).toBe('visual');
    const back = await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: r.data.version, patch: { display: null } });
    expect(back.data.display.board.mode).toBe('normal');
  });

  it('Copy as a new project: Accent and cover image (with copied file) come with', async () => {
    const copy = await as(ana).post(`/api/projects/${pid}/duplicate`, { opId: op(), name: 'Entwürfe 2' });
    expect([200, 201]).toContain(copy.status);
    const to = copy.data.id ?? copy.data.project?.id;
    const items = (await as(ana).get(`/api/projects/${to}/table?state=all`)).data.items;
    const t = items.find((x: { title: string }) => x.title === 'Plakat');
    expect(t.accent).toBe('teal');
    expect(t.cover).not.toBeNull();
    expect(t.cover.fileId).not.toBe(imageId);
    expect((await app.request(`/api/tasks/${t.id}/cover`, { headers: { cookie: ana.cookie } })).status).toBe(200);
  });

  it('Remove: reference away, source file remains', async () => {
    const r = await raw(ana, 'DELETE', `/api/tasks/${taskId}/cover?opId=${op()}`, null);
    expect(r.status).toBe(200);
    expect((await task()).cover).toBeNull();
    expect((await as(ana).get(`/api/files/${imageId}`)).data.deletedAt).toBeNull();
    expect((await app.request(`/api/tasks/${taskId}/cover`, { headers: { cookie: ana.cookie } })).status).toBe(404);
  });
});
