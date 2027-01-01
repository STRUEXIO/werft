import '../../i18n/deLazy.js';
import { useContext } from 'react';
import { useExportSource } from '../../platform/viewExport.js';
import { AreaOriginContext } from '../areas/areaOrigin.js';
import { useProjectSnapshot } from '../../platform/queries.js';
import { Legend, ToolHeader } from '../../ui/Tool.js';
import { memo, useCallback, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { DndContext, DragOverlay, pointerWithin, useDraggable, useDroppable, type DragEndEvent, type DragOverEvent } from '@dnd-kit/core';
import { createPortal } from 'react-dom';
import { CalendarClock, CalendarPlus, ChevronLeft, ChevronRight, Diamond, MoreHorizontal, Plus, Rss } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { addDays, quickDays, weekday } from '@werft/domain';
import type { EventListDto, ProjectEventDto, TaskDto, TaskListDto } from '@werft/contracts';
import { locale, t, today } from '../../i18n/index.js';
import { api, newOpId } from '../../platform/api.js';
import { applyOverlays, useOutboxEntries } from '../../platform/outbox.js';
import { queryClient, useCalendar, useCalendarFeed } from '../../platform/queries.js';
import { rememberReturn } from '../../platform/returnPath.js';
import { useRights } from '../../platform/rights.js';
import { outbox } from '../../platform/sync.js';
import { toast } from '../../platform/toast.js';
import { Menu, MenuItem, MenuSeparator } from '../../ui/Menu.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input, Notice } from '../../ui/ui.js';
import { useDragSensors } from './TaskList.js';
import { createTask } from './taskActions.js';
import { MilestoneMark } from './Pickers.js';
import { copyText } from '../../platform/clipboard.js';
import { CalDavProjectToggle } from '../account/CalDavAccesses.js';
import { useScheduleReview } from './useScheduleReview.js';

/**
 * Calendar (P16): Tasks by event, month by month. Move by drag (desktop) or via the task menu (anywhere,
 * including keyboard); new task directly on a day. A list of days on the mobile phone instead of the grid.
 * Calendar subscription (ICS) for calendar apps. If the "Deadlines" tool is visible, events (ADR 0076) are read
 * in the grid - over all days they occupy; one click leads to the event (with return).
 */
const monthStart = (day: string) => `${day.slice(0, 7)}-01`;
const monthAdd = (first: string, n: number) => {
  const [y, m] = first.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 10);
};
const monthEnd = (first: string) => addDays(monthAdd(first, 1), -1);
const dayLabel = (day: string, opts: Intl.DateTimeFormatOptions) => new Date(`${day}T12:00:00Z`).toLocaleDateString(locale, { timeZone: 'UTC', ...opts });

export function CalendarView({ projectId, lists, listFilter, onOpen, showEvents = false }: { projectId: string; lists: TaskListDto[]; listFilter: string[] | null; onOpen: (id: string) => void; showEvents?: boolean }) {
  const rights = useRights();
  const schedule = useScheduleReview(projectId);
  const now = today();
  const [month, setMonth] = useState(monthStart(now));
  // Raster: Monday before the first month until Sunday after the last month
  const from = addDays(month, -((weekday(month) + 6) % 7));
  const last = monthEnd(month);
  const to = addDays(last, (7 - weekday(last)) % 7);
  const q = useCalendar(projectId, from, to, listFilter ? listFilter.join(',') || '00000000-0000-0000-0000-000000000000' : '');
  const pending = useOutboxEntries(outbox, projectId);
  const items = useMemo(() => {
    const base = applyOverlays(q.data?.items ?? [], pending.filter((e) => e.overlay?.type !== 'listMerge'));
    return base.filter((x) => x.dueDate && x.dueDate >= from && x.dueDate <= to);
  }, [q.data, pending, from, to]);
  const byDay = useMemo(() => {
    const m = new Map<string, TaskDto[]>();
    for (const x of items) (m.get(x.dueDate!) ?? m.set(x.dueDate!, []).get(x.dueDate!)!).push(x);
    return m;
  }, [items]);
  // Events: same query as in the “Termine” tool (common cache, real time loads up)
  const evq = useQuery({ queryKey: ['p', projectId, 'events', 'list'], queryFn: () => api.get<EventListDto>(`/api/projects/${projectId}/events`), enabled: showEvents });
  const eventsByDay = useMemo(() => {
    const m = new Map<string, ProjectEventDto[]>();
    if (!showEvents) return m;
    for (const e of evq.data?.items ?? []) {
      if (!e.startDay) continue;
      const end = e.endDay && e.endDay > e.startDay ? e.endDay : e.startDay;
      for (let d = e.startDay < from ? from : e.startDay; d <= end && d <= to; d = addDays(d, 1)) (m.get(d) ?? m.set(d, []).get(d)!).push(e);
    }
    for (const list of m.values()) list.sort((a, b) => (a.allDay === b.allDay ? (a.startAt ?? '').localeCompare(b.startAt ?? '') : a.allDay ? -1 : 1));
    return m;
  }, [evq.data, showEvents, from, to]);
  const navigate = useNavigate();
  const openEvent = useCallback(
    (id: string) => {
      rememberReturn(projectId, 'tasks');
      void navigate({ to: '/p/$projectId/termine', params: { projectId }, search: { termin: id } });
    },
    [navigate, projectId],
  );
  const days = useMemo(() => {
    const out: string[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
    return out;
  }, [from, to]);
  const sensors = useDragSensors();
  const [adding, setAdding] = useState<string | null>(null);
  const [feedOpen, setFeedOpen] = useState(false);
  const defaultList = lists.find((l) => !l.id.startsWith('tmp-'))?.id ?? '';
  const actions = useRef({ onOpen, move, shift: schedule.shift, edit: rights.edit });
  actions.current = { onOpen, move, shift: schedule.shift, edit: rights.edit };

  function move(task: TaskDto, day: string | null) {
    if (task.dueDate === day) return;
    void schedule.request(task, { startDate: task.startDate, dueDate: day });
  }
  // AF19: Preview shows the new day; the task remains visible on its starting day until it is dropped
  const [drag, setDrag] = useState<{ task: TaskDto; day: string | null } | null>(null);
  function onDragEnd(e: DragEndEvent) {
    setDrag(null);
    const task = e.active.data.current?.task as TaskDto | undefined;
    const day = e.over?.data.current?.day as string | undefined;
    if (task && day) move(task, day);
  }
  function onDragOver(e: DragOverEvent) {
    const task = e.active.data.current?.task as TaskDto | undefined;
    if (task) setDrag({ task, day: (e.over?.data.current?.day as string | undefined) ?? null });
  }
  const title = dayLabel(month, { month: 'long', year: 'numeric' });
  // 0.201.0: “Export View” – tasks (and displayed events) of the visible grid, grouped per day
  const snapX = useProjectSnapshot(projectId);
  const areaCtx = useContext(AreaOriginContext);
  useExportSource(async () => {
    const m = await import('../export/taskExport.js');
    const sd = snapX.data!;
    const ctx = { projectKey: sd.project.key, statuses: sd.statuses, members: sd.members, labels: sd.labels, lists: sd.lists, sections: sd.sections, fields: sd.fields };
    const keys = ['key', 'title', 'status', ...(lists.length > 1 ? ['list'] : []), 'assignees', 'priority'];
    const groups = days
      .map((d) => ({
        title: m.day(d) + ' · ' + dayLabel(d, { weekday: 'long' }),
        rows: [
          ...(eventsByDay.get(d) ?? []).map((e) => keys.map((k) => (k === 'title' ? `${t('export.eventMark')} ${e.title}` : k === 'status' ? (e.allDay ? t('export.allDay') : (e.startAt ? new Date(e.startAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }) : '')) : ''))),
          ...(byDay.get(d) ?? []).map((x) => keys.map((k) => m.taskCell(x, k, ctx))),
        ],
      }))
      .filter((g) => g.rows.length);
    const scope = [areaCtx ? m.areaScopeText(areaCtx.areas, areaCtx.selected) : null, t('export.scopeView', { name: t('view.calendar') }), t('export.scopePeriod', { from: m.day(from), until: m.day(to) })].filter((x): x is string => !!x);
    return { title: t('tools.tasks'), scope, columns: keys.map((k) => m.taskColumn(k, ctx)), groups, file: `${t('tools.tasks')} ${title}` };
  });
  const monthDays = days.filter((d) => d.startsWith(month.slice(0, 7)));

  return (
    <div className="space-y-3">
      <ToolHeader
        data-cal-header=""
        filters={
          <div className="flex min-w-0 flex-wrap items-center gap-1" role="group" aria-label={t('cal.period')}>
            <Button variant="ghost" onClick={() => setMonth(monthAdd(month, -1))} aria-label={t('cal.prev')}>
              <ChevronLeft className="size-4" aria-hidden />
            </Button>
            <h2 className="min-w-0 text-center text-lg font-semibold sm:min-w-40" aria-live="polite">
              {title}
            </h2>
            <Button variant="ghost" onClick={() => setMonth(monthAdd(month, 1))} aria-label={t('cal.next')}>
              <ChevronRight className="size-4" aria-hidden />
            </Button>
            {month !== monthStart(now) && (
              <Button variant="ghost" onClick={() => setMonth(monthStart(now))}>
                {t('cal.today')}
              </Button>
            )}
          </div>
        }
        secondary={
          <Button variant="ghost" onClick={() => setFeedOpen(true)}>
            <Rss className="size-4" aria-hidden /> {t('cal.feed')}
          </Button>
        }
      />
      {schedule.panel}

      {/* Desktop: Monthly grid */}
      <DndContext
        sensors={sensors}
        collisionDetection={pointerWithin}
        autoScroll={{ threshold: { x: 0.05, y: 0.05 } }}
        onDragStart={(e) => {
          const task = e.active.data.current?.task as TaskDto | undefined;
          if (task) setDrag({ task, day: task.dueDate });
        }}
        onDragOver={onDragOver}
        onDragCancel={() => setDrag(null)}
        onDragEnd={onDragEnd}
      >
        <p className="sr-only" aria-live="polite">
          {drag?.day ? t('cal.dropOn', { day: dayLabel(drag.day, { weekday: 'long', day: 'numeric', month: 'long' }) }) : ''}
        </p>
        {createPortal(
          <DragOverlay dropAnimation={null} zIndex={60}>
            {drag && (
              <div data-drag-preview aria-hidden className="pointer-events-none w-40 rotate-1 rounded-md border border-[var(--color-accent)] bg-white px-2 py-1 text-xs shadow-xl dark:bg-zinc-900">
                <p className="truncate">{drag.task.title}</p>
                <p className="font-semibold text-[var(--color-accent-text)]" data-drop-day={drag.day ?? ''}>
                  {drag.day ? `→ ${dayLabel(drag.day, { weekday: 'short', day: 'numeric', month: 'short' })}` : t('cal.dropNowhere')}
                </p>
              </div>
            )}
          </DragOverlay>,
          document.body,
        )}
        {/*
         * 0.159 (ADR 0165): at the change of month, grid and head are immediately; until the entries of the new period
         * are available, the grid is dimmed and "busy" - never old entries as a result of the new month
         */}
        <p className="sr-only" role="status">{q.isPlaceholderData ? t('load.updating') : ''}</p>
        <div role="grid" aria-label={t('cal.grid', { month: title })} aria-busy={q.isPlaceholderData || undefined} data-cal-updating={q.isPlaceholderData ? '' : undefined} className={`hidden overflow-hidden rounded-xl border border-zinc-200 transition-opacity sm:block dark:border-zinc-800 ${q.isPlaceholderData ? 'opacity-60' : ''}`}>
          <div role="row" className="grid grid-cols-7 bg-zinc-50 text-xs text-zinc-500 dark:bg-zinc-900">
            {days.slice(0, 7).map((d) => (
              <span role="columnheader" key={d} className="px-2 py-1">
                {dayLabel(d, { weekday: 'short' })}
              </span>
            ))}
          </div>
          {Array.from({ length: days.length / 7 }, (_, w) => (
            <div role="row" key={w} className="grid grid-cols-7 border-t border-zinc-200 dark:border-zinc-800">
              {days.slice(w * 7, w * 7 + 7).map((d) => (
                <DayCell key={d} day={d} now={now} inMonth={d.startsWith(month.slice(0, 7))} tasks={byDay.get(d) ?? NO_TASKS} events={eventsByDay.get(d) ?? NO_EVENTS} onOpenEvent={openEvent} actions={actions} adding={adding === d} onAdd={() => setAdding(d)} onAdded={() => setAdding(null)} projectId={projectId} listId={defaultList} />
              ))}
            </div>
          ))}
        </div>
      </DndContext>

      {/* Mobile: Days of the Month with Tasks (and Today) */}
      <ol className="space-y-3 sm:hidden" aria-label={t('cal.agenda', { month: title })}>
        {monthDays
          .filter((d) => byDay.has(d) || eventsByDay.has(d) || d === now || d === adding)
          .map((d) => (
            <li key={d}>
              <div className="flex items-center gap-2">
                <h3 className={`flex-1 text-sm font-medium ${d === now ? 'text-[var(--color-accent-text)]' : ''}`}>{dayLabel(d, { weekday: 'long', day: 'numeric', month: 'long' })}</h3>
                {rights.edit && (
                  <button type="button" onClick={() => setAdding(d)} aria-label={t('cal.addOn', { day: dayLabel(d, { day: 'numeric', month: 'long' }) })} className="grid size-11 place-items-center rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800">
                    <Plus className="size-4" aria-hidden />
                  </button>
                )}
              </div>
              <ul className="space-y-1">
                {(eventsByDay.get(d) ?? NO_EVENTS).map((e) => (
                  <li key={`e-${e.id}`}>
                    <EventChip event={e} day={d} onOpen={openEvent} />
                  </li>
                ))}
                {(byDay.get(d) ?? NO_TASKS).map((x) => (
                  <li key={x.id}>
                    <Chip task={x} actions={actions} />
                  </li>
                ))}
              </ul>
              {adding === d && <QuickAdd projectId={projectId} listId={defaultList} day={d} onDone={() => setAdding(null)} />}
            </li>
          ))}
        {!items.some((x) => x.dueDate!.startsWith(month.slice(0, 7))) && !monthDays.some((d) => eventsByDay.has(d)) && <li className="text-sm text-zinc-500">{t('cal.empty')}</li>}
      </ol>
      {rights.edit && (
        <Button variant="ghost" className="sm:hidden" onClick={() => setAdding(now.startsWith(month.slice(0, 7)) ? now : month)}>
          <CalendarPlus className="size-4" aria-hidden /> {t('cal.add')}
        </Button>
      )}
      <FeedSheet projectId={projectId} open={feedOpen} onClose={() => setFeedOpen(false)} />
      <Legend
        label={t('legend.label')}
        items={[
          { mark: <span className="size-3 rounded-sm border border-zinc-400" />, text: t('legend.due') },
          { mark: <Diamond className="size-3 fill-[var(--color-accent)] text-[var(--color-accent-text)]" />, text: t('legend.milestone') },
          ...(showEvents ? [{ mark: <span className="h-3 w-4 rounded-sm border border-[var(--color-accent)]/40 bg-[var(--color-accent)]/10" />, text: t('legend.event') }] : []),
        ]}
      />
    </div>
  );
}

const NO_TASKS: TaskDto[] = [];
const NO_EVENTS: ProjectEventDto[] = [];

/** Date in the calendar: only read; time on the first day, cancelled crossed out */
function EventChip({ event: e, day, onOpen }: { event: ProjectEventDto; day: string; onOpen: (id: string) => void }) {
  const cancelled = e.state === 'cancelled';
  const time = !e.allDay && e.startTime && day === e.startDay ? `${e.startTime} ` : '';
  const label = `${t('cal.event')}: ${time}${e.title}${cancelled ? ` (${t('cal.eventCancelled')})` : ''}`;
  return (
    <button type="button" onClick={() => onOpen(e.id)} data-cal-event={e.id} aria-label={label} title={label} className={`flex min-h-8 w-full min-w-0 items-center gap-1 rounded-md border border-[var(--color-accent)]/40 bg-[var(--color-accent)]/10 px-2 text-left text-xs ${cancelled ? 'text-zinc-400 line-through' : ''}`}>
      <CalendarClock className="size-3 shrink-0" aria-hidden />
      <span className="truncate">
        {time && <span className="tabular-nums">{time}</span>}
        {e.title}
      </span>
    </button>
  );
}
type Actions = { current: { onOpen: (id: string) => void; move: (t: TaskDto, day: string | null) => void; shift: (t: TaskDto, days: number) => void; edit: boolean } };

/** ADR 0248: weekends and today tinted in the lively style (CSS) */
const isWeekend = (d: string) => { const w = new Date(`${d}T12:00:00Z`).getUTCDay(); return w === 0 || w === 6; };
const DayCell = memo(function DayCell(p: { day: string; now: string; inMonth: boolean; tasks: TaskDto[]; events: ProjectEventDto[]; onOpenEvent: (id: string) => void; actions: Actions; adding: boolean; onAdd: () => void; onAdded: () => void; projectId: string; listId: string }) {
  const drop = useDroppable({ id: `day:${p.day}`, data: { day: p.day } });
  const [all, setAll] = useState(false);
  const shown = all ? p.tasks : p.tasks.slice(0, 4);
  return (
    <div
      ref={drop.setNodeRef}
      role="gridcell"
      data-cal-day={p.day}
      data-weekend={isWeekend(p.day) || undefined}
      data-today={p.day === p.now || undefined}
      className={`group min-h-28 space-y-1 border-l border-zinc-200 p-1 first:border-l-0 dark:border-zinc-800 ${p.inMonth ? '' : 'bg-zinc-50/60 text-zinc-500 dark:bg-zinc-900/40'} ${drop.isOver ? 'bg-[var(--color-accent)]/10' : ''}`}
    >
      <div className="flex items-center">
        <span className={`grid size-7 place-items-center rounded-full text-xs ${p.day === p.now ? 'bg-[var(--color-accent)] font-semibold text-on-accent' : ''}`}><span aria-hidden>{Number(p.day.slice(8))}</span><span className="sr-only">{dayLabel(p.day, { weekday: 'long', day: 'numeric', month: 'long' })}</span></span>
        <span className="flex-1" />
        {p.actions.current.edit && (
          <button type="button" onClick={p.onAdd} aria-label={t('cal.addOn', { day: dayLabel(p.day, { day: 'numeric', month: 'long' }) })} className="grid size-9 place-items-center rounded text-zinc-400 pointer-fine:size-7 pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 pointer-fine:focus:opacity-100 hover:bg-zinc-100 dark:hover:bg-zinc-800">
            <Plus className="size-3.5" aria-hidden />
          </button>
        )}
      </div>
      {p.events.map((e) => (
        <EventChip key={`e-${e.id}`} event={e} day={p.day} onOpen={p.onOpenEvent} />
      ))}
      {shown.map((x) => (
        <Chip key={x.id} task={x} actions={p.actions} draggable />
      ))}
      {p.tasks.length > 4 && !all && (
        <button type="button" aria-expanded={false} onClick={() => setAll(true)} className="px-1 text-xs text-zinc-500 hover:underline">
          {t('cal.more', { n: p.tasks.length - 4 })}
        </button>
      )}
      {p.adding && <QuickAdd projectId={p.projectId} listId={p.listId} day={p.day} onDone={p.onAdded} />}
    </div>
  );
});

/** Task in the calendar: open by click; menu moves (away without dragging) */
const Chip = memo(function Chip({ task, actions, draggable }: { task: TaskDto; actions: Actions; draggable?: boolean }) {
  const a = actions.current;
  const pending = task.id.startsWith('tmp-');
  const drag = useDraggable({ id: `task:${task.id}`, data: { task }, disabled: !draggable || !a.edit || pending });
  const [picking, setPicking] = useState(false);
  const done = !!task.completedAt;
  const q = quickDays(today());
  // AF19: same result by keyboard – Alt+arrow left/right one day, Alt+arrow up/down one week
  const onKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!e.altKey || !a.edit || pending || !task.dueDate) return;
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (!step) return;
    e.preventDefault();
    a.shift(task, step);
  };
  return (
    <div ref={drag.setNodeRef} {...drag.listeners} {...drag.attributes} role={undefined} tabIndex={-1} data-dragging={drag.isDragging || undefined} className={`flex items-center rounded-md bg-zinc-100 text-xs dark:bg-zinc-800 ${drag.isDragging ? 'opacity-40 outline-1 outline-dashed outline-zinc-400' : ''}`}>
      <button type="button" onClick={() => a.onOpen(task.id)} onKeyDown={onKey} disabled={pending} className={`min-h-8 min-w-0 flex-1 truncate px-2 text-left ${done ? 'text-zinc-400 line-through' : ''} ${pending ? 'opacity-60' : ''}`} title={task.title}>
        <MilestoneMark on={task.milestone} />
        {task.title}
      </button>
      {a.edit && !pending && (
        <Menu small label={t('cal.menu', { title: task.title })} trigger={<MoreHorizontal className="size-3.5" aria-hidden />}>
          {() => (
            <>
              <MenuItem onSelect={() => a.onOpen(task.id)}>{t('task.open')}</MenuItem>
              <MenuSeparator />
              <MenuItem onSelect={() => a.move(task, q.today)}>{t('due.quickToday')}</MenuItem>
              <MenuItem onSelect={() => a.move(task, q.tomorrow)}>{t('due.quickTomorrow')}</MenuItem>
              {task.dueDate && <MenuItem onSelect={() => a.move(task, addDays(task.dueDate!, 1))}>{t('cal.plusDay')}</MenuItem>}
              {task.dueDate && <MenuItem onSelect={() => a.move(task, addDays(task.dueDate!, 7))}>{t('cal.plusWeek')}</MenuItem>}
              <MenuItem onSelect={() => setTimeout(() => setPicking(true), 0)}>{t('cal.pick')}</MenuItem>
              <MenuSeparator />
              <MenuItem onSelect={() => a.move(task, null)}>{t('due.clear')}</MenuItem>
            </>
          )}
        </Menu>
      )}
      {picking && (
        <Sheet open onClose={() => setPicking(false)} title={t('cal.pickTitle', { title: task.title })}>
          <input
            type="date"
            autoFocus
            min="1900-01-01"
            max="2999-12-31"
            defaultValue={task.dueDate ?? ''}
            aria-label={t('task.dueDate')}
            onChange={(e) => {
              const v = e.target.value;
              if (!/^(19|2\d)\d{2}-\d{2}-\d{2}$/.test(v)) return;
              a.move(task, v);
              setPicking(false);
            }}
            className="min-h-11 w-full rounded-lg border border-zinc-300 bg-white px-3 text-sm dark:border-zinc-700 dark:bg-zinc-900"
          />
        </Sheet>
      )}
    </div>
  );
});

/** AF19: Create in a day – the day is visible; Esc breaks off and does not put on anything */
function QuickAdd({ projectId, listId, day, onDone }: { projectId: string; listId: string; day: string; onDone: () => void }) {
  const [v, setV] = useState('');
  const cancelled = useRef(false);
  const submit = () => {
    if (!cancelled.current && v.trim()) void createTask(projectId, listId, v.trim(), { dueDate: day }).catch(() => {});
    setV('');
    onDone();
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') submit();
    if (e.key === 'Escape') {
      cancelled.current = true;
      onDone();
    }
  };
  const label = dayLabel(day, { weekday: 'short', day: 'numeric', month: 'short' });
  return (
    <div className="space-y-0.5">
      <span className="block px-0.5 text-[11px] font-medium text-[var(--color-accent-text)]">{t('cal.newOn', { day: label })}</span>
      <Input autoFocus value={v} onChange={(e) => setV(e.target.value)} onKeyDown={onKey} onBlur={submit} maxLength={500} aria-label={t('cal.newTitle', { day: dayLabel(day, { day: 'numeric', month: 'long' }) })} placeholder={t('cal.newPlaceholder')} className="min-h-9 w-full text-xs" />
    </div>
  );
}

/** Calendar subscription: secret address for calendar apps (only visible once), renew, terminate */
function FeedSheet({ projectId, open, onClose }: { projectId: string; open: boolean; onClose: () => void }) {
  const feed = useCalendarFeed(projectId, open);
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = ['p', projectId, 'calendar-feed'];
  const fail = (e: unknown) => toast((e as Error).message, { kind: 'error' });
  async function create() {
    setBusy(true);
    try {
      const r = await api.post<{ url?: string }>(`/api/projects/${projectId}/calendar-feed`, { opId: newOpId() });
      setUrl(r.url ?? null);
      await queryClient.invalidateQueries({ queryKey: key });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }
  async function revoke() {
    try {
      await api.del(`/api/projects/${projectId}/calendar-feed`, { opId: newOpId() });
      setUrl(null);
      await queryClient.invalidateQueries({ queryKey: key });
    } catch (e) {
      fail(e);
    }
  }
  const active = feed.data?.active;
  const snap = useProjectSnapshot(projectId, open);
  return (
    <Sheet open={open} onClose={() => (setUrl(null), onClose())} title={t('cal.feedTitle')}>
      <div className="space-y-4">
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('cal.feedHint')}</p>
        {url && (
          <Notice kind="success">
            <span className="block">{t('cal.feedOnce')}</span>
            <code className="mt-1 block text-xs break-all">{url}</code>
            <Button variant="ghost" className="mt-1" onClick={() => void copyText(url).then((ok) => { if (ok) toast(t('ws.copied')); })}>
              {t('ws.copy')}
            </Button>
          </Notice>
        )}
        {active && !url && <p className="text-sm">{t('cal.feedActive')}</p>}
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" busy={busy} onClick={() => void create()}>
            {active ? t('cal.feedRenew') : t('cal.feedCreate')}
          </Button>
          {active && (
            <Button variant="ghost" onClick={() => void revoke()}>
              {t('cal.feedRevoke')}
            </Button>
          )}
        </div>
        {open && <CalDavProjectToggle projectId={projectId} workspaceId={snap.data?.project.workspaceId} />}
      </div>
    </Sheet>
  );
}
