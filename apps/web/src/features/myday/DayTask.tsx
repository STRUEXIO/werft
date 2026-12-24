import { TaskAreaMoveHost } from '../project/taskAreaMove.js';
import { PrivateCrossingHost } from '../areas/privateCrossing.js';
import { lazy, Suspense, useMemo } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { ArrowUpRight, ChevronDown, ChevronUp } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { applyAreaOverlays, applyListOverlays, applyStatusOverlays, useOutboxEntries } from '../../platform/outbox.js';
import { useFile, useProjectSnapshot } from '../../platform/queries.js';
import { RightsProvider } from '../../platform/rights.js';
import { outbox } from '../../platform/sync.js';
import { AreaOriginContext } from '../areas/areaOrigin.js';
import type { TaskDetailTab } from '../project/detailTabs.js';
import { StatusContext } from '../project/StatusBadge.js';
import { dayTaskSearch, type DayOpen } from './dayTaskLink.js';

const TaskDetail = lazy(() => import('../project/TaskDetail.js').then((m) => ({ default: m.TaskDetail })));
const DecisionSheet = lazy(() => import('../decisions/DecisionSheet.js').then((m) => ({ default: m.DecisionSheet })));
const FilePreview = lazy(() => import('../files/FilePreview.js').then((m) => ({ default: m.FilePreview })));

const headBtn =
  'inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-sm text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] focus-visible:outline-none disabled:opacity-40 disabled:hover:bg-transparent dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100';

/**
 * 0.204.0 (ADR 0211) / 0.205.0 (ADR 0212): Inhalte direkt in Mein Tag bearbeiten – dieselben Seitenleisten wie im
 * Projekt (Aufgabe, Entscheidung, Datei), mit dem Projekt-Snapshot als Kontext (Rechte, Status, Listen, Bereiche).
 * „Im Projekt öffnen“ wechselt ausdrücklich ins Projekt. Gezeigt wird nur dieser eine Inhalt (Insel-Prinzip bleibt).
 */
export function DayDetail({
  projectId,
  open,
  step,
}: {
  projectId: string;
  /** null = geschlossen (die Seitenleiste bleibt eingebunden, damit das Schließen animiert) */
  open: DayOpen | null;
  /** Durcharbeiten: vorige/nächste Aufgabe der angezeigten Liste */
  step: { prev?: () => void; next?: () => void; label?: string } | null;
}) {
  const navigate = useNavigate();
  const snap = useProjectSnapshot(projectId, !!projectId);
  const pending = useOutboxEntries(outbox, projectId);
  const data = snap.data;
  const ctx = useMemo(() => {
    if (!data) return null;
    const areas = applyAreaOverlays(data.areas, pending);
    return { statuses: applyStatusOverlays(data.statuses, pending), snapshot: { ...data, lists: applyListOverlays(data.lists, pending) }, areas, origin: { areas, selected: 'alle' } };
  }, [data, pending]);
  const fileId = open?.kind === 'file' ? open.id : undefined;
  const file = useFile(projectId, fileId, !!fileId);
  if (!ctx) return null;
  const openTask = (id: string, next?: TaskDetailTab, replace = false) => void navigate({ to: '/heute', search: dayTaskSearch(projectId, id, next), replace });
  const close = () => void navigate({ to: '/heute', search: {} });
  const task = open?.kind === 'task' ? open : null;
  const toProject = () =>
    task && void navigate({ to: '/p/$projectId', params: { projectId }, search: { aufgabe: task.id, ...(task.tab !== 'uebersicht' ? { aufgabenbereich: task.tab } : {}) } });
  const name = ctx.snapshot.project.name;
  const extra = (
    <>
      {step && (
        <span className="inline-flex" role="group" aria-label={step.label}>
          <button type="button" className={headBtn} disabled={!step.prev} onClick={step.prev} data-day-prev="" title={t('myday.prevTask')} aria-label={t('myday.prevTask')}>
            <ChevronUp className="size-4" aria-hidden />
          </button>
          <button type="button" className={headBtn} disabled={!step.next} onClick={step.next} data-day-next="" title={t('myday.nextTask')} aria-label={t('myday.nextTask')}>
            <ChevronDown className="size-4" aria-hidden />
          </button>
        </span>
      )}
      <button type="button" onClick={toProject} data-open-project="" title={t('task.openInProjectHint', { project: name })} className={headBtn}>
        <span className="max-w-40 truncate">{name}</span>
        <ArrowUpRight className="size-4 shrink-0" aria-hidden />
        <span className="sr-only">{t('messenger.openProject')}</span>
      </button>
    </>
  );
  return (
    <StatusContext.Provider value={ctx.statuses}>
      <RightsProvider project={ctx.snapshot.project}>
        <AreaOriginContext.Provider value={ctx.origin}>
          <TaskAreaMoveHost projectId={projectId} />
          <PrivateCrossingHost />
          <Suspense fallback={null}>
            {/* Aufgabe: immer eingebunden (animiertes Schließen, Wechsel ohne Neuaufbau) */}
            <TaskDetail
              tab={task?.tab ?? 'uebersicht'}
              onTabChange={(next) => task && openTask(task.id, next, true)}
              projectId={projectId}
              taskId={task?.id}
              snapshot={ctx.snapshot}
              onClose={close}
              onOpenTask={(id) => openTask(id)}
              headExtra={extra}
            />
            {open?.kind === 'decision' && <DecisionSheet snapshot={ctx.snapshot} areas={ctx.areas} decisionId={open.id} onClose={close} onOpenTask={(id) => openTask(id)} />}
            {open?.kind === 'file' && <FilePreview file={file.data ?? null} members={ctx.snapshot.members} onClose={close} onOpenTask={(id) => openTask(id)} />}
          </Suspense>
        </AreaOriginContext.Provider>
      </RightsProvider>
    </StatusContext.Provider>
  );
}
