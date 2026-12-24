import { createServer, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config } from '../app/config.js';
import * as files from './files.js';

/**
 * ADR 0276: S3 driver against a small in-memory S3 (PUT, GET with range, HEAD, DELETE, copy). Checks that requests are
 * SigV4-signed and addressed path-style with the prefix. Real services are checked separately (docs/operations).
 */
const objects = new Map<string, Buffer>();
const seen: { method: string; path: string; auth: string }[] = [];
let server: Server;
let endpoint = '';

beforeAll(async () => {
  server = createServer((req, res) => {
    const auth = String(req.headers.authorization ?? '');
    seen.push({ method: req.method!, path: req.url!, auth });
    if (!auth.startsWith('AWS4-HMAC-SHA256 Credential=AKTEST/') || !req.headers['x-amz-date']) {
      res.statusCode = 403;
      return res.end('<Error><Code>AccessDenied</Code></Error>');
    }
    const key = decodeURIComponent(req.url!.split('?')[0]!);
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (req.method === 'PUT') {
        const src = req.headers['x-amz-copy-source'];
        if (src) {
          const from = objects.get(decodeURIComponent(String(src)));
          if (!from) return void ((res.statusCode = 404), res.end());
          objects.set(key, from);
          return res.end('<CopyObjectResult/>');
        }
        objects.set(key, Buffer.concat(chunks));
        return res.end();
      }
      const obj = objects.get(key);
      if (req.method === 'DELETE') return void (objects.delete(key), (res.statusCode = 204), res.end());
      if (!obj) return void ((res.statusCode = 404), res.end());
      if (req.method === 'HEAD') return void (res.setHeader('content-length', obj.length), res.end());
      const m = /^bytes=(\d+)-(\d+)$/.exec(String(req.headers.range ?? ''));
      if (m) {
        res.statusCode = 206;
        return res.end(obj.subarray(Number(m[1]), Number(m[2]) + 1));
      }
      res.end(obj);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  (config as { s3: unknown }).s3 = { endpoint, region: 'eu-central-1', bucket: 'werft-test', accessKeyId: 'AKTEST', secretAccessKey: 'geheim', prefix: 'instanz-a', pathStyle: true };
  files.resetStorageDriver();
});

afterAll(async () => {
  (config as { s3: unknown }).s3 = null;
  files.resetStorageDriver();
  await new Promise((r) => server.close(r));
});

const key = () => `${randomUUID()}/${randomUUID()}`;
const text = async (s: ReadableStream) => Buffer.from(await new Response(s).arrayBuffer()).toString();

describe('S3-Speicher (ADR 0276)', () => {
  it('legt ab, liest ganz und in Bereichen, kennt die Größe', async () => {
    expect(files.storageKind()).toBe('s3');
    const k = key();
    const r = await files.storeBuffer(Buffer.from('Hallo Werft aus S3'), k);
    expect(r.size).toBe(18);
    expect(objects.has(`/werft-test/instanz-a/${k}`)).toBe(true);
    expect(await files.fileSize(k)).toBe(18);
    expect(await files.exists(k)).toBe(true);
    expect((await files.readAll(k)).toString()).toBe('Hallo Werft aus S3');
    const part = await files.open(k, { start: 6, end: 10 });
    expect(part.size).toBe(18);
    expect(await text(part.stream)).toBe('Werft');
    expect(seen.every((s) => s.auth.includes('/eu-central-1/s3/aws4_request'))).toBe(true);
  });

  it('übernimmt Uploads, kopiert und löscht; Fehlendes verhält sich wie beim Volume', async () => {
    const k = key();
    const up = await files.receive(new Response('Upload-Inhalt').body);
    await files.commit(up.tmpPath, k);
    expect((await files.readAll(k)).toString()).toBe('Upload-Inhalt');
    const k2 = key();
    expect(await files.copy(k, k2)).toBe(true);
    expect((await files.readAll(k2)).toString()).toBe('Upload-Inhalt');
    await files.remove(k);
    expect(await files.exists(k)).toBe(false);
    await expect(files.fileSize(k)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(files.open(k)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await files.copy(k, key())).toBe(false);
  });

  it('lehnt fremde Schlüssel ab', async () => {
    await expect(files.storeBuffer(Buffer.from('x'), '../ausbruch')).rejects.toThrow(/Ungültiger Dateischlüssel/);
  });
});
