import { createContext, Fragment, useContext } from 'react';
import type { AreaDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { setAreaFilter } from './areaActions.js';
import { areaChain, pathText, relativeChain, shortPath } from './areaPath.js';


/**
 * 0.199.0: Herkunft aus Unterbereichen. Ist ein Bereich gewählt und werden Unterbereiche einbezogen, bekommen Inhalte
 * aus einem Unterbereich einen Chip. Über Kontext statt Props – Listen/Zeilen bleiben stabil (P5).
 *
 * 0.226.0 (ADR 0232, „Weg nach Hause“): Der Chip zeigt den Pfad relativ zum gewählten Bereich („Sitzungen › 2026“),
 * lange Pfade in der Mitte gekürzt, der volle Pfad im Tooltip. Ein Klick wählt den Unterbereich in der Leiste (ohne die Ansicht zu verlassen: kein `chooseArea`).
 * Detailansichten zeigen mit `AreaPath` immer den vollen Pfad – auch ohne gewählten Bereich.
 */
export const AreaOriginContext = createContext<{ areas: AreaDto[]; selected: string; projectId?: string } | null>(null);

/** Herkunft eines Inhalts relativ zur Wahl in der Leiste – oder null (gleiche Ebene, ganzes Projekt, „Allgemein“, nur diese Ebene) */
export function useAreaOriginPath(areaId: string | null): { area: AreaDto; rel: AreaDto[]; full: AreaDto[]; projectId?: string } | null {
  const ctx = useContext(AreaOriginContext);
  if (!ctx || !areaId || ctx.selected === 'alle' || ctx.selected === 'allgemein' || ctx.selected.endsWith('!') || areaId === ctx.selected) return null;
  const full = areaChain(ctx.areas, areaId);
  const area = full[full.length - 1];
  if (!area) return null;
  const rel = relativeChain(ctx.areas, areaId, ctx.selected);
  return rel.length ? { area, rel, full, projectId: ctx.projectId } : null;
}

/** Unterbereich, aus dem ein Inhalt stammt – oder null */
export function useAreaOrigin(areaId: string | null): AreaDto | null {
  return useAreaOriginPath(areaId)?.area ?? null;
}

const chipClass = 'inline-flex min-w-0 max-w-full shrink items-center gap-1 rounded-full bg-zinc-100 px-2 py-0.5 text-xs font-normal text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300';

/**
 * `dot`: nur der Farbpunkt (enge Bäume), Pfad als zugänglicher Name.
 * `static`: kein Knopf – für Zeilen, die selbst ein Knopf sind (kein verschachteltes Bedienelement, WCAG 4.1.2).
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
 * Voller Pfad eines Inhalts für Detailansichten („Vorstand › Sitzungen › 2026“). Jede Stufe wählt ihren Bereich in
 * der Leiste (wenn ein Projekt dahintersteht). Ohne Bereich: nichts.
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
