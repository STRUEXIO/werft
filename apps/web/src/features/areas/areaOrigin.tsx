import { createContext, Fragment, useContext } from 'react';
import type { AreaDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { setAreaFilter } from './areaActions.js';
import { areaChain, pathText, relativeChain, shortPath } from './areaPath.js';


/**
 * 0.199.0: Origin from sub-areas. If a range is selected and sub-areas are included, content from a sub-area
 * gets a chip. Over context instead of props – lists/rows remain stable (P5). * 0.226.0ADR 0232, "Away Home":
 * The chip shows the path relative to the selected area ("sessions › 2026"), shortened long paths in the
 * middle, the full path in the tooltip `chooseArea`Detailed views are shown with `AreaPath` Always the full
 * path – even without a chosen area.
 */
export const AreaOriginContext = createContext<{ areas: AreaDto[]; selected: string; projectId?: string } | null>(null);

/** Origin of a content relative to the choice in the bar – or zero (same level, whole project, “general”, only this level) */
export function useAreaOriginPath(areaId: string | null): { area: AreaDto; rel: AreaDto[]; full: AreaDto[]; projectId?: string } | null {
  const ctx = useContext(AreaOriginContext);
  if (!ctx || !areaId || ctx.selected === 'alle' || ctx.selected === 'allgemein' || ctx.selected.endsWith('!') || areaId === ctx.selected) return null;
  const full = areaChain(ctx.areas, areaId);
  const area = full[full.length - 1];
  if (!area) return null;
  const rel = relativeChain(ctx.areas, areaId, ctx.selected);
  return rel.length ? { area, rel, full, projectId: ctx.projectId } : null;
}

/** Sub-area from which a content comes – or zero */
export function useAreaOrigin(areaId: string | null): AreaDto | null {
  return useAreaOriginPath(areaId)?.area ?? null;
}

const chipClass = 'inline-flex min-w-0 max-w-full shrink items-center gap-1 rounded-full bg-zinc-100 px-2 py-0.5 text-xs font-normal text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300';

/**
 * `dot`: only the color point (narrow trees), path as accessible name. `static`: no button – for lines that are
 * themselves a button (no nested control, WCAG 4.1.2).
 */
export function AreaOriginChip({ areaId, dot, static: still, className }: { areaId: string | null; dot?: boolean; static?: boolean; className?: string }) {
  const o = useAreaOriginPath(areaId);
  if (!o) return null;
  const { area: a, rel, full, projectId } = o;
  const title = pathText(full);
  const color = a.color ?? '#a1a1aa';
  if (dot) return <span data-area-origin={a.id} role="img" aria-label={title} title={title} className="size-2 shrink-0 rounded-full" style={{ background: color }} />;
  const inner = (
    <>
      <span className="size-2 shrink-0 rounded-full" style={{ background: color }} aria-hidden />
      <span className="truncate" data-area-origin-path="">{shortPath(rel.map((x) => x.name)).join(' › ')}</span>
    </>
  );
  if (still || !projectId) {
    return (
      <span data-area-origin={a.id} title={title} className={`${chipClass} ${className ?? ''}`}>
        <span className="sr-only">{t('areas.originIn')} </span>
        {inner}
      </span>
    );
  }
  return (
    <button
      type="button"
      data-area-origin={a.id}
      title={t('areas.originGo', { path: title })}
      aria-label={t('areas.originGo', { path: title })}
      onClick={(e) => {
        e.stopPropagation();
        e.preventDefault();
        setAreaFilter(projectId, a.id);
      }}
      className={`${chipClass} hover:bg-zinc-200 focus-visible:outline-2 focus-visible:outline-offset-1 dark:hover:bg-zinc-700 ${className ?? ''}`}
    >
      {inner}
    </button>
  );
}

/**
 * Full path of a content for detail views ("Board › Sessions › 2026"). Each level chooses its area in the bar
 * (if a project is behind it).
 */
export function AreaPath({ areaId, className }: { areaId: string | null; className?: string }) {
  const ctx = useContext(AreaOriginContext);
  if (!ctx || !areaId) return null;
  const chain = areaChain(ctx.areas, areaId);
  const last = chain[chain.length - 1];
  if (!last) return null;
  const pid = ctx.projectId;
  return (
    <nav aria-label={t('areas.originPath')} data-area-path={last.id} title={pathText(chain)} className={`flex min-w-0 flex-wrap items-center gap-x-1 text-xs text-zinc-600 dark:text-zinc-300 ${className ?? ''}`}>
      <span className="size-2 shrink-0 rounded-full" style={{ background: last.color ?? '#a1a1aa' }} aria-hidden />
      {chain.map((a, i) => (
        <Fragment key={a.id}>
          {i > 0 && <span aria-hidden className="text-zinc-400">›</span>}
          {pid ? (
            <button
              type="button"
              data-area-path-step={a.id}
              aria-current={i === chain.length - 1 ? 'location' : undefined}
              onClick={() => setAreaFilter(pid, a.id)}
              className="max-w-40 truncate rounded px-0.5 hover:underline focus-visible:outline-2"
            >
              {a.name}
            </button>
          ) : (
            <span data-area-path-step={a.id} className="max-w-40 truncate">{a.name}</span>
          )}
        </Fragment>
      ))}
    </nav>
  );
}
