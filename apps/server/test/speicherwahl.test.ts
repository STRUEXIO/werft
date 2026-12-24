import { createServer, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { config } from '../src/app/config.js';
import * as files from '../src/platform/files.js';
import { runStorageMove } from '../src/modules/administration/storageBackend.js';
import { client, dbDescribe, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/**
 * ADR 0280: file storage chosen in the administration. Checked before use, keys never returned, switching loses no
 * file (reads fall back to the previous storage until the move is done), the environment wins.
 */
const objects = new Map<string, Buffer>();
let server: Server;
let endpoint = '';

function fakeS3() {
  return createServer((req, res) => {
    const auth = String(req.headers.authorization ?? '');
    if (!auth.startsWith('AWS4-HMAC-SHA256 Credential=AKTEST/')) {
      res.statusCode = 403;
      return res.end('<Error><Code>InvalidAccessKeyId</Code></Error>');
    }
    const [p, query] = req.url!.split('?');
    const key = decodeURIComponent(p!);
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (req.method === 'GET' && new URLSearchParams(query).get('list-type') === '2') {
        const prefix = `${key.replace(/\/$/, '')}/${new URLSearchParams(query).get('prefix') ?? ''}`;
        const keys = [...objects.keys()].filter((k) => k.startsWith(prefix)).map((k) => k.slice(key.replace(/\/$/, '').length + 1));
        return res.end(`<ListBucketResult><IsTruncated>false</IsTruncated>${keys.map((k) => `<Contents><Key>${k}</Key></Contents>`).join('')}</ListBucketResult>`);
      }
      if (req.method === 'PUT') return void (objects.set(key, Buffer.concat(chunks)), res.end());
      const obj = objects.get(key);
      if (req.method === 'DELETE') return void (objects.delete(key), (res.statusCode = 204), res.end());
      if (!obj) return void ((res.statusCode = 404), res.end());
      if (req.method === 'HEAD') return void (res.setHeader('content-length', obj.length), res.end());
      res.end(obj);
    });
  });
}

dbDescribe('Dateispeicher in der Verwaltung (ADR 0280)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: string;
  const s3 = (o: Record<string, unknown> = {}) => ({ kind: 's3', endpoint, region: 'eu-central-1', bucket: 'werft-test', prefix: 'inst', pathStyle: true, accessKeyId: 'AKTEST', secretAccessKey: 'geheim-123', allowHttp: true, ...o });
  const get = async () => (await client(app, admin).get('/api/admin/storage-backend')).data;
  const put = async (target: unknown) => client(app, admin).put('/api/admin/storage-backend', { opId: op(), expectedVersion: (await get()).version, target });
  const key = () => `${randomUUID()}/${randomUUID()}`;

  beforeAll(async () => {
    server = fakeS3();
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    await resetDatabase();
    app = await makeApp();
    ({ cookie: admin } = await setupInstance(app));
    files.configureStorage(null);
  });
  afterAll(async () => {
    files.configureStorage(null);
    (config as { s3: unknown }).s3 = null;
    files.resetStorageDriver();
    await new Promise((r) => server.close(r));
  });

  it('prüft Ziele, bevor sie gelten; http nur ausdrücklich', async () => {
    expect((await get()).origin).toBe('default');
    const bad = await client(app, admin).post('/api/admin/storage-backend/check', { target: s3({ accessKeyId: 'FALSCH' }) });
    expect(bad.data.ok).toBe(false);
    expect(bad.data.detail).toMatch(/403/);
    expect((await client(app, admin).post('/api/admin/storage-backend/check', { target: s3() })).data).toEqual({ ok: true, detail: null });
    expect((await put(s3({ allowHttp: false }))).status).toBe(422);
    expect((await put(s3({ accessKeyId: 'FALSCH' }))).status).toBe(422);
    expect(files.storageKind()).toBe('volume');
  });

  it('wechselt ohne Verlust: alte Dateien werden übertragen, Schlüssel nie gezeigt', async () => {
    const old = key();
    await files.storeBuffer(Buffer.from('vom Volume'), old);
    const r = await put(s3());
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.data)).not.toContain('geheim-123');
    expect(r.data).toMatchObject({ origin: 'instance', active: { kind: 's3', bucket: 'werft-test', hasSecret: true } });
    expect(files.storageKind()).toBe('s3');
    // until moved, the file is read from the volume; new files go to S3
    expect((await files.readAll(old)).toString()).toBe('vom Volume');
    const fresh = key();
    await files.storeBuffer(Buffer.from('neu'), fresh);
    expect(objects.has(`/werft-test/inst/${fresh}`)).toBe(true);
    await runStorageMove();
    const after = await get();
    expect(after.move).toMatchObject({ state: 'done', from: 'volume', to: 's3', failed: 0 });
    expect(after.move.copied).toBeGreaterThanOrEqual(1);
    expect(objects.get(`/werft-test/inst/${old}`)?.toString()).toBe('vom Volume');
    expect((await files.readAll(old)).toString()).toBe('vom Volume');
    const ops = (await client(app, admin).get('/api/admin/settings')).data;
    expect(JSON.stringify(ops)).not.toContain('geheim-123');
  });

  it('neuer Schlüssel ohne Geheimnis nicht möglich; gleiche Key-ID behält es', async () => {
    expect((await put(s3({ secretAccessKey: undefined, accessKeyId: 'AKTEST-NEU' }))).status).toBe(422);
    const same = await put(s3({ secretAccessKey: undefined }));
    expect(same.status).toBe(200);
    expect(same.data.move.state).toBe('done');
  });

  it('zurück aufs Volume überträgt wieder', async () => {
    const inS3 = key();
    await files.storeBuffer(Buffer.from('aus S3'), inS3);
    expect((await put({ kind: 'volume' })).status).toBe(200);
    expect(files.storageKind()).toBe('volume');
    expect((await files.readAll(inS3)).toString()).toBe('aus S3');
    await runStorageMove();
    expect((await get()).move).toMatchObject({ state: 'done', from: 's3', to: 'volume' });
    objects.clear();
    expect((await files.readAll(inS3)).toString()).toBe('aus S3');
  });

  it('die Serverkonfiguration hat Vorrang', async () => {
    (config as { s3: unknown }).s3 = { endpoint, region: 'eu-central-1', bucket: 'fest', accessKeyId: 'AKTEST', secretAccessKey: 'x', prefix: '', pathStyle: true };
    files.resetStorageDriver();
    expect((await get()).origin).toBe('server');
    expect((await put({ kind: 'volume' })).status).toBe(422);
    (config as { s3: unknown }).s3 = null;
    files.resetStorageDriver();
  });

  it('nur Instanz-Admins', async () => {
    expect((await client(app).get('/api/admin/storage-backend')).status).toBe(401);
  });
});
