import { preview } from '../../platform/preview.js';

export const SVG_MAX = 25 * 1024 * 1024;
export const isSvg = (mime: string, name: string) => mime.split(';')[0]!.trim().toLowerCase() === 'image/svg+xml' || /\.svg$/i.test(name);

/** Nur als img-Quelle verwenden: kein HTML, iframe oder object. Data-URLs haben einen eigenen Ursprung. */
export function svgImageSource(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob.slice(0, blob.size, 'image/svg+xml'));
  });
}

/** Der Server liefert SVG weiterhin ausschließlich als Download. Rechte und Vorschaurolle bleiben erhalten. */
export async function loadSvgImage(url: string, signal: AbortSignal): Promise<string> {
  const guest = preview();
  const response = await fetch(url, { signal, headers: guest ? { 'x-werft-als': guest.userId } : undefined });
  if (!response.ok || !response.body) throw new Error('Keine SVG-Vorschau');
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    if (Number(response.headers.get('content-length')) > SVG_MAX) throw new Error('SVG zu groß');
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > SVG_MAX) throw new Error('SVG zu groß');
      chunks.push(part.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  signal.throwIfAborted();
  return svgImageSource(new Blob(chunks));
}
