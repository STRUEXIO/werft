import '../../i18n/deLazy.js';
import type { ReactNode } from 'react';
import { Activity, BellRing, BookOpen, CalendarClock, CalendarDays, ChartColumn, Clock3, ContactRound, FileText, Folder, Footprints, Gauge, Inbox, Link2, ListChecks, ListPlus, MessageCircleQuestion, Pin, Radar, ScrollText, Target, Timer, TrafficCone, Upload, Users, Vote, Wallet, CalendarRange } from 'lucide-react';
import { OVERVIEW_KIND_TOOL, type OverviewWidget, type ProjectDto, type ProjectMemberDto } from '@werft/contracts';
import { t, type MessageKey } from '../../i18n/index.js';
import { useRights } from '../../platform/rights.js';
import { ClockWidget, DropWidget, EventsWidget, TasksWidget, WidgetShell } from '../lobby/widgets/LobbyWidgets.js';
import { AskWidget, NewsWidget, QuickWidget, WaitingWidget } from '../lobby/widgets/LobbyWidgets2.js';
import { OverviewCtx, TOOL_WIDGETS } from './ProjectToolWidgets.js';

/**
 * ADR 0334: Projektübersicht als Widget-Raster – die bisherigen Bereiche (Projektstand, Kennzahlen, Signale …) und
 * Widgets aus der Lobby mit festem Projektbezug. Die Projektleitung ordnet für alle; jede Person sieht nur, was sie darf.
 */
export type OverviewBlocks = Partial<Record<OverviewWidget['kind'], ReactNode>>;
const SPAN = { third: 'md:col-span-2', half: 'md:col-span-3', full: 'md:col-span-6' } as const;
export const OW_ICON: Record<OverviewWidget['kind'], typeof ListChecks> = {
  steps: Footprints, pinned: Pin, status: TrafficCone, state: Gauge, signals: Radar, statistics: ChartColumn, journal: BookOpen, upcoming: CalendarClock, activity: Activity,
  tasks: ListChecks, events: CalendarDays, waiting: BellRing, news: Activity, quick: ListPlus, drop: Upload, ask: MessageCircleQuestion, clock: Clock3, text: ScrollText,
  file: FileText, files: Folder, links: Link2, team: Users, contacts: ContactRound, shifts: CalendarRange, intake: Inbox, budget: Wallet, goals: Target, polls: Vote, time: Timer,
};

export function overviewTitle(w: OverviewWidget): string {
  if (w.title?.trim()) return w.title.trim();
  if (w.kind === 'tasks') return t(`lw.tasks.title.${w.who}.${w.when}` as MessageKey);
  return t(`ow.kind.${w.kind}` as MessageKey);
}

/** Die bisherigen Bereiche tragen eigene Überschriften und Flächen – im Widget übernimmt das der Rahmen */
const BLOCK_INNER = '[&_.work-surface]:border-0 [&_.work-surface]:bg-transparent [&_.work-surface]:p-0 [&_.work-surface]:shadow-none [&_section>h2:first-child]:sr-only [&_[data-overview-journal]]:rounded-none [&_[data-overview-journal]]:border-0 [&_[data-overview-journal]]:bg-transparent [&_[data-block-title]]:sr-only [&_[data-block-head]]:border-0 [&_[data-block-head]]:p-0 [&_[data-block-head]]:justify-end [&_[data-block-body]]:px-0 [&_[data-block-body]]:pb-0 [&_[data-block-body]]:pt-2';

export function OverviewWidgets({ project, widgets, blocks, ai, status, members = [], meId = '' }: { project: ProjectDto; widgets: OverviewWidget[]; blocks: OverviewBlocks; ai: boolean; status?: (w: OverviewWidget, title: string) => ReactNode; members?: ProjectMemberDto[]; meId?: string }) {
  const rights = useRights();
  const wid = project.workspaceId;
  const pid = project.id;
  const content = (w: OverviewWidget): ReactNode => {
    switch (w.kind) {
      case 'tasks':
        return <TasksWidget workspaceId={wid} w={{ who: w.who, when: w.when, limit: w.limit, projectId: pid }} />;
      case 'events':
        return <EventsWidget workspaceId={wid} projectId={pid} w={{ days: w.days, month: w.month, width: w.width }} />;
      case 'waiting':
        return <WaitingWidget workspaceId={wid} projectId={pid} />;
      case 'news':
        return <NewsWidget workspaceId={wid} projectId={pid} w={{ days: w.days }} ai={ai} />;
      case 'quick':
        return rights.edit ? <QuickWidget workspaceId={wid} w={{ projectId: pid }} locked /> : null;
      case 'drop':
        return rights.edit && project.tools.includes('files') ? <DropWidget workspaceId={wid} projectId={pid} /> : null;
      case 'ask':
        return rights.guest ? null : <AskWidget workspaceId={wid} projectId={pid} />;
      case 'clock':
        return <ClockWidget w={{ zone2: w.zone2 ?? null }} />;
      case 'text':
        return (
          <div className="space-y-2 text-sm leading-relaxed" data-ow-text="">
            {w.text.split(/\n{2,}/).map((para, i) => (
              <p key={i} className="whitespace-pre-line break-words">{para}</p>
            ))}
          </div>
        );
      default:
        return blocks[w.kind] ?? null;
    }
  };
  return (
    <OverviewCtx.Provider value={{ members, meId }}>
    <div className="grid grid-cols-1 gap-4 md:grid-cols-6" data-overview-widgets="">
      {widgets.map((w) => {
        // ADR 0335: Widgets aus den Werkzeugen – ohne Werkzeug nichts; ohne Zugriff rendert das Widget nichts (leer = ausgeblendet)
        if (w.kind in TOOL_WIDGETS) {
          const tool = OVERVIEW_KIND_TOOL[w.kind as keyof typeof OVERVIEW_KIND_TOOL];
          if (tool && !project.tools.includes(tool)) return null;
          const C = TOOL_WIDGETS[w.kind as keyof typeof TOOL_WIDGETS] as (p: { project: ProjectDto; w: OverviewWidget; title: string; icon: typeof ListChecks }) => ReactNode;
          return (
            <div key={w.id} className={`min-w-0 empty:hidden ${SPAN[w.width]} [&>section]:h-full`} data-overview-widget={w.kind}>
              <C project={project} w={w} title={overviewTitle(w)} icon={OW_ICON[w.kind]} />
            </div>
          );
        }
        // Projektstand: eigenes Widget mit Rahmen und Leuchten in der Statusfarbe
        if (w.kind === 'status' && status)
          return (
            <div key={w.id} className={`min-w-0 ${SPAN[w.width]} [&>section]:h-full`} data-overview-widget={w.kind}>
              {status(w, overviewTitle(w))}
            </div>
          );
        const c = content(w);
        if (c === null || c === undefined || c === false) return null;
        const block = !!blocks[w.kind] || w.kind in blocks;
        return (
          <div key={w.id} className={`min-w-0 ${SPAN[w.width]} [&>section]:h-full`} data-overview-widget={w.kind}>
            <WidgetShell widget={{ ...w, width: 'full' }} title={overviewTitle(w)} icon={OW_ICON[w.kind]}>
              {block ? <div className={BLOCK_INNER}>{c}</div> : c}
            </WidgetShell>
          </div>
        );
      })}
    </div>
    </OverviewCtx.Provider>
  );
}
