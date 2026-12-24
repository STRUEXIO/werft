import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Plus } from 'lucide-react';
import { prepare } from '../../platform/prepare.js';
import { type ProjectTool } from '@werft/domain';
import type { ProjectSnapshotDto } from '@werft/contracts';
import { t, type MessageKey } from '../../i18n/index.js';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../platform/api.js';
import { useTalkState } from '../../platform/queries.js';
import { useDisplayPrefs } from '../../platform/display.js';
import { TOOL_ICONS } from './toolIcons.js';

/**
 * Projekt-Insel (Paket P9): Werkzeug-Leiste, Werkzeuge zuschalten und die Projektübersicht.
 *
 * Klein anfangen: Ein neues Projekt zeigt nur Aufgaben und die Ansichtsauswahl, keine zusätzlichen Reiter. Die Projektleitung schaltet die
 * Übersicht im Projektmenü („Werkzeuge …“) zu; erst dann erscheint die Leiste „Übersicht · Aufgaben · +“.
 * Ausblenden entfernt keine Daten (Angeheftetes bleibt angeheftet).
 */

export type Tool = 'tasks' | ProjectTool;
// 0.200.0: Sofort-Hinweis nur nachladen, wenn Reiter wirklich nur ein Symbol zeigen (Startpaket F13)
const TipFor = lazy(() => import('../../ui/TipFor.js'));

export const toolLabel = (x: Tool) => t(`tools.${x}` as MessageKey);

/**
 * Feste Projektwerkzeuge: Ansichtswechsel und Fachaktionen gehören in den Kopf des jeweiligen Inhalts.
 * Am Handy scrollt die Projektleiste in sich, nie die Seite.
 */
export function ToolNav({ snapshot, current, onManage }: { snapshot: ProjectSnapshotDto; current: Tool; onManage: () => void }) {
  const { project } = snapshot;
  const nav = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const strip = nav.current;
    if (!strip) return;
    const reveal = () => {
      const active = strip.querySelector<HTMLElement>('[aria-current="page"]');
      if (!active) return;
      if (active.offsetLeft < strip.scrollLeft) strip.scrollLeft = active.offsetLeft;
      else if (active.offsetLeft + active.offsetWidth > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = active.offsetLeft + active.offsetWidth - strip.clientWidth;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(strip);
    return () => observer.disconnect();
  }, [current, project.id, project.order.join(',')]);
  // Gespräche: Ungelesenes am Reiter (nur wenn zugeschaltet)
  const talk = useTalkState(project.id, project.tools.includes('talk'));
  const unread = (talk.data?.chatUnread ?? 0) + (talk.data?.topicsUnread ?? 0);
  // ADR 0250: Eingang und Freigaben zählen, was auf mich wartet
  const withWaiting = project.role !== 'guest' && (project.tools.includes('intake') || project.tools.includes('approvals'));
  const waiting = useQuery({ queryKey: ['p', project.id, 'waiting'], queryFn: () => api.get<{ intake: number; approvals: number }>(`/api/projects/${project.id}/waiting`), enabled: withWaiting, staleTime: 30_000 });
  const countOf = (x: Tool) => (x === 'talk' ? unread : x === 'intake' ? (waiting.data?.intake ?? 0) : x === 'approvals' ? (waiting.data?.approvals ?? 0) : 0);

  // W07: gemeinsame Reihenfolge der Projektleitung (Startseite wird nicht automatisch nach vorn gezogen)
  const order: Tool[] = project.order;
  const to = { journal: '/p/$projectId/journal', tasks: '/p/$projectId', overview: '/p/$projectId/uebersicht', files: '/p/$projectId/dateien', docs: '/p/$projectId/notizen', talk: '/p/$projectId/gespraeche', intake: '/p/$projectId/eingang', approvals: '/p/$projectId/freigaben', events: '/p/$projectId/termine', people: '/p/$projectId/personen', budget: '/p/$projectId/budget', resources: '/p/$projectId/einsaetze', goals: '/p/$projectId/ziele', time: '/p/$projectId/zeit', polls: '/p/$projectId/abstimmungen', plans: '/p/$projectId/plaene' } as const;

  // 0.200.0: Symbol + Text; „auto“ wird kompakt (nur Symbole, aktives Werkzeug mit Namen), sobald nicht alles in eine
  // Zeile passt. Gemessen an einer unsichtbaren Vollbreiten-Kopie – kein Hin- und Herspringen beim Umschalten.
  const pref = useDisplayPrefs().toolbar;
  const measure = useRef<HTMLDivElement>(null);
  const [tight, setTight] = useState(false);
  useLayoutEffect(() => {
    const strip = nav.current;
    const full = measure.current;
    if (pref !== 'auto' || !strip || !full) return setTight(false);
    const check = () => setTight(full.offsetWidth > strip.clientWidth + 1);
    check();
    const observer = new ResizeObserver(check);
    observer.observe(strip);
    return () => observer.disconnect();
  }, [pref, project.order.join(','), unread > 0, (waiting.data?.intake ?? 0) > 0, (waiting.data?.approvals ?? 0) > 0]);
  const shown = project.tools.length ? order : [];
  const labelOf = (x: Tool) => (pref === 'text' ? 'text' : pref === 'icons' ? 'icon' : tight && current !== x ? 'icon' : 'both');

  return (
    <div className="project-tools relative mb-6 flex min-h-14 flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-zinc-200 bg-zinc-100/80 p-1 dark:border-zinc-700 dark:bg-zinc-900">
      {pref === 'auto' && shown.length > 0 && (
        // Messkopie: alle Werkzeuge mit Symbol + Text in einer Zeile (unsichtbar, nicht bedienbar)
        // Rahmen beschneidet: die breite Kopie darf die Seite am Handy nie verbreitern (Audit 27.10.2026)
        <div aria-hidden className="pointer-events-none invisible absolute inset-0 overflow-hidden">
          <div ref={measure} className="flex w-max gap-x-1 whitespace-nowrap">
            {shown.map((x) => <ToolLabel key={x} x={x} mode="both" unread={countOf(x)} className={tabClass} />)}
          </div>
        </div>
      )}
      <nav aria-label={t('tools.nav')} className="flex min-w-0 basis-full items-start gap-1 lg:basis-auto lg:flex-1">
        <div ref={nav} data-tools-scroll="" data-tools-mode={pref === 'auto' ? (tight ? 'compact' : 'full') : pref} className="relative flex min-w-0 flex-1 items-center gap-x-1 overflow-x-auto overscroll-x-contain [scrollbar-width:thin] lg:flex-wrap lg:overflow-visible">
          {shown.length ? (
            shown.map((x) => (
              <ToolLink key={x} x={x} projectId={project.id} to={to[x]} current={current} mode={labelOf(x)} unread={countOf(x)} />
            ))
          ) : (
            <span className="flex min-h-11 items-center px-3 text-sm font-semibold">{toolLabel('tasks')}</span>
          )}
        </div>
        {project.role === 'lead' && project.tools.length > 0 && (
          <div className="shrink-0 border-l border-zinc-200 pl-1 dark:border-zinc-700" data-tools-end="">
            <button type="button" onClick={onManage} aria-label={t('tools.manage')} title={t('tools.manage')} className="grid size-11 shrink-0 place-items-center rounded-lg text-zinc-500 hover:bg-white dark:hover:bg-zinc-800">
              <Plus className="size-4" aria-hidden />
            </button>
          </div>
        )}
      </nav>
    </div>
  );
}

type LabelMode = 'both' | 'icon' | 'text';

/** Inhalt eines Reiters: Symbol und/oder Name, Ungelesen-Zähler (bei nur Symbol als Punkt) */
function ToolLabel({ x, mode, unread, className }: { x: Tool; mode: LabelMode; unread: number; className?: string }) {
  const Icon = TOOL_ICONS[x];
  const label = x === 'talk' ? t('talk.unread', { n: unread }) : t('tools.waiting', { n: unread });
  const inner = (
    <>
      {mode !== 'text' && <Icon className="size-4 shrink-0" aria-hidden />}
      {/* nur Symbol: Name bleibt als unsichtbarer Text (Screenreader, Suche, Tests) */}
      {mode === 'icon' ? <span className="sr-only">{toolLabel(x)}</span> : toolLabel(x)}
      {unread > 0 &&
        (mode === 'icon' ? (
          <span className="absolute top-2 right-1.5 size-2 rounded-full bg-[var(--color-accent)]" role="img" aria-label={label} data-tool-count={x} />
        ) : (
          <span className="rounded-full bg-[var(--color-accent)] px-2 text-xs font-medium text-on-accent" aria-label={label} data-tool-count={x}>
            {unread > 99 ? '99+' : unread}
          </span>
        ))}
    </>
  );
  return className ? <span className={className}>{inner}</span> : inner;
}

function ToolLink({ x, projectId, to, current, mode, unread }: { x: Tool; projectId: string; to: string; current: Tool; mode: LabelMode; unread: number }) {
  const ref = useRef<HTMLAnchorElement>(null);
  return (
    <Link
      ref={ref}
      to={to}
      params={{ projectId }}
      activeOptions={{ exact: true, includeSearch: false }}
      aria-current={current === x ? 'page' : undefined}
      data-tool-tab={x}
      className={`${tabClass} relative ${mode === 'icon' ? 'px-4' : ''}`}
      // 0.158 (ADR 0164): Absicht → Zielmodul und Erstabfrage vorbereiten (Zeigen, Tastatur, Touch; Hover ist keine Voraussetzung)
      onPointerEnter={() => current !== x && prepare(x, projectId)}
      onFocus={() => current !== x && prepare(x, projectId)}
      onTouchStart={() => current !== x && prepare(x, projectId)}
    >
      <ToolLabel x={x} mode={mode} unread={unread} />
      {/* nur Symbol: Name als Sofort-Hinweis (Maus/Tastatur) */}
      {mode === 'icon' && (
        <Suspense fallback={null}>
          <TipFor text={toolLabel(x)} anchor={ref} />
        </Suspense>
      )}
    </Link>
  );
}

const tabClass =
  'inline-flex min-h-11 shrink-0 items-center gap-2 whitespace-nowrap border-b-2 border-transparent px-3 py-2 text-sm text-zinc-600 hover:bg-zinc-200/60 hover:text-zinc-900 aria-[current=page]:border-[var(--color-accent)] aria-[current=page]:font-semibold aria-[current=page]:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100 dark:aria-[current=page]:text-zinc-100';
