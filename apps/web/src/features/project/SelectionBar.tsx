import '../../i18n/deLazy.js';
import { lazy, Suspense, useRef, useState } from 'react';
import { useBottomBar } from '../../platform/bottomBars.js';
import { ArrowRightLeft, CalendarDays, Check, CheckCheck, Flag, ListPlus, Tag, Trash2, UserPlus, X } from 'lucide-react';
import { PRIORITIES, quickDays } from '@werft/domain';
import type { LabelDto, ProjectMemberDto, TaskDto, TaskListDto } from '@werft/contracts';
import { formatDue, t, today } from '../../i18n/index.js';
import { Menu, MenuItem, MenuSeparator } from '../../ui/Menu.js';
import { changeLabels } from './detailActions.js';
import { priorityName } from './Labels.js';
import { selection, useSelectionMode, useSelectionSize } from './selection.js';
import { listName } from './structureActions.js';
import { archiveTasks, changeAssignees, moveTask, setCompleted } from './taskActions.js';
import { crossingOk } from '../areas/privateCrossing.js';
import { changeTasks } from './taskUndo.js';

const TransferDialog = lazy(() => import('./TransferDialog.js').then((m) => ({ default: m.TransferDialog })));

/**
 * Sammelaktionen für ausgewählte Aufgaben (Paket P8). Jede Wirkung geht je Aufgabe über den Ausgangskorb – wie eine
 * Einzeländerung, mit denselben Konfliktregeln; Löschen hat EIN „Rückgängig“ für alle. Esc hebt die Auswahl auf.
 */
export function SelectionBar({ tasks, members, labels, lists }: { tasks: TaskDto[]; members: ProjectMemberDto[]; labels: LabelDto[]; lists: TaskListDto[] }) {
  const size = useSelectionSize();
  const mode = useSelectionMode();
  // ADR 0123: in ein anderes Projekt verschieben (Vorschau im Fenster)
  const [moving, setMoving] = useState<string[] | null>(null);

  // R156-08: Hinweise liegen über der Leiste, nie darauf (Hook vor dem frühen Ausstieg)
  const barRef = useRef<HTMLDivElement>(null);
  useBottomBar(barRef, !!(size || mode));
  if (!size && !mode) return null;
  const chosen = () => {
    const ids = new Set(selection.all());
    return tasks.filter((x) => ids.has(x.id) && !x.id.startsWith('tmp-'));
  };
  const each = (fn: (x: TaskDto) => unknown, clear = false) => {
    for (const x of chosen()) void Promise.resolve(fn(x)).catch(() => {});
    if (clear) selection.clear();
  };
  const q = quickDays(today());
  // AF11/AF12: eine Rückmeldung für alle, „Rückgängig“ nimmt nur zurück, was noch meinem Stand entspricht
  const setDue = (d: string | null) => {
    const xs = chosen().filter((x) => x.dueDate !== d);
    changeTasks(xs, { dueDate: d }, { dueDate: d }, xs.length === 1 ? (d ? t('feedback.due', { date: formatDue(d) }) : t('feedback.dueCleared')) : t('feedback.bulk', { n: xs.length }));
  };
  const setPrio = (pr: number | null) => {
    const xs = chosen().filter((x) => x.priority !== pr);
    changeTasks(xs, { priority: pr }, { priority: pr }, xs.length === 1 ? (pr ? t('feedback.priority', { name: priorityName(pr) }) : t('feedback.priorityCleared')) : t('feedback.bulk', { n: xs.length }));
  };
  const realLists = lists.filter((l) => !l.id.startsWith('tmp-'));

  return (
    <div
      ref={barRef}
      role="toolbar"
      aria-label={t('select.bar', { n: size })}
      data-selection-bar={size}
      className="fixed inset-x-2 bottom-2 z-40 mx-auto flex max-w-2xl flex-wrap items-center gap-1 rounded-2xl border border-zinc-200 bg-white p-2 shadow-xl sm:bottom-4 dark:border-zinc-800 dark:bg-zinc-900"
    >
      <span className="px-2 text-sm font-medium" aria-live="polite">
        {size ? t('select.count', { n: size }) : t('select.empty')}
      </span>
      {/* U02: „Alle angezeigten“ – nur was sichtbar ist, nie verborgene Treffer */}
      <BarButton label={t('select.allShown')} onClick={() => selection.selectShown()}>
        <CheckCheck className="size-5" aria-hidden />
      </BarButton>
      <span className="flex-1" />
      {size > 0 && (
        <>
          <BarButton label={t('select.complete')} onClick={() => each((x) => !x.completedAt && setCompleted(x, true), true)}>
            <Check className="size-5" aria-hidden />
          </BarButton>
          <Menu label={t('due.set')} trigger={<CalendarDays className="size-5" aria-hidden />}>
            <MenuItem onSelect={() => setDue(q.today)}>{t('due.quickToday')}</MenuItem>
            <MenuItem onSelect={() => setDue(q.tomorrow)}>{t('due.quickTomorrow')}</MenuItem>
            <MenuItem onSelect={() => setDue(q.nextMonday)}>{t('due.quickNextWeek')}</MenuItem>
            <MenuItem onSelect={() => setDue(q.inOneWeek)}>{t('due.quickInWeek')}</MenuItem>
            <MenuSeparator />
            <MenuItem onSelect={() => setDue(null)}>{t('due.clear')}</MenuItem>
          </Menu>
          {members.length > 1 && (
            <Menu label={t('people.set')} trigger={<UserPlus className="size-5" aria-hidden />}>
              {members.map((m) => (
                <MenuItem key={m.userId} onSelect={() => each((x) => !x.assigneeIds.includes(m.userId) && changeAssignees(x, [m.userId], []))}>
                  {m.name}
                </MenuItem>
              ))}
              <MenuSeparator />
              <MenuItem onSelect={() => each((x) => x.assigneeIds.length > 0 && changeAssignees(x, [], x.assigneeIds))}>{t('select.noAssignees')}</MenuItem>
            </Menu>
          )}
          {labels.length > 0 && (
            <Menu label={t('labels.set')} trigger={<Tag className="size-5" aria-hidden />}>
              {labels.map((l) => (
                <MenuItem key={l.id} onSelect={() => each((x) => !x.labelIds.includes(l.id) && changeLabels(x, [l.id], []))}>
                  {t('select.addLabel', { name: l.name })}
                </MenuItem>
              ))}
              <MenuSeparator />
              <MenuItem onSelect={() => each((x) => x.labelIds.length > 0 && changeLabels(x, [], x.labelIds))}>{t('select.noLabels')}</MenuItem>
            </Menu>
          )}
          <Menu label={t('priority.set')} trigger={<Flag className="size-5" aria-hidden />}>
            {PRIORITIES.map((pr) => (
              <MenuItem key={pr} onSelect={() => setPrio(pr)}>
                {priorityName(pr)}
              </MenuItem>
            ))}
            <MenuSeparator />
            <MenuItem onSelect={() => setPrio(null)}>{t('priority.clear')}</MenuItem>
          </Menu>
          {realLists.length > 1 && (
            <Menu label={t('select.moveToList')} trigger={<ListPlus className="size-5" aria-hidden />}>
              {realLists.map((l) => (
                <MenuItem key={l.id} onSelect={() => void crossingOk(l.projectId, chosen().map((x) => x.listId), l.id).then((ok) => ok && each((x) => x.listId !== l.id && moveTask(x, l.id, null, null), true))}>
                  {t('task.moveTo', { list: listName(l) })}
                </MenuItem>
              ))}
            </Menu>
          )}
          <BarButton label={t('transfer.menu')} onClick={() => setMoving(chosen().filter((x) => !x.parentId).map((x) => x.id))}>
            <ArrowRightLeft className="size-5" aria-hidden />
          </BarButton>
          <BarButton
            label={t('task.delete')}
            danger
            onClick={() => {
              archiveTasks(chosen());
              selection.clear();
            }}
          >
            <Trash2 className="size-5" aria-hidden />
          </BarButton>
        </>
      )}
      <button type="button" onClick={() => selection.clear()} className="flex min-h-11 items-center gap-1 rounded-lg px-2 text-sm font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800" data-selection-end="">
        <X className="size-4" aria-hidden /> {t('select.end')}
      </button>
      {moving && tasks[0] && (
        <Suspense fallback={null}>
          <TransferDialog projectId={tasks[0].projectId} taskIds={moving} onClose={() => setMoving(null)} />
        </Suspense>
      )}
    </div>
  );
}

function BarButton({ label, onClick, danger, children }: { label: string; onClick: () => void; danger?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`grid size-11 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800 ${danger ? 'text-red-700 dark:text-red-400' : 'text-zinc-600 dark:text-zinc-300'}`}
    >
      {children}
    </button>
  );
}
