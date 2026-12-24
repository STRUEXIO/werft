import { useState, type ReactNode } from 'react';
import { ChevronDown, EyeOff } from 'lucide-react';
import { storage } from '../platform/storage.js';
import type { InsightTool } from '@werft/contracts';
import { t } from '../i18n/index.js';
import { setInsightHidden, useInsights } from '../platform/display.js';
import { useInsightStyle, useProjectCover } from '../platform/insightStyle.js';
import { useLively } from '../platform/display.js';
import type { InsightStyle } from '@werft/contracts';
import { toast } from '../platform/toast.js';

/**
 * ADR 0246: insight strip above a tool – small charts that can be hidden per tool (“Hide” on the strip) or for all tools
 * (Profile › Display › Insights). Hidden = not rendered at all; the tool itself stays unchanged.
 */
export function InsightStrip({ tool, children, className }: { tool: InsightTool; children: ReactNode; className?: string }) {
  const on = useInsights(tool);
  const look = useInsightStyle();
  const cover = useProjectCover();
  // 0.338.0: on the mobile phone (under sm) first only the first line – foldable, noticed per tool; unchanged from sm
  const key = `werft.insights.open.${tool}`;
  const [open, setOpen] = useState(() => storage.get<boolean>(key) ?? false);
  if (!on) return null;
  const hide = () => {
    setInsightHidden(tool, true).catch(() => toast(t('look.savedLocal'), { kind: 'error' }));
    toast(t('insights.hidden'), { action: { label: t('common.undo'), run: () => void setInsightHidden(tool, false).catch(() => {}) } });
  };
  return (
    <InsightFrame look={look} cover={cover} aria-label={t('insights.label')} data-insights={tool} className={className}>
      <div className={`flex flex-wrap items-stretch gap-x-6 gap-y-4 pr-8 ${open ? 'max-sm:pb-8' : 'max-sm:max-h-12 max-sm:overflow-hidden'}`} data-insights-body={open ? 'open' : 'closed'}>{children}</div>
      <button
        type="button"
        onClick={() => { storage.set(key, !open); setOpen(!open); }}
        aria-expanded={open}
        title={t(open ? 'insights.less' : 'insights.more')}
        aria-label={t(open ? 'insights.less' : 'insights.more')}
        className={`absolute right-1 grid size-11 place-items-center rounded-lg text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 sm:hidden dark:hover:bg-zinc-800 dark:hover:text-zinc-200 ${open ? 'bottom-1' : 'top-1'}`}
        data-insights-toggle={tool}
      >
        <ChevronDown className={`size-4 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
      </button>
      <button
        type="button"
        onClick={hide}
        title={t('insights.hide')}
        aria-label={t('insights.hide')}
        className={`absolute top-1 right-1 grid size-11 place-items-center rounded-lg text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200 ${open ? '' : 'max-sm:hidden'}`}
        data-insights-hide={tool}
      >
        <EyeOff className="size-4" aria-hidden />
      </button>
    </InsightFrame>
  );
}

/**
 * ADR 0247: the strip's frame in one of three looks – „dark“ (own dark surface with a faint grid, stands out in light and
 * dark mode; the content switches to its dark variants via `data-theme`), „plain“ (white card like the page) and
 * „accent“ (tinted with the project colour). Also used for the preview in the appearance settings.
 */
export function InsightFrame({ look, cover, children, className, ...rest }: { look: InsightStyle; cover?: { url: string | null; focus: number }; children: ReactNode; className?: string; 'aria-label'?: string } & { [k: `data-${string}`]: string | undefined }) {
  const lively = useLively();
  const photo = lively && look === 'dark' && cover?.url;
  return (
    <section {...rest} data-insight-look={look} data-insight-photo={photo ? '' : undefined} data-theme={look === 'dark' ? 'dark' : undefined} className={`insight-frame group relative isolate overflow-hidden rounded-2xl border p-3 sm:p-4 ${className ?? ''}`}>
      {photo && <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 bg-zinc-950"><img src={photo} alt="" loading="lazy" className="size-full object-cover opacity-45" style={{ objectPosition: `50% ${cover.focus}%` }} /><div className="absolute inset-0 bg-gradient-to-r from-zinc-950/70 to-zinc-950/20" /></div>}
      {children}
    </section>
  );
}

/** One figure in a strip: label above, value (and optional chart) below. A button when it leads somewhere. */
export function Insight({ label, children, onClick, className, data }: { label: string; children: ReactNode; onClick?: () => void; className?: string; data?: string }) {
  const body = (
    <>
      <span className="mb-1 block text-xs text-zinc-500">{label}</span>
      {children}
    </>
  );
  const cls = `min-w-0 rounded-lg text-left ${className ?? ''}`;
  return onClick ? (
    <button type="button" onClick={onClick} className={`${cls} -m-1 p-1 hover:bg-zinc-50 dark:hover:bg-zinc-800`} data-insight={data}>
      {body}
    </button>
  ) : (
    <div className={cls} data-insight={data}>
      {body}
    </div>
  );
}
