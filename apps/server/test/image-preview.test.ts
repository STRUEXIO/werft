import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
const settings = vi.hoisted(() => ({ dataDir: '' }));
vi.mock('../src/app/config.js', () => ({ config: settings }));
import * as files from '../src/platform/files.js';
import { imageBytes, imageResponse } from '../src/platform/imagePreview.js';
const key = () => randomUUID() + '/' + randomUUID();
let root: string;
beforeAll(async () => { root = await mkdtemp(path.join(tmpdir(), 'werft-images-')); settings.dataDir = root; });
afterAll(async () => {
  // Nur das in diesem Test frisch angelegte Verzeichnis entfernen.
  const rel = path.relative(tmpdir(), root);
  if (!rel.startsWith('werft-images-') || rel.includes(path.sep)) throw new Error('Unsicheres Testverzeichnis');
  await rm(root, { recursive: true, force: true });
});
it('erzeugt begrenzte WebP-Größen, orientiert EXIF und lässt Originalbytes unverändert', async () => {
  const id = key();
  const original = await sharp({ create: { width: 2400, height: 1600, channels: 3, background: '#bb5522' } }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
  await files.storeBuffer(original, id);
  const a = await sharp(await imageBytes(id, 320)).metadata();
  const b = await sharp(await imageBytes(id, 1280)).metadata();
  expect(a).toMatchObject({ format: 'webp', width: 213, height: 320 });
  expect(b).toMatchObject({ format: 'webp', width: 853, height: 1280 });
  expect(a.orientation).toBeUndefined();
  expect(await files.readAll(id)).toEqual(original);
});
it('fasst gleichzeitige Abrufe zusammen und nutzt anschließend den Cache', async () => {
  const id = key();
  await files.storeBuffer(await sharp({ create: { width: 600, height: 400, channels: 4, background: '#aa44aa80' } }).png().toBuffer(), id);
  const spy = vi.spyOn(sharp.prototype, 'webp');
  try {
    const results = await Promise.all(Array.from({ length: 10 }, () => imageBytes(id, 320)));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(results.every(b => b.equals(results[0]!))).toBe(true);
    await imageBytes(id, 320);
    expect(spy).toHaveBeenCalledTimes(1);
    expect((await sharp(results[0]).metadata()).hasAlpha).toBe(true);
  } finally { spy.mockRestore(); }
});
it('trennt verschiedene Quellfassungen und entfernt den Cache mit der Quelle', async () => {
  const a = key(), b = key();
  for (const [id, color] of [[a, 'red'], [b, 'blue']]) await files.storeBuffer(await sharp({ create: { width: 80, height: 60, channels: 3, background: color! } }).png().toBuffer(), id!);
  expect((await imageBytes(a, 320)).equals(await imageBytes(b, 320))).toBe(false);
  await files.remove(a);
  await expect(stat(files.imageCachePath(a))).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(imageBytes(a, 320)).rejects.toMatchObject({ status: 404 });
  expect((await sharp(await imageBytes(b, 320)).metadata()).width).toBe(80);
});
it('liefert private Antworten und 304; freie Größen, aktive Formate und beschädigte Bilder werden abgewiesen', async () => {
  const id = key();
  await files.storeBuffer(await sharp({ create: { width: 64, height: 48, channels: 3, background: 'olive' } }).png().toBuffer(), id);
  const row = { storageKey: id, mime: 'image/png' }, req = new Request('http://localhost/image');
  expect(await imageResponse(req, row, undefined)).toBeNull();
  const res = (await imageResponse(req, row, '320'))!;
  expect(res.headers.get('cache-control')).toBe('private, no-cache');
  expect(res.headers.get('content-type')).toBe('image/webp');
  expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  const same = new Request(req, { headers: { 'if-none-match': res.headers.get('etag')! } });
  expect((await imageResponse(same, row, '320'))!.status).toBe(304);
  await expect(imageResponse(req, row, '9999')).rejects.toMatchObject({ status: 400 });
  await expect(imageResponse(req, { ...row, mime: 'image/svg+xml' }, '320')).rejects.toMatchObject({ status: 415 });
  const bad = key(); await files.storeBuffer(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="100" height="100"/></svg>'), bad);
  await expect(imageBytes(bad, 320)).rejects.toMatchObject({ status: 415 });
  await expect(imageBytes('../escape', 320)).rejects.toThrow('Dateischlüssel');
});

