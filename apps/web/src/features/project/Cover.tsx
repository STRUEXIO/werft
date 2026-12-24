import { useState } from 'react';
import type { TaskDto } from '@werft/contracts';
import { dotStyle } from './Labels.js';
import '../../i18n/deLazy.js';
import { t } from '../../i18n/index.js';

/**
 * Project Island W03: Title image and accent of a task – same identity in list, board, table and window. Always
 * image over the checked task address (never public), small thumbnail, fixed height per display (no
 * uncontrolled image heights), not pullable. If the image is missing (source in the trash, no access), there is
 * simply room for the text – nothing broken.
 */
export function coverUrl(task: Pick<TaskDto, 'id' | 'cover'>) {
  return task.cover ? `/api/tasks/${task.id}/cover?v=${task.cover.v}` : '';
}

export function TaskCover({ task, className, decorative = false }: { task: Pick<TaskDto, 'id' | 'cover'>; className: string; decorative?: boolean }) {
  const [broken, setBroken] = useState<string | null>(null);
  const url = coverUrl(task);
  if (!task.cover || broken === url) return null;
  return (
    <img
      src={url}
      alt={decorative ? '' : task.cover.alt}
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => setBroken(url)}
      data-task-cover=""
      style={{ objectPosition: `50% ${task.cover.y}%` }}
      className={`block object-cover select-none ${className}`}
    />
  );
}

/** Accent as a narrow stripe – never colors titles, warnings or focus */
export function AccentBar({ accent, className }: { accent: TaskDto['accent']; className: string }) {
  if (!accent) return null;
  const d = dotStyle(accent);
  return <span aria-hidden data-accent={accent} className={`pointer-events-none absolute ${d.className} ${className}`} style={d.style} />;
}

/**
 * Create thumbnail image in the browser (original remains in the shelf): maximum 640 px wide, WebP – so a board
 * with many cards never loads the originals.
 */
export async function makeThumb(source: Blob, maxWidth = 640): Promise<{ blob: Blob; ratio: number }> {
  const bitmap = await createImageBitmap(source);
  const ratio = bitmap.width / bitmap.height;
  const scale = Math.min(1, maxWidth / bitmap.width);
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error(t('error.coverFailed')))), 'image/webp', 0.82),
  );
  // Older browsers deliver a PNG instead of WebP – both are accepted by the server
  return { blob, ratio: ratio || w / h };
}
