import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { INLINE_IMAGE_TYPES } from '@werft/domain';
import { AppError, badRequest, notFound } from '../app/errors.js';
import * as files from './files.js';

export const IMAGE_SIZES = [320, 1280] as const;
export type ImageSize = typeof IMAGE_SIZES[number];
const pending = new Map<string, Promise<Buffer>>();
const waiting: Array<() => void> = [];
let running = 0;
// Zwei Decoder reichen auch bei großen Fotoordnern; keine beliebigen Größen oder unbeschränkte Warteschlange.
async function slot<T>(work: () => Promise<T>): Promise<T> {
  if (running >= 2) {
    if (waiting.length >= 128) throw new AppError(429, 'rate_limited', 'Zu viele Bildvorschauen – bitte warte einen Moment.');
    await new Promise<void>(resolve => waiting.push(resolve));
  } else running++;
  try { return await work(); }
  finally { const next = waiting.shift(); if (next) next(); else running--; }
}

/** Cache je unveränderlichem Speicherobjekt, nicht je Dateiname. Nur nach fachlicher Zugriffsprüfung aufrufen. */
export async function imageBytes(key: string, size: ImageSize): Promise<Buffer> {
  if (!(await files.exists(key))) throw notFound('Die Datei fehlt im Speicher.');
  const dir = files.imageCachePath(key), target = path.join(dir, size + '.webp');
  try { return await readFile(target); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  const id = key + ':' + size;
  const had = pending.get(id);
  if (had) return had;
  const work = slot(async () => {
    // Ein anderer Prozess kann das Ergebnis während der Wartezeit bereits abgelegt haben.
    try { return await readFile(target); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    let bytes: Buffer;
    try {
      // ADR 0276: Quelle über den Speicher lesen (Volume oder S3), nicht über einen Dateipfad
      const source = await files.readAll(key);
      const image = sharp(source, { limitInputPixels: 64_000_000, failOn: 'warning', animated: false });
      const metadata = await image.metadata();
      if (!['jpeg', 'png', 'webp', 'gif'].includes(metadata.format ?? '')) throw new Error('Kein Rasterbild');
      bytes = await image.autoOrient().resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true }).webp({ quality: size === 320 ? 76 : 84, effort: 3 }).toBuffer();
    } catch { throw new AppError(415, 'unprocessable', 'Für dieses Bild ist keine verkleinerte Vorschau verfügbar.'); }
    if (!(await files.exists(key))) throw notFound('Die Datei fehlt im Speicher.');
    await mkdir(dir, { recursive: true });
    const temp = path.join(dir, randomUUID() + '.tmp');
    try { await writeFile(temp, bytes); await rename(temp, target); }
    finally { await rm(temp, { force: true }); }
    return bytes;
  });
  pending.set(id, work);
  try { return await work; } finally { pending.delete(id); }
}

/** Dieselbe geschützte Download-Route mit fester Vorschaugröße; Originalabrufe bleiben unverändert. */
export async function imageResponse(request: Request, row: { storageKey: string; mime: string }, size: string | undefined, cache = 'private, no-cache'): Promise<Response | null> {
  if (size === undefined) return null;
  if (size !== '320' && size !== '1280') throw badRequest('Ungültige Bildgröße.');
  if (!(INLINE_IMAGE_TYPES as readonly string[]).includes(row.mime)) throw new AppError(415, 'unprocessable', 'Für diese Datei gibt es keine Bildvorschau.');
  const bytes = await imageBytes(row.storageKey, Number(size) as ImageSize);
  const etag = '"' + createHash('sha256').update(bytes).digest('hex') + '"';
  const headers = { 'content-type': 'image/webp', 'content-disposition': 'inline', 'content-length': String(bytes.length), 'x-content-type-options': 'nosniff', 'content-security-policy': "sandbox; default-src 'none'", 'cache-control': cache, 'etag': etag };
  if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers });
  return new Response(new Uint8Array(bytes), { headers });
}

