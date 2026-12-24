import { preview } from '../../platform/preview.js';
import { svgImageSource } from './svg.js';

/** Kleine Rasterbilder, keine dauerhaft gehaltenen PDF-Dokumente oder Original-Blobs. */
export type ThumbnailKind = 'image' | 'svg' | 'pdf' | 'video' | 'text';
export type Thumbnail = { image: string } | { text: string };
export const THUMB_MAX = 25 * 1024 * 1024;
export const TEXT_MAX = 512 * 1024;
const queue: Array<() => void> = [];
let running = 0;

export async function thumbnail(url: string, kind: ThumbnailKind, signal: AbortSignal): Promise<Thumbnail> {
  // Ordner mit vielen Dokumenten dürfen nicht gleichzeitig Dutzende PDF-Worker/Decoder starten.
  await new Promise<void>((resolve) => {
    const start = () => { running++; resolve(); };
    if (running < 2) start(); else queue.push(start);
  });
  const timed = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  try {
    timed.throwIfAborted();
    const guest = preview();
    const response = await fetch(url, { signal: timed, headers: guest ? { 'x-werft-als': guest.userId } : undefined });
    if (!response.ok || !response.body) throw new Error('Keine Vorschau');
    const max = kind === 'text' ? TEXT_MAX : THUMB_MAX;
    const reader = response.body.getReader();
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let size = 0;
    try {
      if (Number(response.headers.get('content-length')) > max) throw new Error('Vorschau zu groß');
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.byteLength;
        if (size > max) throw new Error('Vorschau zu groß');
        chunks.push(part.value);
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    const blob = new Blob(chunks);
    if (kind === 'text') return { text: (await blob.text()).slice(0, 2400) };
    const canvas = document.createElement('canvas');
    canvas.width = 480;
    canvas.height = 360;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 480, 360);
    const draw = (source: CanvasImageSource, width: number, height: number) => {
      const scale = Math.min(480 / width, 360 / height);
      ctx.drawImage(source, (480 - width * scale) / 2, (360 - height * scale) / 2, width * scale, height * scale);
    };
    if (kind === 'pdf') {
      const { openPdf } = await import('./pdf.js');
      timed.throwIfAborted();
      const doc = await openPdf(await blob.arrayBuffer(), timed);
      try {
        timed.throwIfAborted();
        const page = document.createElement('canvas');
        await doc.render(1, page, 480, 360);
        draw(page, page.width, page.height);
      } finally {
        doc.destroy();
      }
    } else if (kind === 'svg') {
      const image = new Image();
      image.src = await svgImageSource(blob);
      try {
        await image.decode();
        timed.throwIfAborted();
        draw(image, image.naturalWidth, image.naturalHeight);
      } finally { image.removeAttribute('src'); }
    } else if (kind === 'image') {
      const bitmap = await createImageBitmap(blob, { resizeWidth: 480 });
      try { draw(bitmap, bitmap.width, bitmap.height); } finally { bitmap.close(); }
    } else {
      const video = document.createElement('video');
      const objectUrl = URL.createObjectURL(blob);
      try {
        video.muted = true;
        video.preload = 'auto';
        video.src = objectUrl;
        await new Promise<void>((resolve, reject) => {
          const finish = (error?: unknown) => {
            video.onloadeddata = video.onseeked = video.onerror = null;
            timed.removeEventListener('abort', abort);
            if (error) reject(error); else resolve();
          };
          const abort = () => finish(timed.reason);
          timed.addEventListener('abort', abort, { once: true });
          video.onerror = () => finish(new Error('Video nicht darstellbar'));
          video.onloadeddata = () => {
            if (Number.isFinite(video.duration) && video.duration > 0.2) {
              video.onseeked = () => finish();
              video.currentTime = Math.min(1, video.duration / 2);
            } else finish();
          };
          if (timed.aborted) abort();
        });
        draw(video, video.videoWidth, video.videoHeight);
      } finally {
        video.removeAttribute('src');
        video.load();
        URL.revokeObjectURL(objectUrl);
      }
    }
    timed.throwIfAborted();
    return { image: canvas.toDataURL('image/webp', 0.82) };
  } finally {
    running--;
    queue.shift()?.();
  }
}
