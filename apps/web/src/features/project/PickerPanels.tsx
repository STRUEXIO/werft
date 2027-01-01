import { loadedPanels } from '../../platform/loadedPanels.js';
import { openPeople } from '../share/shareIntent.js';
import { AgentPicker } from './AgentPicker.js';
import '../../i18n/deLazy.js';
import { useState } from 'react';
import { Check, Flag, Plus, Trash2 } from 'lucide-react';
import { isPlausibleDay, normalizeColor, parseNaturalDay, PRIORITIES, quickDays } from '@werft/domain';
import type { LabelDto, ProjectMemberDto, TaskDto } from '@werft/contracts';
import { formatDue, t, today, type MessageKey } from '../../i18n/index.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input, Select } from '../../ui/ui.js';
import { changeLabels, createAndAssignLabel, deleteLabel, updateLabel } from './detailActions.js';
import { CHIP, ColorDot, colorName, FLAG, labelSwatches, LabelChip, LabelDot, priorityName } from './Labels.js';
import { ColorButton } from '../../ui/ColorPicker.js';
import { Avatar } from './Pickers.js';
import { changeAssigneesUndoable, changeTask } from './taskUndo.js';
import { useWorkCalendar } from './workCalendar.js';
import { useScheduleReview } from './useScheduleReview.js';

/**
 * Selection window on the task (date, responsible, priority, labels) and the labels dialogue – loaded
 * separately, only on first opening (start package, briefing “Jobby”: loading building blocks if necessary).
 */
export default function PickerPanel({ kind, task, members, labels, onDone }: { kind: string; task: TaskDto; members: ProjectMemberDto[]; labels: LabelDto[]; onDone: () => void }) {
  if (kind === 'people') return <PeoplePicker task={task} members={members} onDone={onDone} />;
  if (kind === 'priority') return <PriorityPicker task={task} onDone={onDone} />;
  if (kind === 'labels') return <LabelPicker task={task} labels={labels} />;
  return <DuePicker task={task} onDone={onDone} />;
}

function DuePicker({ task, onDone }: { task: TaskDto; onDone: () => void }) {
  const q = quickDays(today());
  const set = (v: string | null, close = true) => {
    if (v === task.dueDate) { if (close) onDone(); return; }
    void schedule.request(task, { startDate: task.startDate, dueDate: v }).then(saved => { if (saved && close) onDone(); });
  };
  // 0.313: typed dates („Fr“, „in 3 Tagen“, „Monatsende“, „5.3.“) – always with a visible preview before saving
  const [typed, setTyped] = useState('');
  const schedule = useScheduleReview(task.projectId);
  const calendar = useWorkCalendar(task.projectId);
  const parsed = typed.trim() ? parseNaturalDay(typed, calendar.today, calendar.isHoliday) : null;
  const quick: [string, string][] = [
    [t('due.quickToday'), q.today],
    [t('due.quickTomorrow'), q.tomorrow],
    [t('due.quickNextWeek'), q.nextMonday],
    [t('due.quickInWeek'), q.inOneWeek],
  ];
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-1">
        {quick.map(([label, day]) => (
          <button
            key={label}
            type="button"
            onClick={() => set(day)}
            aria-pressed={task.dueDate === day}
            className="flex min-h-10 flex-col items-start rounded-lg px-2 py-1 text-left hover:bg-zinc-100 aria-pressed:bg-zinc-100 dark:hover:bg-zinc-800 dark:aria-pressed:bg-zinc-800"
          >
            <span>{label}</span>
            <span className="text-xs text-zinc-500">{formatDue(day)}</span>
          </button>
        ))}
      </div>
      <form
        className="space-y-1 px-1"
        onSubmit={(e) => {
          e.preventDefault();
          if (parsed) set(parsed);
        }}
      >
        <Input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={t('due.typePlaceholder')} aria-label={t('due.type')} className="w-full" data-due-typed="" />
        {typed.trim() && (
          <p className="text-xs" aria-live="polite" data-due-preview={parsed ?? ''}>
            {parsed ? <span className="text-zinc-700 dark:text-zinc-300">{t('due.typeResult', { day: formatDue(parsed) })}</span> : <span className="text-zinc-500">{t('due.typeUnknown')}</span>}
          </p>
        )}
      </form>
      <label className="flex items-center gap-2 px-1">
        <span className="text-xs text-zinc-500">{t('due.pick')}</span>
        <input
          type="date"
          min="1900-01-01"
          max="2999-12-31"
          defaultValue={task.dueDate ?? ''}
          onChange={(e) => {
            // Only store complete, plausible data – no intermediate values when typing (KaBa rule); leave open
            const v = e.target.value;
            if (isPlausibleDay(v)) set(v, false);
          }}
          className="min-h-10 flex-1 rounded-lg border border-zinc-300 bg-white px-2 dark:border-zinc-700 dark:bg-zinc-900"
        />
      </label>
      {task.dueDate && (
        <label className="flex items-center gap-2 px-1">
          <span className="text-xs text-zinc-500">{t('due.time')}</span>
          <input
            type="time"
            defaultValue={task.dueTime ?? ''}
            aria-label={t('due.time')}
            onChange={(e) => {
              const v = /^\d{2}:\d{2}$/.test(e.target.value) ? e.target.value : e.target.value === '' ? null : undefined;
              if (v !== undefined && v !== task.dueTime) void changeTask(task, { dueTime: v }, { dueTime: v }).catch(() => {});
            }}
            className="min-h-10 flex-1 rounded-lg border border-zinc-300 bg-white px-2 dark:border-zinc-700 dark:bg-zinc-900"
          />
        </label>
      )}
      {task.dueDate && (
        <button type="button" onClick={() => set(null)} className="min-h-10 w-full rounded-lg px-2 text-left text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800">
          {t('due.clear')}
        </button>
      )}
      {schedule.panel}
    </div>
  );
}

function PeoplePicker({ task, members, onDone }: { onDone: () => void; task: TaskDto; members: ProjectMemberDto[] }) {
  const [query, setQuery] = useState('');
  return (<>
    <p className="mb-2 text-xs text-zinc-500">{t('people.multiple')}</p>
    <input aria-label={t('people.search')} value={query} onChange={e => setQuery(e.target.value)} className="mb-2 min-h-11 w-full rounded-lg border border-zinc-300 px-2 dark:border-zinc-700 dark:bg-zinc-900" />
    <ul className="space-y-0.5">
      {members.filter(m => m.name.toLocaleLowerCase().includes(query.toLocaleLowerCase())).map((m) => {
        const on = task.assigneeIds.includes(m.userId);
        return (
          <li key={m.userId}>
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={on}
              onClick={() => changeAssigneesUndoable(task, on ? [] : [m.userId], on ? [m.userId] : [], t(on ? 'feedback.unassigned' : 'feedback.assigned', { name: m.name }))}
              className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800"
            >
              <Avatar name={m.name} image={m.image} />
              <span className="flex-1 truncate">{m.name}</span>
              {on && <Check className="size-4 text-[var(--color-accent-text)]" aria-hidden />}
            </button>
          </li>
        );
      })}
      {members.length < 2 && <li className="px-2 py-1 text-xs text-zinc-500">{t('task.noMembers')}</li>}
    </ul>
    <Button variant="ghost" onClick={() => { onDone(); openPeople({ projectId: task.projectId, focus: 'members' }); }}>
      <Plus className="size-4" aria-hidden />{t('members.addFromTask')}
    </Button><AgentPicker task={task} query={query}/></>
  );
}

export function PriorityPicker({ task, onDone }: { task: TaskDto; onDone: () => void }) {
  const set = (p: number | null) => {
    if (p !== task.priority) void changeTask(task, { priority: p }, { priority: p }).catch(() => {});
    onDone();
  };
  return (
    <ul className="space-y-0.5">
      {PRIORITIES.map((p) => (
        <li key={p}>
          <button
            type="button"
            role="menuitemradio"
            aria-checked={task.priority === p}
            onClick={() => set(p)}
            className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800"
          >
            <Flag className={`size-4 ${FLAG[p]}`} fill={p <= 2 ? 'currentColor' : 'none'} aria-hidden />
            <span className="flex-1">{priorityName(p)}</span>
            {task.priority === p && <Check className="size-4 text-[var(--color-accent-text)]" aria-hidden />}
          </button>
        </li>
      ))}
      {task.priority !== null && (
        <li>
          <button type="button" onClick={() => set(null)} className="min-h-10 w-full rounded-lg px-2 text-left text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800">
            {t('priority.clear')}
          </button>
        </li>
      )}
    </ul>
  );
}

/** Assign labels; tap filters, enter creates a new one if there is none with the name */
export function LabelPicker({ task, labels }: { task: TaskDto; labels: LabelDto[] }) {
  const [q, setQ] = useState('');
  const query = q.trim().toLowerCase();
  const shown = query ? labels.filter((l) => l.name.toLowerCase().includes(query)) : labels;
  const exact = labels.some((l) => l.name.toLowerCase() === query);
  const toggle = (l: LabelDto) => {
    const on = task.labelIds.includes(l.id);
    void changeLabels(task, on ? [] : [l.id], on ? [l.id] : []);
  };
  const create = () => {
    const name = q.trim();
    if (!name || exact) return;
    setQ('');
    void createAndAssignLabel(task, name, labels).catch(() => {});
  };
  return (
    <div className="space-y-1">
      <Input
        autoFocus
        value={q}
        maxLength={40}
        aria-label={t('labels.search')}
        placeholder={t('labels.search')}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
          e.preventDefault();
          if (shown.length === 1 && query) {
            toggle(shown[0]!);
            setQ('');
          } else create();
        }}
      />
      <ul className="max-h-64 space-y-0.5 overflow-y-auto">
        {shown.map((l) => {
          const on = task.labelIds.includes(l.id);
          return (
            <li key={l.id}>
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={on}
                onClick={() => toggle(l)}
                className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <ColorDot color={l.color} className="size-3" />
                <span className="flex-1 truncate">{l.name}</span>
                {on && <Check className="size-4 text-[var(--color-accent-text)]" aria-hidden />}
              </button>
            </li>
          );
        })}
        {query && !exact && (
          <li>
            <button type="button" onClick={create} className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800">
              <Plus className="size-4" aria-hidden /> {t('labels.create', { name: q.trim() })}
            </button>
          </li>
        )}
        {!labels.length && !query && <li className="px-2 py-1 text-xs text-zinc-500">{t('labels.emptyHint')}</li>}
      </ul>
    </div>
  );
}

/** Manage labels of the project: renaming, color, deleting (only the assignment disappears) */
export function LabelsDialog({ open, onClose, projectId, labels }: { open: boolean; onClose: () => void; projectId: string; labels: LabelDto[] }) {
  return (
    <Sheet open={open} onClose={onClose} title={t('labels.title')}>
      {!labels.length ? (
        <p className="text-sm text-zinc-500">{t('labels.none')}</p>
      ) : (
        <ul className="space-y-2">
          {labels.map((l) => (
            <li key={l.id} className="flex items-center gap-2">
              <ColorDot color={l.color} className="size-3" />
              <Input
                defaultValue={l.name}
                maxLength={40}
                aria-label={t('labels.nameOf', { name: l.name })}
                onBlur={(e) => {
                  const v = e.target.value.trim();
                  if (v && v !== l.name) updateLabel(projectId, l, { name: v });
                  else e.target.value = l.name;
                }}
                onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
              />
              <ColorButton
                label={t('labels.colorOf', { name: l.name })}
                value={l.color}
                palette={labelSwatches()}
                mark={<ColorDot color={l.color} className="size-4" />}
                preview={(v) => (v ? <LabelChip label={{ ...l, color: normalizeColor(v) ?? l.color }} /> : null)}
                onSave={(v) => {
                  const c = v ? normalizeColor(v) : null;
                  if (c && c !== l.color) updateLabel(projectId, l, { color: c });
                }}
                data-label-color-button={l.name}
              />
              <Button variant="danger" aria-label={t('labels.deleteOf', { name: l.name })} onClick={() => deleteLabel(projectId, l)} className="px-3">
                <Trash2 className="size-4" aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-4 text-xs text-zinc-500">{t('labels.hint')}</p>
    </Sheet>
  );
}

loadedPanels.add('PickerPanels');
