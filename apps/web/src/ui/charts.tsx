import { useEffect, useId, useState, type ReactNode } from 'react';
import { locale } from '../i18n/index.js';

/*
 * ADR 0245: small, dependency-free chart pieces (ring, meter, segments, burn-up, number).
 * Pure SVG/CSS so the start bundle stays small (a3 budget). Motion only on first appearance and only when the
 * person allows it (system setting and personal “reduced” both switch it off – see index.css `.chart-*`).
 * Every chart is decorative or carries `role="img"` + `aria-label`; the numbers are always also visible as text.
 */

export { ACCENT_FROM, ACCENT_SOFT, ACCENT_TO, DANGER, motionOk, Num, Ring, Sparkline } from './chartBase.js';
import { ACCENT_FROM, ACCENT_TO, DANGER, motionOk } from './chartBase.js';

export interface MeterPart {
  key: string;
  value: number;
  color: string;
  label: string;
}

/** One horizontal bar made of parts (stacked). `max` defaults to the sum; parts beyond max are clipped. */
export function Meter({ parts, max, label, height = 'h-2.5', className, onPart }: { parts: MeterPart[]; max?: number; label?: string; height?: string; className?: string; onPart?: (key: string) => void }) {
  const sum = parts.reduce((n, p) => n + Math.max(0, p.value), 0);
  const top = Math.max(1, max ?? sum);
  let used = 0;
  return (
    <span className={`flex w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800 ${height} ${className ?? ''}`} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} data-meter="">
      <span className="chart-grow flex h-full w-full">
        {parts.map((p) => {
          const w = Math.max(0, Math.min(p.value, top - used));
          used += w;
          if (w <= 0) return null;
          const style = { width: `${(w / top) * 100}%`, background: p.color };
          return onPart ? (
            <button key={p.key} type="button" tabIndex={-1} aria-hidden title={p.label} onClick={() => onPart(p.key)} className="h-full border-r-2 border-white last:border-r-0 hover:opacity-80 dark:border-zinc-900" style={style} data-meter-part={p.key} />
          ) : (
            <span key={p.key} title={p.label} className="h-full border-r-2 border-white last:border-r-0 dark:border-zinc-900" style={style} data-meter-part={p.key} />
          );
        })}
      </span>
    </span>
  );
}

/** Gradient fill bar (single value). */
export function Bar({ value, max, over = false, className, height = 'h-2' }: { value: number; max: number; over?: boolean; className?: string; height?: string }) {
  const share = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  return (
    <span className={`block w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800 ${height} ${className ?? ''}`} aria-hidden>
      <span className="chart-grow block h-full rounded-full" style={{ width: `${share * 100}%`, background: over ? `linear-gradient(90deg, ${DANGER}, #f87171)` : `linear-gradient(90deg, ${ACCENT_FROM}, ${ACCENT_TO})` }} />
    </span>
  );
}

/** Segment strip: `done` of `total`, drawn with at most `slots` segments. */
export function Segments({ done, total, slots = 20, className }: { done: number; total: number; slots?: number; className?: string }) {
  const n = Math.max(1, Math.min(slots, total || 1));
  const filled = total > 0 ? Math.round((done / total) * n) : 0;
  return (
    <span className={`flex w-full gap-1 ${className ?? ''}`} aria-hidden data-segments={filled}>
      {Array.from({ length: n }, (_, i) => (
        <span key={i} className={`h-4 min-w-0 flex-1 rounded-sm ${i < filled ? 'chart-seg' : 'bg-zinc-200 dark:bg-zinc-800'}`} style={i < filled ? { animationDelay: `${i * 18}ms`, background: ACCENT_TO } : undefined} />
      ))}
    </span>
  );
}

export interface BurnPoint {
  day: string;
  scope: number;
  done: number;
}

/**
 * Burn-up: total scope (line) and done (filled area) over time. The gap between both is the open work.
 * Width follows the container (viewBox + non-scaling strokes).
 */
export function BurnUp({ points, label, height = 140 }: { points: BurnPoint[]; label: string; height?: number }) {
  const id = useId().replace(/:/g, '');
  if (points.length < 2) return null;
  const W = 300, H = height, pad = 4;
  const top = Math.max(1, ...points.map((p) => Math.max(p.scope, p.done)));
  const x = (i: number) => (i / (points.length - 1)) * W;
  const y = (v: number) => H - pad - (v / top) * (H - pad * 2);
  const line = (k: 'scope' | 'done') => points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`).join(' ');
  const area = `${line('done')} L${W},${H} L0,${H} Z`;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block w-full" style={{ height }} role="img" aria-label={label} data-burnup="">
      <defs>
        <linearGradient id={`ba${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" style={{ stopColor: ACCENT_TO, stopOpacity: 0.55 }} />
          <stop offset="100%" style={{ stopColor: ACCENT_TO, stopOpacity: 0.05 }} />
        </linearGradient>
      </defs>
      {[0.25, 0.5, 0.75].map((f) => (
        <line key={f} x1="0" x2={W} y1={H * f} y2={H * f} className="stroke-zinc-200 dark:stroke-zinc-800" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      ))}
      <path d={area} fill={`url(#ba${id})`} className="chart-fade" />
            {/* no dash-draw here: with non-scaling strokes the dash length is measured on screen and cuts the line */}
      <path d={line('scope')} fill="none" className="chart-fade stroke-zinc-400 dark:stroke-zinc-500" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      <path d={line('done')} fill="none" style={{ stroke: ACCENT_FROM }} className="chart-fade" strokeWidth="2.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

/** Burn-up series from the daily trend: cumulative created/completed, anchored at today's totals. */
export function burnUpFrom(trend: { day: string; created: number; completed: number }[], total: number, done: number): BurnPoint[] {
  const created = trend.reduce((n, x) => n + x.created, 0);
  const completed = trend.reduce((n, x) => n + x.completed, 0);
  let scope = Math.max(0, total - created), d = Math.max(0, done - completed);
  return trend.map((x) => {
    scope += x.created;
    d += x.completed;
    return { day: x.day, scope, done: Math.min(d, scope) };
  });
}


export interface Column {
  key: string;
  label: string;
  /** stacked from the bottom */
  parts: { value: number; color: string }[];
  title: string;
  muted?: boolean;
}

/** Small column chart (e.g. Mon–Sun). `max` defaults to the highest stack. */
export function Columns({ columns, height = 56, max, label, className }: { columns: Column[]; height?: number; max?: number; label: string; className?: string }) {
  const top = Math.max(1, max ?? Math.max(...columns.map((c) => c.parts.reduce((n, p) => n + p.value, 0))));
  return (
    <div className={`flex items-end gap-1 ${className ?? ''}`} role="img" aria-label={label} data-columns="">
      {columns.map((c) => (
        <div key={c.key} className="flex min-w-0 flex-1 flex-col items-center gap-1" title={c.title}>
          <div className="flex w-full flex-col-reverse overflow-hidden rounded-md bg-zinc-100 dark:bg-zinc-800" style={{ height }}>
            {c.parts.map((p, i) =>
              p.value > 0 ? <span key={i} className="chart-rise block w-full" style={{ height: `${(p.value / top) * 100}%`, background: p.color }} /> : null,
            )}
          </div>
          <span className={`text-[10px] leading-none ${c.muted ? 'text-zinc-400' : 'text-zinc-500'}`}>{c.label}</span>
        </div>
      ))}
    </div>
  );
}

/** Activity grid (weeks × 7 days), GitHub style. `cells` oldest first, length = weeks × 7, Monday first. */
export function HeatGrid({ cells, label, size = 11 }: { cells: { day: string; n: number; title: string; future?: boolean }[]; label: string; size?: number }) {
  const top = Math.max(1, ...cells.map((c) => c.n));
  const weeks = Math.ceil(cells.length / 7);
  const shade = (n: number) => (n <= 0 ? undefined : `color-mix(in srgb, var(--color-accent) ${Math.round(25 + (n / top) * 75)}%, #ffffff)`);
  return (
    <div className="grid w-max" style={{ gap: 3, gridTemplateColumns: `repeat(${weeks}, ${size}px)`, gridTemplateRows: `repeat(7, ${size}px)`, gridAutoFlow: 'column' }} role="img" aria-label={label} data-heatgrid="">
      {cells.map((c) => (
        <span key={c.day} title={c.title} className={`chart-seg rounded-[3px] ${c.future ? 'bg-transparent' : c.n ? '' : 'bg-zinc-100 dark:bg-zinc-800'}`} style={c.n && !c.future ? { background: shade(c.n) } : undefined} />
      ))}
    </div>
  );
}

/**
 * ADR 0248: time against progress – a bar for the share of the period that has passed, with a marker for the share of
 * work done. Work behind time (more than 10 points) turns the marker amber. Labels are the caller's.
 */
export function TimeProgress({ start, end, today, pct, label, light = false }: { start: string; end: string; today: string; pct: number; label: string; light?: boolean }) {
  const span = Math.max(1, Date.parse(end) - Date.parse(start));
  const passed = Math.max(0, Math.min(1, (Date.parse(today) - Date.parse(start)) / span));
  const behind = passed * 100 - pct > 10;
  return (
    <span className={`relative block h-2 w-full rounded-full ${light ? 'bg-white/25' : 'bg-zinc-200 dark:bg-zinc-800'}`} role="img" aria-label={label} data-time-progress={Math.round(passed * 100)}>
      <span className={`chart-grow absolute inset-y-0 left-0 rounded-full ${light ? 'bg-white/55' : 'bg-zinc-400 dark:bg-zinc-500'}`} style={{ width: `${passed * 100}%` }} />
      <span className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow" style={{ left: `${Math.max(0, Math.min(100, pct))}%`, background: behind ? '#f59e0b' : light ? '#ffffff' : ACCENT_FROM }} data-behind={behind || undefined} />
    </span>
  );
}
