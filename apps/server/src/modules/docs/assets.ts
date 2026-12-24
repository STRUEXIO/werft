import { open } from 'node:fs/promises';
import * as files from '../../platform/files.js';
import { notFound } from '../../app/errors.js';

export const VIDEO_TYPES = ['video/mp4', 'video/webm'];

/** Nur passive Medien: Content-Type allein reicht bei Videos nicht. */
export function matchesVideo(mime: string, head: Uint8Array): boolean {
  const b = Buffer.from(head);
  if (mime === 'video/mp4') return b.length >= 12 && b.toString('ascii', 4, 8) === 'ftyp';
  if (mime === 'video/webm') return b.length >= 8 && b.readUInt32BE(0) === 0x1a45dfa3 && b.includes(Buffer.from('webm'));
  return false;
}

export async function validVideoUpload(mime: string, path: string): Promise<boolean> {
  const f = await open(path, 'r');
  try {
    const head = Buffer.alloc(4096);
    const { bytesRead } = await f.read(head, 0, head.length, 0);
    return matchesVideo(mime, head.subarray(0, bytesRead));
  } finally { await f.close(); }
}

/** Einzelner Bytebereich für Browser-Medien; null = unzulässig, undefined = vollständiger Abruf. */
export function byteRange(value: string | undefined, size: number): { start: number; end: number } | null | undefined {
  if (!value) return undefined;
  const m = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!m || (!m[1] && !m[2]) || size < 1) return null;
  const suffix = !m[1];
  const a = Number(suffix ? m[2] : m[1]);
  const end = suffix || !m[2] ? size - 1 : Math.min(Number(m[2]), size - 1);
  const start = suffix ? Math.max(0, size - a) : a;
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(end) || (suffix && a === 0) || start >= size || start > end) return null;
  return { start, end };
}

/** Erst nach der Zugriffsprüfung aufrufen; jeder Teilabruf durchläuft dieselben Rechte. */
export async function assetResponse(asset: { storageKey: string; mime: string }, range: string | undefined, cache = 'private, no-cache'): Promise<Response> {
  const size = await files.fileSize(asset.storageKey).catch(() => { throw notFound('Die Mediendatei fehlt im Speicher.'); });
  const part = byteRange(range, size);
  const headers = new Headers({
    'content-type': asset.mime, 'content-disposition': 'inline',
    'x-content-type-options': 'nosniff', 'content-security-policy': "sandbox; default-src 'none'",
    'cache-control': cache, 'accept-ranges': 'bytes', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex, nofollow',
  });
  if (part === null) {
    headers.set('content-range', `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  }
  if (part) headers.set('content-range', `bytes ${part.start}-${part.end}/${size}`);
  headers.set('content-length', String(part ? part.end - part.start + 1 : size));
  const { stream } = await files.open(asset.storageKey, part);
  return new Response(stream, { status: part ? 206 : 200, headers });
}
