import { unprocessable } from '../app/errors.js';

/**
 * ADR 0250: a small picture (profile photo, logo) must really be a small raster image – magic bytes and size are
 * checked, the browser has already scaled it. Stored as a data URL; served as bytes.
 */
export function checkedSmallImage(image: string | null | undefined, field = 'photo'): string | null {
  if (!image) return null;
  const [head, data] = image.split(',');
  const b = Buffer.from(data ?? '', 'base64');
  const ok =
    head === 'data:image/png;base64'
      ? b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      : head === 'data:image/jpeg;base64'
        ? b[0] === 255 && b[1] === 216 && b[2] === 255
        : head === 'data:image/webp;base64' && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP';
  if (!ok || b.length > 64_000) throw unprocessable('Bitte ein kleines PNG-, JPEG- oder WebP-Bild wählen.', { [field]: ['ungültig'] });
  return image;
}

export function smallImageBytes(image: string): { type: string; bytes: Buffer } {
  const [head, data] = image.split(',');
  return { type: head!.slice(5, head!.indexOf(';')), bytes: Buffer.from(data ?? '', 'base64') };
}
