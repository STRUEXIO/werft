import { useEffect, useRef, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from 'react';
import type { FileCommentAnchorDto, FileCommentDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { useFileCommentList } from './FileComments.js';

/**
 * Markierungen an Dateien (G15, ADR 0094): Rückmeldungen zeigen auf eine Stelle im Bild oder auf einer PDF-Seite –
 * als Punkt (tippen/klicken) oder Rahmen (ziehen). Gemeinsamer Zustand für Vorschau und Rückmeldungen: Markieren an/aus,
 * Entwurf der Markierung, hervorgehobene Rückmeldung. Koordinaten sind Anteile (0–1) der angezeigten Seite.
 */
export type Anchor = FileCommentAnchorDto & { x: number; y: number };
interface State {
  fileId: string | null;
  picking: boolean;
  /** ADR 0341: a draft may be a point in time only (video/audio) */
  draft: FileCommentAnchorDto | null;
  active: string | null;
  /** wer `active` gesetzt hat – die andere Seite holt es in den Blick */
  from: 'pin' | 'list' | null;
}
let state: State = { fileId: null, picking: false, draft: null, active: null, from: null };
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
export const marks = {
  get: () => state,
  set(p: Partial<State>) {
    state = { ...state, ...p };
    emit();
  },
  reset(fileId: string | null) {
    state = { fileId, picking: false, draft: null, active: null, from: null };
    emit();
  },
  subscribe(f: () => void) {
    subs.add(f);
    return () => void subs.delete(f);
  },
};
export const useMarks = () => useSyncExternalStore(marks.subscribe, marks.get, marks.get);

export { clock } from './clock.js';

/**
 * ADR 0341: the player of the open video/audio file – feedback reads its time, jumps to a point and pauses.
 * A jump requested before the player is ready (opened from a task) waits for its metadata.
 */
let player: { fileId: string; el: HTMLMediaElement } | null = null;
const pending = new Map<string, number>();
export const media = {
  register(fileId: string, el: HTMLMediaElement | null) {
    if (el) {
      player = { fileId, el };
      const t = pending.get(fileId);
      if (t !== undefined) {
        pending.delete(fileId);
        const go = () => media.seek(fileId, t);
        if (el.readyState >= 1) go();
        else el.addEventListener('loadedmetadata', go, { once: true });
      }
    } else if (player?.fileId === fileId) player = null;
  },
  el: (fileId: string) => (player?.fileId === fileId ? player.el : null),
  time(fileId: string): number | null {
    const el = media.el(fileId);
    return el ? Math.round(el.currentTime * 10) / 10 : null;
  },
  playing: (fileId: string) => {
    const el = media.el(fileId);
    return !!el && !el.paused && !el.ended;
  },
  pause: (fileId: string) => media.el(fileId)?.pause(),
  seek(fileId: string, t: number) {
    const el = media.el(fileId);
    if (!el) return void pending.set(fileId, t);
    el.pause();
    el.currentTime = t;
  },
};

/** Fortlaufende Nummern der markierten Rückmeldungen (in Reihenfolge des Anlegens) – gleich in Vorschau und Liste */
export function markNumbers(items: readonly FileCommentDto[]): Map<string, number> {
  const m = new Map<string, number>();
  [...items]
    .filter((c) => !c.parentId && !c.deleted && c.anchor && c.anchor.x !== undefined)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .forEach((c, i) => m.set(c.id, i + 1));
  return m;
}

const clamp = (v: number) => Math.min(1, Math.max(0, v));
const round = (v: number) => Math.round(v * 10_000) / 10_000;

/** Ebene über einem Bild bzw. einer PDF-Seite: Markierungen der angezeigten Fassung + Markieren per Zeiger */
export function MarkLayer({ projectId, fileId, versionNumber, page, time }: { projectId: string; fileId: string; versionNumber: number; page?: number; /** ADR 0341: video – only spots at this point in time */ time?: number }) {
  const s = useMarks();
  const { items } = useFileCommentList(projectId, fileId);
  const box = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const numbers = markNumbers(items);
  const near = (c: FileCommentDto) => (time === undefined ? c.anchor!.t === undefined : c.anchor!.t !== undefined && Math.abs(c.anchor!.t - time) < 0.5);
  const here = items.filter((c) => numbers.has(c.id) && c.versionNumber === versionNumber && (c.anchor!.page ?? 1) === (page ?? 1) && near(c));
  const mine = s.fileId === fileId;
  // Aus der Liste angesteuert: Markierung in den Blick holen
  useEffect(() => {
    if (!mine || s.from !== 'list' || !s.active || !here.some((c) => c.id === s.active)) return;
    box.current?.querySelector(`[data-mark="${CSS.escape(s.active)}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [s.active, s.from]); // eslint-disable-line react-hooks/exhaustive-deps

  const at = (e: ReactPointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    return { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) };
  };
  const picking = mine && s.picking;
  const draftHere = mine && s.draft && s.draft.x !== undefined && (s.draft.page ?? 1) === (page ?? 1) ? (s.draft as Anchor) : null;
  const at0 = time !== undefined ? { t: Math.round(time * 10) / 10 } : {};
  const toAnchor = (a: { x: number; y: number }, b: { x: number; y: number }): Anchor => {
    const w = Math.abs(b.x - a.x);
    const h = Math.abs(b.y - a.y);
    // kleine Bewegung = Punkt (Tippen ohne Ziehen ist der Weg ohne Ziehen)
    if (w < 0.02 && h < 0.02) return { ...(page ? { page } : {}), ...at0, x: round(a.x), y: round(a.y) };
    return { ...(page ? { page } : {}), ...at0, x: round(Math.min(a.x, b.x)), y: round(Math.min(a.y, b.y)), w: round(w), h: round(h) };
  };
  return (
    <div
      ref={box}
      className={`absolute inset-0 ${picking ? 'cursor-crosshair touch-none' : 'pointer-events-none'}`}
      data-mark-layer={page ?? 1}
      onPointerDown={
        picking
          ? (e) => {
              e.preventDefault();
              (e.target as Element).setPointerCapture?.(e.pointerId);
              start.current = at(e);
              marks.set({ draft: toAnchor(start.current, start.current) });
            }
          : undefined
      }
      onPointerMove={picking ? (e) => start.current && marks.set({ draft: toAnchor(start.current, at(e)) }) : undefined}
      onPointerUp={
        picking
          ? (e) => {
              if (!start.current) return;
              marks.set({ draft: toAnchor(start.current, at(e)), picking: false });
              start.current = null;
            }
          : undefined
      }
    >
      {here.map((c) => (
        <Mark key={c.id} anchor={c.anchor as Anchor} n={numbers.get(c.id)!} id={c.id} label={`${t('marks.pin', { n: numbers.get(c.id)!, text: c.body.slice(0, 80) })}${c.task ? ` – ${t(c.task.done ? 'marks.taskDone' : 'marks.taskOpen', { title: c.task.title })}` : ''}`} active={mine && s.active === c.id} resolved={c.state === 'resolved'} task={c.task ? (c.task.done ? 'done' : 'open') : null} />
      ))}
      {draftHere && <Mark anchor={draftHere} n={0} id="draft" label={t('marks.draftLabel')} active resolved={false} />}
    </div>
  );
}

function Mark({ anchor: a, n, id, label, active, resolved, task = null }: { anchor: Anchor; n: number; id: string; label: string; active: boolean; resolved: boolean; task?: 'open' | 'done' | null }) {
  // ADR 0340: a spot with a task shows its state – open red, done green (a defect on a plan at a glance)
  const tone = id === 'draft' ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/10' : task === 'done' ? 'border-emerald-600 bg-emerald-500/10' : task === 'open' ? 'border-red-600 bg-red-500/10' : resolved ? 'border-zinc-400 bg-zinc-400/10' : 'border-amber-500 bg-amber-400/15';
  const dot = id === 'draft' ? 'bg-[var(--color-accent)]' : task === 'done' ? 'bg-emerald-600' : task === 'open' ? 'bg-red-600' : resolved ? 'bg-zinc-500' : 'bg-amber-500';
  const select = id === 'draft' ? undefined : () => marks.set({ active: id, from: 'pin' });
  return (
    <>
      {a.w !== undefined && a.h !== undefined && (
        <span aria-hidden className={`pointer-events-none absolute rounded border-2 ${tone} ${active ? 'ring-2 ring-[var(--color-accent)]' : ''}`} style={{ left: `${a.x * 100}%`, top: `${a.y * 100}%`, width: `${a.w * 100}%`, height: `${a.h * 100}%` }} />
      )}
      {/* 44-px-Tippziel, sichtbar ein kleiner Punkt mit Nummer – am Rahmen oben links */}
      <button
        type="button"
        data-mark={id}
        aria-label={label}
        aria-pressed={id === 'draft' ? undefined : active}
        tabIndex={id === 'draft' ? -1 : 0}
        onClick={select}
        className="pointer-events-auto absolute grid size-11 -translate-x-1/2 -translate-y-1/2 place-items-center"
        style={{ left: `${a.x * 100}%`, top: `${a.y * 100}%` }}
      >
        <span data-mark-task={task ?? undefined} className={`grid size-6 place-items-center rounded-full text-xs font-semibold text-white shadow ring-2 ring-white ${dot} ${active ? 'scale-125' : ''}`}>{task === 'done' ? '✓' : n || '+'}</span>
      </button>
    </>
  );
}
