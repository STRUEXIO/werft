import { expect, it } from 'vitest';
import sharp from 'sharp';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

dbDescribe('Protected image previews of the shelf', () => {
  it('Provides small images, new/old versions separately and checks rights even before a cache response', async () => {
    await resetDatabase();
    const app = await makeApp();
    const { cookie, workspaceId } = await setupInstance(app);
    const stranger = await inviteNewUser(app, cookie, workspaceId, 'bild-fremd@werft.test');
    const c = client(app, cookie);
    const p = (await c.post('/api/workspaces/' + workspaceId + '/projects', { opId: op(), name: 'Fotoablage' })).data;
    const upload = async (color: string, version = false) => {
      const bytes = await sharp({ create: { width: 3072, height: 2048, channels: 3, background: color } }).png().toBuffer();
      const res = await app.request('/api/projects/' + p.id + '/files?opId=' + op() + (version ? '&same=version' : ''), { method: 'POST', headers: { cookie, origin: 'http://localhost:3999', 'content-type': 'image/png', 'x-werft-upload': '1', 'x-file-name': 'Foto.png' }, body: new Uint8Array(bytes) });
      expect(res.status).toBe(201);
      return { file: (await res.json()).file, bytes };
    };
    const first = await upload('#bb5522');
    const url = '/api/files/' + first.file.id + '/download?size=320&inline=1';
    const small = await app.request(url, { headers: { cookie } });
    expect(small.status).toBe(200);
    const bytes = Buffer.from(await small.arrayBuffer());
    expect((await sharp(bytes).metadata()).width).toBe(320);
    expect(bytes.length).toBeLessThan(first.bytes.length / 5);
    const etag = small.headers.get('etag')!;
    const original = await app.request('/api/files/' + first.file.id + '/download', { headers: { cookie } });
    expect(Buffer.from(await original.arrayBuffer())).toEqual(first.bytes);
    expect((await app.request(url, { headers: { cookie, 'if-none-match': etag } })).status).toBe(304);
    expect((await app.request(url, { headers: { cookie: stranger.cookie, 'if-none-match': etag } })).status).toBe(404);
    expect((await app.request(url)).status).not.toBe(200);
    await upload('#2255bb', true);
    const changed = await app.request(url, { headers: { cookie, 'if-none-match': etag } });
    expect(changed.status).toBe(200);
    expect(changed.headers.get('etag')).not.toBe(etag);
    const versions = (await c.get('/api/files/' + first.file.id + '/versions')).data.items;
    const older = await app.request(url + '&version=' + versions.find((v: { current: boolean }) => !v.current).id, { headers: { cookie } });
    expect(older.headers.get('etag')).toBe(etag);
    expect((await app.request(url.replace('size=320', 'size=999'), { headers: { cookie } })).status).toBe(400);
  });
});

