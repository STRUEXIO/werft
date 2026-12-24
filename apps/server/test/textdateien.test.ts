import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

dbDescribe('Text files in the storage', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let user: { cookie: string; id: string }, stranger: { cookie: string; id: string }, pid: string, ws: string;
  const c = () => client(app, user.cookie);
  const create = (name: string, content = '', folderId: string | null = null, opId = op()) => c().post(`/api/projects/${pid}/files/text`, { opId, name, content, folderId });
  beforeAll(async () => {
    await resetDatabase(); app = await makeApp();
    const setup = await setupInstance(app); ws = setup.workspaceId;
    user = await inviteNewUser(app, setup.cookie, ws, 'text@werft.test');
    stranger = await inviteNewUser(app, setup.cookie, ws, 'fremd@werft.test');
    pid = (await c().post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Datei-Editor' })).data.id;
  });
  it('also creates empty UTF-8 files in the selected idempotent folder and does not replace name-like files', async () => {
    const folder = (await c().post(`/api/projects/${pid}/folders`, { opId: op(), name: 'Texte' })).data;
    const id = op(), r = await create('Leer.txt', '', folder.id, id);
    expect(r.status).toBe(201);
    expect(r.data.file).toMatchObject({ folderId: folder.id, size: 0, versionCount: 1, mime: 'text/plain' });
    expect((await create('Leer.txt', '', folder.id, id)).data.file.id).toBe(r.data.file.id);
    expect((await create('Leer.txt', 'Nicht überschreiben', folder.id)).status).toBe(409);
    expect((await c().get(`/api/files/${r.data.file.id}/text`)).data.content).toBe('');
  });
  it('receives Markdown and line breaks exactly; new version, old download and conflict protection', async () => {
    const source = '\ufeff# Überschrift\r\n\r\n**Fett** und [Link](https://example.org)\r\n\r\n- [ ] Prüfen\r\n';
    const first = await create('Plan.md', source);
    expect(first.status).toBe(201);
    const f = first.data.file;
    const read = await c().get(`/api/files/${f.id}/text`);
    expect(read.data).toMatchObject({ content: source, format: 'md', file: { version: f.version, mime: 'text/markdown' } });
    expect(read.res.headers.get('cache-control')).toBe('private, no-store');
    const body = { opId: op(), expectedVersion: f.version, content: 'Geändert 🌱\n' };
    const next = await c().put(`/api/files/${f.id}/text`, body);
    expect(next.status).toBe(201);
    expect(next.data.file).toMatchObject({ id: f.id, versionCount: 2, version: f.version + 1 });
    expect((await c().put(`/api/files/${f.id}/text`, body)).data.file.versionCount).toBe(2);
    const clash = await c().put(`/api/files/${f.id}/text`, { opId: op(), expectedVersion: f.version, content: 'Veraltet' });
    expect(clash.status).toBe(409);
    expect(clash.data.code).toBe('version_conflict');
    expect((await c().get(`/api/files/${f.id}/text`)).data.content).toBe(body.content);
    const versions = (await c().get(`/api/files/${f.id}/versions`)).data.items;
    const old = await app.request(`/api/files/${f.id}/download?version=${versions[1].id}`, { headers: { cookie: user.cookie } });
    expect(Buffer.from(await old.arrayBuffer()).toString('utf8')).toBe(source);
  });
  it('denies another projects, unknown folders, paths, binary names and too large UTF-8 content', async () => {
    const f = (await create('Privat.txt', 'Privat')).data.file;
    const other = client(app, stranger.cookie);
    expect((await other.get(`/api/files/${f.id}/text`)).status).toBe(404);
    expect((await other.put(`/api/files/${f.id}/text`, { opId: op(), expectedVersion: f.version, content: 'fremd' })).status).toBe(404);
    expect((await other.post(`/api/projects/${pid}/files/text`, { opId: op(), folderId: null, name: 'x.txt', content: 'fremd' })).status).toBe(404);
    expect((await create('../ausbruch.txt')).status).toBe(400);
    expect((await create('Programm.exe')).status).toBe(400);
    expect((await create('Null.txt', '\0')).status).toBe(422);
    expect((await create('Groß.txt', '🌱'.repeat(140_000))).status).toBe(422);
    expect((await create('Unbekannt.txt', 'x', '00000000-0000-4000-8000-000000000001')).status).toBe(422);
  });
  it('does not edit a binary file solely because of its TXT extension', async () => {
    const r = await app.request(`/api/projects/${pid}/files?opId=${op()}`, { method: 'POST', headers: { cookie: user.cookie, origin: 'http://localhost:3999', 'content-type': 'image/png', 'x-file-name': 'KeinText.txt', 'x-werft-upload': '1' }, body: 'Binaer' });
    const f = (await r.json()).file;
    expect((await c().get(`/api/files/${f.id}/text`)).status).toBe(422);
    expect((await c().put(`/api/files/${f.id}/text`, { opId: op(), expectedVersion: f.version, content: 'Ersetzen' })).status).toBe(422);
    expect((await c().get(`/api/files/${f.id}/versions`)).data.items).toHaveLength(1);
  });
});
