import '../../i18n/deLazy.js';
import { useEffect, useState } from 'react';
import { Check, Hourglass, Plus, X } from 'lucide-react';
import type { DependencyTaskDto, TaskDto } from '@werft/contracts';
import { DEPENDENCIES_MAX } from '@werft/contracts';
import { formatDue, t } from '../../i18n/index.js';
import { useDependencies } from '../../platform/queries.js';
import { useRights } from '../../platform/rights.js';
import { taskKey } from '../../platform/taskKeys.js';
import { Button } from '../../ui/ui.js';
import { TaskPicker } from './Guests.js';
import { changeDependencies } from './taskActions.js';

/**
 * Abhängigkeiten in den Aufgabendetails (P26): „Wartet auf“ (änderbar) und „Blockiert“ (wer auf diese wartet).
 * Leer und ohne Bearbeiten-Recht: nichts anzeigen (Regel R2).
 */
export function Dependencies({
  task,
  projectKey,
  onOpenTask,
  startAdding = false,
  onCancel,
  onRemoveSuccessor,
}: {
  task: TaskDto;
  projectKey: string;
  onOpenTask: (id: string) => void;
  /** Audit F08: ohne Abhängigkeiten ist der Bereich ausgeblendet; „Vorgänger hinzufügen“ in den Details öffnet ihn */
  startAdding?: boolean;
  onCancel?: () => void;
  onRemoveSuccessor?: (id: string) => void;
}) {
  const rights = useRights();
  const q = useDependencies(task.projectId, task.id, !task.id.startsWith('tmp-'));
  const [adding, setAddingState] = useState(startAdding);
  useEffect(() => {
    if (startAdding) setAddingState(true);
  }, [startAdding]);
  const setAdding = (v: boolean) => {
    setAddingState(v);
    if (!v) onCancel?.();
  };
  const d = q.data;
  const waits = d?.waitsFor ?? [];
  const blocks = d?.blocks ?? [];
  if (!d || (!waits.length && !blocks.length && !adding)) return null;
  const row = (x: DependencyTaskDto, removable: boolean) => (
    <li key={x.id} className="flex min-h-10 items-center gap-2 text-sm">
      {x.completed ? <Check className="size-4 shrink-0 text-green-600" aria-label={t('deps.done')} /> : <Hourglass className="size-4 shrink-0 text-amber-600" aria-label={t('deps.open')} />}
      <button type="button" onClick={() => onOpenTask(x.id)} className={`min-w-0 flex-1 truncate text-left hover:underline ${x.completed ? 'text-zinc-400 line-through' : ''}`}>
        <span className="mr-2 font-mono text-xs text-zinc-500">{taskKey(projectKey, x.number)}</span>
        {x.title}
      </button>
      {x.dueDate && <span className="shrink-0 text-xs text-zinc-500">{formatDue(x.dueDate)}</span>}
      {(removable || onRemoveSuccessor) && rights.edit && (
        <button type="button" aria-label={t(removable ? 'deps.remove' : 'graph.unlink', { title: x.title })} onClick={() => removable ? changeDependencies(task, [], [x.id]) : onRemoveSuccessor?.(x.id)} className="grid size-9 shrink-0 place-items-center rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800">
          <X className="size-4" aria-hidden />
        </button>
      )}
    </li>
  );
  return (
    <section aria-label={t('deps.title')} className="space-y-3">
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <h3 className="flex-1 text-sm font-medium">{t('deps.waitsFor')}</h3>
          {rights.edit && !adding && waits.length < DEPENDENCIES_MAX && (
            <Button variant="ghost" onClick={() => setAdding(true)}>
              <Plus className="size-4" aria-hidden />
              {t('deps.add')}
            </Button>
          )}
        </div>
        {waits.length > 0 ? <ul>{waits.map((x) => row(x, true))}</ul> : !adding && <p className="text-sm text-zinc-500">{t('deps.none')}</p>}
        {adding && (
          <div className="space-y-2">
            <TaskPicker
              projectId={task.projectId}
              selected={[]}
              exclude={[task.id, ...task.dependsOn]}
              onChange={(chosen) => {
                if (chosen[0]) changeDependencies(task, [chosen[0].id], []);
                setAdding(false);
              }}
            />
            <Button variant="ghost" onClick={() => setAdding(false)}>
              {t('common.cancel')}
            </Button>
          </div>
        )}
      </div>
      {blocks.length > 0 && (
        <div className="space-y-1">
          <h3 className="text-sm font-medium">{t('deps.blocks')}</h3>
          <ul>{blocks.map((x) => row(x, false))}</ul>
        </div>
      )}
    </section>
  );
}
