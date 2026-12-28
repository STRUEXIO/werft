import { useAgentAssignment } from './AgentPicker.js';
import { completionAfterStatus } from './taskActions.js';
import { listStatuses } from './listWorkflow.js';
import '../../i18n/deLazy.js';
import { lazy, Suspense, useState } from 'react';
import { CalendarDays, Check, ChevronDown, Hourglass, RotateCcw, UserPlus } from 'lucide-react';
import type { ProjectSnapshotDto, TaskDto } from '@werft/contracts';
import { dueState } from '@werft/domain';
import { formatDue, formatDueAt, t, today } from '../../i18n/index.js';
import { useRights } from '../../platform/rights.js';
import { useDependencies } from '../../platform/queries.js';
import { nameOr } from '../../platform/names.js';
import { Popover } from '../../ui/Popover.js';
import { Avatar } from './Pickers.js';
import { setCompleted, updateTask } from './taskActions.js';
import { problemText, useTransitions } from './transitions.js';
import { api, newOpId } from '../../platform/api.js';
import { upsertTask } from '../../platform/realtime.js';
import { toast } from '../../platform/toast.js';
import { Button, Input } from '../../ui/ui.js';

const PickerPanel = lazy(() => import('./PickerPanels.js'));

/**
 * Project Island W01/W02: Work status of a task – the same in all areas of the task window (overview, details,
 * comments, history). Complete/Reopen, status, responsible, due date and a brief reference to open
 * predecessors. Responsible persons and events have their only processing location in the window (the same
 * selection modules as in list, board and table).
 */
export function TaskWorkState({ task, snapshot, onOpenTask, onSave }: { task: TaskDto; snapshot: ProjectSnapshotDto; onOpenTask: (id: string) => void; onSave: (patch: Parameters<typeof updateTask>[1], fields: Partial<TaskDto>) => void }) {
  snapshot = { ...snapshot, statuses: listStatuses(snapshot.statuses, snapshot.lists.find(l => l.id === task.listId)) };
  const rights = useRights();
  const { selected } = useAgentAssignment(task);
  const [picker, setPicker] = useState<'people' | 'due' | null>(null);
  const done = !!task.completedAt;
  const names = new Map(snapshot.members.map((m) => [m.userId, m.name]));
  const people = task.assigneeIds.map((id) => ({ id, name: nameOr(names, id), image: snapshot.members.find(m => m.userId === id)?.image }));
  const status = snapshot.statuses.find((s) => s.id === task.statusId);
  const deps = useDependencies(task.projectId, task.id, !done && task.blockers > 0 && !task.id.startsWith('tmp-'));
  // ADR 0170 (W3): Known prerequisites of showing status before the change (checked while writing)
  const trans = useTransitions(task.projectId, task.id, rights.execute && !task.id.startsWith('tmp-'));
  const missing = (statusId: string) => (trans.data?.statuses.find((x) => x.statusId === statusId)?.problems ?? []);
  const lead = snapshot.project.role === 'lead';
  const [override, setOverride] = useState<{ statusId: string; reason: string } | null>(null);
  const doneStatus = snapshot.statuses.find((s) => s.category === 'done');
  const doneMissing = !done && doneStatus ? missing(doneStatus.id) : [];
  const waiting = (deps.data?.waitsFor ?? []).filter((x) => !x.completed);
  const state = task.dueDate && !done ? dueState(task.dueDate, today()) : null;
  const item = 'inline-flex min-h-11 min-w-0 items-center gap-2 rounded-lg px-2 text-left text-sm hover:bg-zinc-100 disabled:hover:bg-transparent sm:min-h-9 dark:hover:bg-zinc-800';
  const pop = (kind: 'people' | 'due', anchor: React.ReactNode) => (
    <Popover open={picker === kind} onOpenChange={(o) => setPicker(o ? kind : null)} label={t(`picker.${kind}`)} anchor={anchor}>
      {picker === kind && (
        <Suspense fallback={<p className="p-1 text-zinc-500">{t('common.loading')}</p>}>
          <PickerPanel kind={kind} task={task} members={snapshot.members} labels={snapshot.labels} onDone={() => setPicker(null)} />
        </Suspense>
      )}
    </Popover>
  );
  const peopleText = people.length === 0 ? null : people.length <= 2 ? people.map((p) => p.name).join(', ') : `${people[0]!.name} +${people.length - 1}`;

  return (
    <div role="group" aria-label={t('work.title')} data-work-state="" className="flex flex-wrap items-center gap-x-1 gap-y-1 rounded-xl border border-zinc-200 bg-zinc-50/70 px-2 py-1 dark:border-zinc-800 dark:bg-zinc-900/50">
      {/* W02: Done/Reopen – always in the same place, regardless of area */}
      {rights.execute ? (
        <button
          type="button"
          onClick={() => void setCompleted(task, !done).catch(() => {})}
          aria-pressed={done}
          data-done-toggle=""
          className={`${item} font-medium ${done ? 'text-emerald-700 dark:text-emerald-400' : ''}`}
        >
          <span aria-hidden className={`grid size-5 place-items-center rounded border ${done ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-zinc-400'}`}>
            {done && <Check className="size-3.5" />}
          </span>
          {done ? t('work.done') : t('work.complete')}
          {done && <span className="inline-flex items-center gap-0.5 text-xs font-normal text-zinc-500"><RotateCcw className="size-3" aria-hidden /> {t('work.reopen')}</span>}
        </button>
      ) : (
        done ? (
          <span className={`${item} font-medium`} data-done-state="">
            <Check className="size-4 text-emerald-700" aria-hidden /> {t('work.done')}
          </span>
        ) : (
          // open: the status already calls it – only for screen readers, no double display
          <span className="sr-only" data-done-state="">
            {t('work.open')}
          </span>
        )
      )}
      {/* Status: specific workflow level; “completed” category and check marks are the same state */}
      <label className={`${item} relative`}>
        <span className="text-xs opacity-75">{t('task.boardColumn')}</span>
        <span className="truncate font-medium">{status?.name ?? '–'}</span>
        {rights.execute && <ChevronDown className="size-3.5 shrink-0 text-zinc-500" aria-hidden />}
        {rights.execute && (
          <select
            aria-label={t('task.status')}
            value={task.statusId}
            onChange={(e) => {
              const s = snapshot.statuses.find((x) => x.id === e.target.value);
              onSave({ statusId: e.target.value }, { statusId: e.target.value, completedAt: s ? completionAfterStatus(task, s) : task.completedAt });
            }}
            className="absolute inset-0 cursor-pointer opacity-0"
          >
            {snapshot.statuses.map((s) => {
              const m = s.id === task.statusId ? [] : missing(s.id);
              const block = m.filter((p) => p.mode === 'block');
              const text = (list: typeof m) => list.map((p) => problemText(p, snapshot.fields)).join(', ');
              return (
                <option key={s.id} value={s.id} data-blocked={block.length ? '' : undefined}>
                  {block.length ? t('rules.optionBlocked', { name: s.name, missing: text(block) }) : m.length ? t('rules.optionHint', { name: s.name, missing: text(m) }) : s.name}
                </option>
              );
            })}
          </select>
        )}
      </label>
      {/* W01: Responsibility directly in the employment status */}
      {rights.edit
        ? pop(
            'people',
            <button type="button" onClick={() => setPicker('people')} className={item} aria-label={people.length || selected ? t('work.peopleEdit', { names: [...people.map((p) => p.name), ...(selected ? [t('agents.ai') + ' · ' + selected.name] : [])].join(', ') }) : t('work.nobody')}>
              {people.length ? (
                <>
                  <span className="flex shrink-0 -space-x-1">
                    {people.slice(0, 3).map((p) => (
                      <Avatar key={p.id} name={p.name} image={p.image} />
                    ))}
                  </span>
                  <span className="max-w-44 truncate">{peopleText}</span>
                </>
              ) : selected ? null : (
                <span className="inline-flex items-center gap-1 text-zinc-500">
                  <UserPlus className="size-4" aria-hidden /> {t('work.nobody')}
                </span>
              )}
              {selected && <span className="max-w-40 truncate rounded-md bg-orange-50 px-2 py-1 text-xs font-medium text-orange-900">{t('agents.ai')} · {selected.name}</span>}
            </button>,
          )
        : <span className={item}><span className="flex shrink-0 -space-x-1">{people.slice(0, 3).map(p => <Avatar key={p.id} name={p.name} image={p.image} />)}</span>{peopleText ?? <span className="text-zinc-500">{t('work.nobody')}</span>}</span>}
      {rights.edit
        ? pop(
            'due',
            <button type="button" onClick={() => setPicker('due')} className={`${item} ${state === 'overdue' ? 'font-medium text-red-700 dark:text-red-400' : state === 'today' ? 'font-medium text-[var(--color-accent-text)]' : ''}`} aria-label={task.dueDate ? t('work.dueEdit', { date: formatDueAt(task.dueDate, task.dueTime) }) : t('work.noDue')}>
              <CalendarDays className="size-4 shrink-0" aria-hidden />
              {task.dueDate ? formatDueAt(task.dueDate, task.dueTime) : <span className="text-zinc-500">{t('work.noDue')}</span>}
            </button>,
          )
        : task.dueDate && (
            <span className={item}>
              <CalendarDays className="size-4 shrink-0" aria-hidden /> {formatDueAt(task.dueDate, task.dueTime)}
            </span>
          )}
      {/* ADR 0170: Complete has prerequisites – say beforehand what is missing (guide: Exception with justification, if allowed) */}
      {doneMissing.length > 0 && doneStatus && (
        <span className="basis-full px-2 text-xs text-amber-800 dark:text-amber-300" data-transition-missing={doneStatus.id}>
          {t('rules.before', { status: doneStatus.name, missing: doneMissing.map((p) => problemText(p, snapshot.fields)).join(', ') })}
          {lead && doneMissing.every((p) => p.mode === 'hint' || (p.exception && p.kind !== 'broken')) && doneMissing.some((p) => p.mode === 'block') && !override && (
            <button type="button" onClick={() => setOverride({ statusId: doneStatus.id, reason: '' })} className="ml-2 min-h-11 underline sm:min-h-0" data-transition-override="">
              {t('rules.override')}
            </button>
          )}
        </span>
      )}
      {override && (
        <form
          className="flex basis-full flex-wrap items-center gap-2 px-2 pb-1"
          onSubmit={(e) => {
            e.preventDefault();
            void api
              .patch<TaskDto>(`/api/tasks/${task.id}`, { opId: newOpId(), expectedVersion: task.version, patch: { statusId: override.statusId }, override: { reason: override.reason.trim() } })
              .then((r) => (upsertTask(task.projectId, r), setOverride(null)), (err) => toast(err instanceof Error ? err.message : t('task.failed'), { kind: 'error' }));
          }}
        >
          <Input value={override.reason} onChange={(e) => setOverride({ ...override, reason: e.target.value })} aria-label={t('rules.overrideReason')} placeholder={t('rules.overrideReason')} className="min-w-0 flex-1" autoFocus data-override-reason="" />
          <Button type="submit" variant="primary" disabled={override.reason.trim().length < 3}>
            {t('common.save')}
          </Button>
          <Button variant="ghost" onClick={() => setOverride(null)}>
            {t('common.cancel')}
          </Button>
        </form>
      )}
      {/* W01: existing blockade not hidden in details – short way to the predecessor */}
      {!done && task.blockers > 0 && (
        <button
          type="button"
          onClick={() => waiting[0] && onOpenTask(waiting[0].id)}
          disabled={!waiting[0]}
          className={`${item} text-amber-800 dark:text-amber-300`}
          data-work-waiting=""
        >
          <Hourglass className="size-4 shrink-0" aria-hidden />
          <span className="truncate">{waiting[0] ? t('work.waitingFor', { title: waiting[0].title }) + (waiting.length > 1 ? ` +${waiting.length - 1}` : '') : t('deps.waiting', { n: task.blockers })}</span>
        </button>
      )}
    </div>
  );
}
