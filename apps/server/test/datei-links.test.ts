import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/** 0.299.0 (ADR 0306): links in the files – an Internet shortcut with the address on its version */
dbDescribe('Links in the files', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let user: { cookie: string; id: string }, stranger: { cookie: string; id: string }, pid: string;
  const c = () => client(app, user.cookie);
  const create = (title: string, url: string, folderId: string | null = null, opId = op()) => c().post(`/api/projects/${pid}/files/link`, { opId, title, url, folderId });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app);
    user = await inviteNewUser(app, s.cookie, s.workspaceId, 'links@werft.test');
    stranger = await inviteNewUser(app, s.cookie, s.workspaceId, 'fremd@werft.test');
    pid = (await c().post(`/api/workspaces/${s.workspaceId}/projects`, { opId: op(), name: 'Linksammlung' })).data.id;
  });

  it('creates a link entry idempotently; same title gets a number; only http(s) without credentials', async () => {
    const folder = (await c().post(`/api/projects/${pid}/folders`, { opId: op(), name: 'Förderung' })).data;
    const id = op();
    const r = await create('Förderportal / Land', 'https://foerderung.example.org/antrag?x=1', folder.id, id);
    expect(r.status).toBe(201);
    expect(r.data.file).toMatchObject({ name: 'Förderportal Land.url', folderId: folder.id, mime: 'application/internet-shortcut', link: 'https://foerderung.example.org/antrag?x=1', versionCount: 1 });
    expect((await create('Förderportal / Land', 'https://foerderung.example.org/antrag?x=1', folder.id, id)).data.file.id).toBe(r.data.file.id);
    const again = await create('Förderportal Land', 'https://andere.example.org', folder.id);
    expect(again.status).toBe(201);
    expect(again.data.file.name).toBe('Förderportal Land (2).url');
    for (const bad of ['javascript:alert(1)', 'ftp://x.example.org', 'https://nutzer:geheim@x.example.org', 'nur text', 'data:text/html,hi']) expect((await create('x', bad)).status).toBe(400);
    expect((await client(app, stranger.cookie).post(`/api/projects/${pid}/files/link`, { opId: op(), title: 'x', url: 'https://x.example.org', folderId: null })).status).toBe(404);
  });

  it('download is an Internet shortcut; changing the address is a new version; restoring brings the old address back', async () => {
    const f = (await create('Anmeldeseite', 'https://anmeldung.example.org')).data.file;
    const dl = await app.request(`/api/files/${f.id}/download`, { headers: { cookie: user.cookie } });
    expect(dl.status).toBe(200);
    expect(await dl.text()).toBe('[InternetShortcut]\r\nURL=https://anmeldung.example.org\r\n');
    const up = await c().put(`/api/files/${f.id}/link`, { opId: op(), expectedVersion: f.version, url: 'https://neu.example.org/anmeldung' });
    expect(up.status).toBe(201);
    expect(up.data.file).toMatchObject({ link: 'https://neu.example.org/anmeldung', versionCount: 2, name: 'Anmeldeseite.url' });
    expect((await c().put(`/api/files/${f.id}/link`, { opId: op(), expectedVersion: f.version, url: 'https://zu-spaet.example.org' })).status).toBe(409);
    const versions = (await c().get(`/api/files/${f.id}/versions`)).data.items as { id: string; number: number; link: string | null }[];
    expect(versions.map((v) => [v.number, v.link])).toEqual([[2, 'https://neu.example.org/anmeldung'], [1, 'https://anmeldung.example.org']]);
    const back = await c().post(`/api/files/${f.id}/versions/${versions[1]!.id}/restore`, { opId: op() });
    expect(back.status).toBeLessThan(300);
    expect((await c().get(`/api/files/${f.id}`)).data.link).toBe('https://anmeldung.example.org');
  });

  it('an upload never becomes a version of a link', async () => {
    const f = (await create('Nur Link', 'https://nur.example.org')).data.file;
    const up = await app.request(`/api/files/${f.id}/versions?opId=${op()}`, { method: 'POST', headers: { cookie: user.cookie, origin: 'http://localhost:3999', 'content-type': 'text/plain', 'x-file-name': encodeURIComponent('notiz.txt'), 'x-werft-upload': '1' }, body: new TextEncoder().encode('hallo') });
    expect(up.status).toBe(422);
    expect((await c().get(`/api/files/${f.id}`)).data).toMatchObject({ link: 'https://nur.example.org', versionCount: 1 });
  });

  it('only links can be changed as links; ordinary files carry no link', async () => {
    const t = (await c().post(`/api/projects/${pid}/files/text`, { opId: op(), name: 'notiz.txt', content: 'x', folderId: null })).data.file;
    expect(t.link).toBeNull();
    expect((await c().put(`/api/files/${t.id}/link`, { opId: op(), expectedVersion: t.version, url: 'https://x.example.org' })).status).toBe(422);
  });

  it('ADR 0335: the files query filters links only (link list in the overview)', async () => {
    const r = (await c().get(`/api/projects/${pid}/files/query?scope=project&link=1&limit=50`)).data as { files: { link: string | null }[]; total: number };
    expect(r.total).toBeGreaterThan(0);
    expect(r.files.every((f) => !!f.link)).toBe(true);
    const all = (await c().get(`/api/projects/${pid}/files/query?scope=project&limit=50`)).data as { files: { link: string | null }[] };
    expect(all.files.some((f) => !f.link)).toBe(true);
  });
});
