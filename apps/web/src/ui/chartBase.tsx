import { useEffect, useId, useState, type ReactNode } from 'react';
import { locale } from '../i18n/index.js';

/*
 * ADR 0245: accent colours and ring, number and sparkline – the only chart pieces the start package needs (task list and its insight strip). Kept
 * apart from ui/charts.tsx so the entry chunk does not carry every chart the lazily loaded views use (F13 budget).
 */

/** Accent ramp for fills: full accent → light tint. Follows the project's own accent (branding), Mennige by default. */
export const ACCENT_FROM = 'var(--color-accent)';
export const ACCENT_TO = 'color-mix(in srgb, var(--color-accent) 45%, #ffffff)';
export const ACCENT_SOFT = 'color-mix(in srgb, var(--color-accent) 22%, #ffffff)';
export const DANGER = '#dc2626';

/** Progress ring with optional centre content. `value`/`max` – values above max are capped (and coloured as danger if `over`). */
export function Ring({ value, max, size = 96, stroke = 10, label, children, over = false, className }: { value: number; max: number; size?: number; stroke?: number; label?: string; children?: ReactNode; over?: boolean; className?: string }) {
  const id = useId().replace(/:/g, '');
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const share = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  return (
    <span className={`relative inline-grid shrink-0 place-items-center ${className ?? ''}`} style={{ width: size, height: size }} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} data-ring={Math.round(share * 100)}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90" aria-hidden>
        <defs>
          <linearGradient id={`rg${id}`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" style={{ stopColor: over ? DANGER : ACCENT_FROM }} />
            <stop offset="100%" style={{ stopColor: over ? '#f87171' : ACCENT_TO }} />
          </linearGradient>
        </defs>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} className="stroke-zinc-200 dark:stroke-zinc-800" />
        {share > 0 && (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            strokeWidth={stroke}
            strokeLinecap="round"
            stroke={`url(#rg${id})`}
            strokeDasharray={c}
            strokeDashoffset={c * (1 - share)}
            className="chart-ring"
            style={{ ['--ring-c' as string]: `${c}` }}
          />
        )}
      </svg>
      {children !== undefined && <span className="absolute inset-0 grid place-items-center text-center">{children}</span>}
    </span>
  );
}

export function motionOk(): boolean {
  if (typeof window === 'undefined') return false;
  if (document.documentElement.dataset.motion === 'reduced') return false;
  return !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Number that fades in; whole numbers ≥ 3 tick through their last three steps once on first show
 * (53 → 54 → 55). Later changes are shown at once – no counting on every live update.
 */
export function Num({ value, format, className }: { value: number; format?: (n: number) => string; className?: string }) {
  const [shown, setShown] = useState(() => (Number.isInteger(value) && value >= 3 && motionOk() ? value - 2 : value));
  const [first, setFirst] = useState(true);
  useEffect(() => {
    if (!first) {
      setShown(value);
      return;
    }
    if (shown === value) {
      setFirst(false);
      return;
    }
    const id = window.setTimeout(() => setShown((n) => Math.min(value, n + 1)), 110);
    return () => {
      window.clearTimeout(id);
    };
  }, [value, shown, first]);
  const text = format ? format(shown) : shown.toLocaleString(locale);
  return (
    <span className={`chart-fade tabular-nums ${className ?? ''}`} data-num={value}>
      {text}
    </span>
  );
}

/** Tiny line (trend) – decorative; pair it with a number. Last point marked. */
export function Sparkline({ values, width = 96, height = 28, className, zero = true }: { values: number[]; width?: number; height?: number; className?: string; zero?: boolean }) {
  if (values.length < 2) return null;
  const pad = 3, low = zero ? Math.min(0, ...values) : Math.min(...values), top = Math.max(low + 1, ...values);
  const x = (i: number) => (i / (values.length - 1)) * (width - pad * 2) + pad;
  const y = (v: number) => height - pad - ((v - low) / (top - low)) * (height - pad * 2);
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const last = values.length - 1;
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className={`shrink-0 overflow-visible ${className ?? ''}`} aria-hidden data-sparkline="">
      <path d={`${d} L${x(last)},${height} L${x(0)},${height} Z`} style={{ fill: ACCENT_SOFT, opacity: 0.6 }} className="chart-fade" />
      <path d={d} fill="none" style={{ stroke: ACCENT_FROM }} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" strokeDasharray="1" pathLength={1} className="chart-draw" />
      <circle cx={x(last)} cy={y(values[last]!)} r="2.5" style={{ fill: ACCENT_FROM }} />
    </svg>
  );
}
