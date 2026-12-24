import { useSheetDocked } from '../../ui/Sheet.js';
import { useEffect, useRef, useState } from 'react';
import type { FileCommentDto, FileDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { useFileCommentList } from './FileComments.js';
import { clock, MarkLayer, marks, media, useMarks } from './markers.js';

/**
 * ADR 0341: video and audio with feedback at points in time. The player registers itself, so feedback can read
 * the time and jump to it. Spots on a video belong to a point in time and show while the video stands there.
 * Below the player a timeline shows every feedback of this version; a tap jumps there and pauses.
 */
export function MediaPreview({ file, src, kind, versionNumber }: { file: FileDto; src: string; kind: 'video' | 'audio'; versionNumber: number }) {
  const full = useSheetDocked().full;
  const ref = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  useEffect(() => {
    media.register(file.id, ref.current);
    return () => media.register(file.id, null);
  }, [file.id, src]);
  const events = {
    onLoadedMetadata: (e: { currentTarget: HTMLMediaElement }) => setDuration(Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0),
    onDurationChange: (e: { currentTarget: HTMLMediaElement }) => setDuration(Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0),
    onTimeUpdate: (e: { currentTarget: HTMLMediaElement }) => setTime(e.currentTarget.currentTime),
    onSeeked: (e: { currentTarget: HTMLMediaElement }) => setTime(e.currentTarget.currentTime),
  };
  return (
    <div className="space-y-2" data-media-preview={kind}>
      {kind === 'video' ? (
        <div className="relative mx-auto w-fit max-w-full" data-markable="">
          <video ref={ref} controls playsInline preload="metadata" src={src} className={`block ${full ? 'max-h-[calc(100vh-14rem)]' : 'max-h-[70vh]'} max-w-full rounded-lg bg-black`} aria-label={file.name} {...events} />
          <MarkLayer projectId={file.projectId} fileId={file.id} versionNumber={versionNumber} time={time} />
        </div>
      ) : (
        <audio ref={ref} controls preload="metadata" src={src} className="w-full" aria-label={file.name} {...events} />
      )}
      <TimeMarks file={file} versionNumber={versionNumber} duration={duration} time={time} />
    </div>
  );
}

function tone(c: FileCommentDto) {
  if (c.task) return c.task.done ? 'bg-emerald-600' : 'bg-red-600';
  return c.state === 'resolved' ? 'bg-zinc-400' : 'bg-amber-500';
}

function TimeMarks({ file, versionNumber, duration, time }: { file: FileDto; versionNumber: number; duration: number; time: number }) {
  const { items } = useFileCommentList(file.projectId, file.id);
  const s = useMarks();
  const here = items
    .filter((c) => !c.parentId && !c.deleted && c.anchor?.t !== undefined && c.versionNumber === versionNumber)
    .sort((a, b) => a.anchor!.t! - b.anchor!.t!);
  const draft = s.fileId === file.id && s.draft?.t !== undefined ? s.draft.t : null;
  if (!duration || (!here.length && draft === null)) return null;
  const pos = (v: number) => `${Math.min(100, Math.max(0, (v / duration) * 100))}%`;
  return (
    <div role="group" aria-label={t('marks.timeline')} data-time-marks="" className="relative mx-3 h-11">
      <span aria-hidden className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-zinc-200 dark:bg-zinc-700" />
      <span aria-hidden className="absolute top-1/2 h-1 -translate-y-1/2 rounded-full bg-zinc-400 dark:bg-zinc-500" style={{ width: pos(time) }} />
      {here.map((c) => (
        <button
          key={c.id}
          type="button"
          data-time-mark={c.id}
          aria-label={t('marks.timePin', { time: clock(c.anchor!.t!), text: c.body.slice(0, 80) })}
          aria-pressed={s.fileId === file.id && s.active === c.id}
          onClick={() => {
            media.seek(file.id, c.anchor!.t!);
            marks.set({ active: c.id, from: 'pin' });
          }}
          className="absolute top-1/2 grid size-11 -translate-x-1/2 -translate-y-1/2 place-items-center"
          style={{ left: pos(c.anchor!.t!) }}
        >
          <span className={`block size-3.5 rounded-full shadow ring-2 ring-white ${tone(c)} ${s.fileId === file.id && s.active === c.id ? 'scale-150' : ''}`} />
        </button>
      ))}
      {draft !== null && <span aria-hidden data-time-draft="" className="pointer-events-none absolute top-1/2 block size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--color-accent)] ring-2 ring-white" style={{ left: pos(draft) }} />}
    </div>
  );
}
