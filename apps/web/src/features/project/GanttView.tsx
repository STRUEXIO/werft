import '../../i18n/deLazy.js';
import { useContext } from 'react';
import { useExportSource } from '../../platform/viewExport.js';
import { AreaOriginContext } from '../areas/areaOrigin.js';
import { useProjectSnapshot } from '../../platform/queries.js';
import { Legend, ToolHeader } from '../../ui/Tool.js';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { ChevronLeft, ChevronRight, CornerLeftUp, Diamond, Hourglass } from 'lucide-react';
import { addDays, daysBetween, weekday } from '@werft/domain';
import type { TaskDto, TaskListDto } from '@werft/contracts';
import { t, today } from '../../i18n/index.js';
import { applyOverlays, useOutboxEntries } from '../../platform/outbox.js';
import { useCalendar, useTaskTable } from '../../platform/queries.js';
import { useRights } from '../../platform/rights.js';
import { outbox } from '../../platform/sync.js';
import { taskKey } from '../../platform/taskKeys.js';
import { Button } from '../../ui/ui.js';
import { listName } from './structureActions.js';
import { changeTask } from './taskUndo.js';
import { arrowsOf, barDays, conflictsOf, ganttWindow, outsideDeps, relatedOf, shifted, spanOf, type Conflicts, type GanttWindow } from './gantt.js';
import { touchOnly } from '../../platform/pointer.js';

/**
 * Zeitachse im Projekt (P26): Balken von Beginn bis Termin, Meilensteine als Raute, Abhängigkeiten als Linien, heute als
 * Linie. Verschieben per Ziehen (Maus) oder Tastatur (Pfeile auf dem Balken); am Handy drei Wochen. Ohne Ziehen geht
 * alles auch über die Details (Klick auf den Balken).
 */
const ROW = 40;
const short = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.`;

function isoWeek(day: string): number {
  // Donnerstag derselben Woche bestimmt das Jahr
  const thu = addDays(day, 3 - ((weekday(day) + 6) % 7));
  const jan4 = `${thu.slice(0, 4)}-01-04`;
  const mon1 = addDays(jan4, -((weekday(jan4) + 6) % 7));
  return Math.floor(daysBetween(mon1, thu) / 7) + 1;
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

function useNarrow() {
  const q = '(max-width: 639px)';
  const [n, setN] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const on = () => setN(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return n;
}

export function GanttView({ projectId, lists, listFilter, onOpen, projectKey }: { projectId: string; lists: TaskListDto[]; listFilter: string[] | null; onOpen: (id: string) => void; projectKey: string }) {
  const rights = useRights();
  const narrow = useNarrow();
  const [offset, setOffset] = useState(0);
  const now = today();
  const w = useMemo(() => ganttWindow(now, narrow ? 3 : 8, offset + (narrow ? 1 : 0)), [now, narrow, offset]);
  const q = useCalendar(projectId, w.from, w.to, listFilter ? listFilter.join(',') || '00000000-0000-0000-0000-000000000000' : '', true, true);
  const pending = useOutboxEntries(outbox, projectId);
  const items = useMemo(() => applyOverlays(q.data?.items ?? [], pending.filter((e) => e.overlay?.type === 'patch' || e.overlay?.type === 'remove')).filter((x) => spanOf(x)), [q.data, pending]);
  // Reihenfolge: nach Liste (wenn mehrere), dann Beginn
  const listOrder = useMemo(() => new Map(lists.map((l, i) => [l.id, i])), [lists]);
  const rows = useMemo(
    () =>
      [...items].sort(
        (a, b) => (listOrder.get(a.listId) ?? 0) - (listOrder.get(b.listId) ?? 0) || spanOf(a)!.start.localeCompare(spanOf(b)!.start) || a.number - b.number,
      ),
    [items, listOrder],
  );
  const [trackRef, width] = useWidth<HTMLDivElement>();
  const dayW = width / w.days;
  // AF20: Vorschau beim Ziehen – Pfeile und Konflikte mit den neuen Daten, Vorgänger und Nachfolger hervorgehoben
  const [preview, setPreview] = useState<{ id: string; startDate: string | null; dueDate: string | null } | null>(null);
  const planned = useMemo(() => (preview ? rows.map((r) => (r.id === preview.id ? { ...r, startDate: preview.startDate, dueDate: preview.dueDate } : r)) : rows), [rows, preview]);
  const arrows = useMemo(() => arrowsOf(planned), [planned]);
  const related = useMemo(() => (preview ? relatedOf(preview.id, rows) : NO_IDS), [preview, rows]);
  const previewInfo = useMemo(() => {
    if (!preview) return null;
    const task = planned.find((r) => r.id === preview.id);
    const span = task && spanOf(task);
    return task && span ? { task, span, conflicts: conflictsOf(task, span, planned) } : null;
  }, [preview, planned]);
  const conflictsFor = useCallback((task: TaskDto, next: { startDate: string | null; dueDate: string | null }) => {
    const span = spanOf(next);
    return span ? conflictsOf(task, span, rows) : { before: [], after: [] };
  }, [rows]);
  const outside = useMemo(() => outsideDeps(rows), [rows]);
  const index = useMemo(() => new Map(rows.map((r, i) => [r.id, i])), [rows]);
  const step = narrow ? 1 : 4;
  const todayX = daysBetween(w.from, now);
  const weeks = useMemo(() => Array.from({ length: w.days / 7 }, (_, i) => addDays(w.from, i * 7)), [w]);
  const showLists = lists.length > 1;
  // 0.201.0: „Ansicht exportieren“ – Aufgaben des sichtbaren Zeitraums in der Reihenfolge der Zeitachse
  const snapX = useProjectSnapshot(projectId);
  const areaCtx = useContext(AreaOriginContext);
  useExportSource(async () => {
    const m = await import('../export/taskExport.js');
    const sd = snapX.data!;
    const ctx = { projectKey, statuses: sd.statuses, members: sd.members, labels: sd.labels, lists: sd.lists, sections: sd.sections, fields: sd.fields };
    const keys = ['key', 'title', ...(showLists ? ['list'] : []), 'start', 'due', 'status', 'assignees'];
    const scope = [areaCtx ? m.areaScopeText(areaCtx.areas, areaCtx.selected) : null, t('export.scopeView', { name: t('view.timeline') }), t('export.scopePeriod', { from: m.day(w.from), until: m.day(w.to) })].filter((x): x is string => !!x);
    return { title: t('tools.tasks'), scope, columns: keys.map((k) => m.taskColumn(k, ctx)), groups: [{ rows: rows.map((x) => keys.map((k) => m.taskCell(x, k, ctx))) }], file: `${t('tools.tasks')} ${t('view.timeline')}` };
  });

  return (
    <section aria-label={t('view.timeline')} className="space-y-3">
      <ToolHeader
        data-gantt-header=""
        filters={
          <div className="flex items-center gap-1" role="group" aria-label={t('cal.period')}>
            <Button variant="ghost" onClick={() => setOffset((o) => o - step)} aria-label={t('gantt.earlier')}>
              <ChevronLeft className="size-4" aria-hidden />
            </Button>
            <Button variant="ghost" onClick={() => setOffset(0)} disabled={offset === 0}>
              {t('gantt.today')}
            </Button>
            <Button variant="ghost" onClick={() => setOffset((o) => o + step)} aria-label={t('gantt.later')}>
              <ChevronRight className="size-4" aria-hidden />
            </Button>
            <span className="text-sm text-zinc-500">
              {short(w.from)} – {short(w.to)}
              {w.to.slice(0, 4)}
            </span>
          </div>
        }
      />
      <Legend
        label={t('legend.label')}
        items={[
          { mark: <span className="h-2 w-6 rounded-full bg-[var(--color-accent)]/60" />, text: t('legend.span') },
          { mark: <Diamond className="size-3 fill-[var(--color-accent)] text-[var(--color-accent-text)]" />, text: t('legend.milestone') },
          { mark: <span className="text-sm leading-none">→</span>, text: t('legend.dependency') },
        ]}
      />
      {/* AF20: neue Daten und Folgen während des Verschiebens – in Worten (auch ohne Farbe verständlich) */}
      <p aria-live="polite" data-gantt-preview="" className={`min-h-5 text-sm ${previewInfo ? '' : 'sr-only'}`}>
        {previewInfo && (
          <>
            <span className="font-medium">{t('gantt.preview', { title: previewInfo.task.title, from: short(previewInfo.span.start), to: short(previewInfo.span.end) })}</span>
            {describeConflicts(previewInfo.conflicts) && <span className="ml-2 font-medium text-red-700 dark:text-red-400">⚠ {describeConflicts(previewInfo.conflicts)}</span>}
          </>
        )}
      </p>
      <div className="overflow-hidden rounded-2xl border border-zinc-200 dark:border-zinc-800">
        <div className="flex border-b border-zinc-200 text-xs text-zinc-500 dark:border-zinc-800">
          <div className="w-32 shrink-0 sm:w-56" />
          <div className="relative h-8 min-w-0 flex-1">
            {weeks.map((d, i) => (
              <span key={d} className="absolute top-0 h-full truncate border-l border-zinc-200 pt-2 pl-1 dark:border-zinc-800" style={{ left: `${((i * 7) / w.days) * 100}%`, width: `${(7 / w.days) * 100}%` }}>
                {narrow ? short(d) : `${t('gantt.week', { n: isoWeek(d) })} · ${short(d)}`}
              </span>
            ))}
          </div>
        </div>
        <div className="flex">
          {/* Namen links */}
          <ul className="w-32 shrink-0 sm:w-56">
            {rows.map((r) => (
              <li key={r.id} className="flex items-center gap-2 border-b border-zinc-100 px-2 text-sm dark:border-zinc-900" style={{ height: ROW }}>
                <span className="hidden shrink-0 font-mono sm:inline text-[11px] text-zinc-500">{taskKey(projectKey, r.number)}</span>
                <button type="button" onClick={() => onOpen(r.id)} className={`h-full min-w-0 flex-1 truncate text-left hover:underline ${r.completedAt ? 'text-zinc-400 line-through' : ''}`}>
                  {r.title}
                </button>
                {outside.has(r.id) && (
                  <button
                    type="button"
                    onClick={() => onOpen(outside.get(r.id)![0]!)}
                    aria-label={t('gantt.outsideDep', { n: outside.get(r.id)!.length })}
                    title={t('gantt.outsideDep', { n: outside.get(r.id)!.length })}
                    className="grid size-7 shrink-0 place-items-center rounded-md text-amber-700 hover:bg-amber-50 dark:text-amber-400 dark:hover:bg-amber-950"
                  >
                    <CornerLeftUp className="size-3.5" aria-hidden />
                  </button>
                )}
                {showLists && !narrow && <span className="max-w-20 shrink-0 truncate text-[11px] text-zinc-400">{lists.find((l) => l.id === r.listId) ? listName(lists.find((l) => l.id === r.listId)!) : ''}</span>}
              </li>
            ))}
          </ul>
          {/* Spur rechts */}
          <div ref={trackRef} className="relative min-w-0 flex-1" style={{ height: rows.length * ROW }}>
            {Array.from({ length: w.days }, (_, i) => {
              const d = addDays(w.from, i);
              const we = weekday(d) === 0 || weekday(d) === 6;
              return we || weekday(d) === 1 ? (
                <span key={d} aria-hidden className={`absolute inset-y-0 ${we ? 'bg-zinc-50 dark:bg-zinc-900/60' : ''} ${weekday(d) === 1 ? 'border-l border-zinc-100 dark:border-zinc-900' : ''}`} style={{ left: i * dayW, width: dayW }} />
              ) : null;
            })}
            {todayX >= 0 && todayX < w.days && <span aria-hidden className="absolute inset-y-0 z-10 w-px bg-[var(--color-accent)]" style={{ left: (todayX + 0.5) * dayW }} />}
            {width > 0 && (
              <svg aria-hidden className="pointer-events-none absolute inset-0 z-10" width={width} height={rows.length * ROW}>
                {arrows.map((a) => {
                  const from = rows[index.get(a.from)!]!;
                  const to = rows[index.get(a.to)!]!;
                  const fs = spanOf(from)!;
                  const ts = spanOf(to)!;
                  const x1 = (daysBetween(w.from, fs.end) + 1) * dayW;
                  const x2 = daysBetween(w.from, ts.start) * dayW;
                  const y1 = index.get(a.from)! * ROW + ROW / 2;
                  const y2 = index.get(a.to)! * ROW + ROW / 2;
                  const mid = Math.max(x1 + 6, Math.min(x2 - 6, x1 + 12));
                  const hot = !!preview && (a.from === preview.id || a.to === preview.id);
                  const color = a.conflict ? '#dc2626' : hot ? 'var(--color-accent)' : '#a1a1aa';
                  return (
                    <g key={`${a.from}-${a.to}`} data-arrow-conflict={a.conflict || undefined}>
                      {/* Konflikt auch ohne Farbe erkennbar: gestrichelt */}
                      <path d={`M ${x1} ${y1} H ${mid} V ${y2} H ${x2}`} fill="none" stroke={color} strokeWidth={a.conflict || hot ? 2.5 : 1.5} strokeDasharray={a.conflict ? '4 3' : undefined} />
                      <path d={`M ${x2 - 5} ${y2 - 4} L ${x2} ${y2} L ${x2 - 5} ${y2 + 4}`} fill="none" stroke={color} strokeWidth={1.5} />
                    </g>
                  );
                })}
              </svg>
            )}
            {width > 0 &&
              rows.map((r, i) => <Bar key={r.id} task={r} top={i * ROW} w={w} dayW={dayW} now={now} edit={rights.edit} onOpen={onOpen} projectKey={projectKey} related={related.has(r.id)} onPreview={setPreview} conflictsFor={conflictsFor} />)}
          </div>
        </div>
        {!q.isPending && rows.length === 0 && <p className="p-6 text-center text-sm text-zinc-500">{t('gantt.empty')}</p>}
      </div>
      {rights.edit && rows.length > 0 && <p className="text-xs text-zinc-500">{touchOnly() ? t('gantt.hintTouch') : t('gantt.hint')}</p>}
      <Unplanned projectId={projectId} listFilter={listFilter} projectKey={projectKey} onOpen={onOpen} />
    </section>
  );
}

/**
 * Audit F05: Was weder Beginn noch Termin hat, fehlt nicht still – eingeklappt „Noch nicht eingeplant (n)“, offene
 * Hauptaufgaben im selben Listen-/Bereichsfilter. Einplanen über die Details (Beginn, Termin).
 */
function Unplanned({ projectId, listFilter, projectKey, onOpen }: { projectId: string; listFilter: string[] | null; projectKey: string; onOpen: (id: string) => void }) {
  const lists = listFilter ? `&lists=${listFilter.join(',') || '00000000-0000-0000-0000-000000000000'}` : '';
  const q = useTaskTable(projectId, `state=open&unplanned=1&sort=position${lists}`);
  const total = q.data?.pages[0]?.total ?? 0;
  const items = useMemo(() => q.data?.pages.flatMap((p) => p.items) ?? [], [q.data]);
  if (!total) return null;
  return (
    <details className="rounded-2xl border border-zinc-200 dark:border-zinc-800">
      <summary className="flex min-h-11 cursor-pointer items-center px-4 text-sm font-medium">{t('gantt.unplanned', { n: total })}</summary>
      <p className="px-4 pb-2 text-xs text-zinc-500">{t('gantt.unplannedHint')}</p>
      <ul className="border-t border-zinc-100 dark:border-zinc-900">
        {items.map((x) => (
          <li key={x.id} className="flex items-center gap-2 border-b border-zinc-100 px-4 last:border-b-0 dark:border-zinc-900">
            <span className="hidden shrink-0 font-mono sm:inline text-[11px] text-zinc-500">{taskKey(projectKey, x.number)}</span>
            <button type="button" onClick={() => onOpen(x.id)} className="min-h-10 min-w-0 flex-1 truncate text-left text-sm hover:underline">
              {x.title}
            </button>
            {x.blockers > 0 && <Hourglass className="size-3.5 shrink-0 text-amber-700 dark:text-amber-400" aria-label={t('deps.waiting', { n: x.blockers })} />}
          </li>
        ))}
      </ul>
      {q.hasNextPage && (
        <div className="p-2">
          <Button variant="ghost" onClick={() => void q.fetchNextPage()} busy={q.isFetchingNextPage}>
            {t('task.more')}
          </Button>
        </div>
      )}
    </details>
  );
}

const NO_IDS = new Set<string>();

/** „Beginnt vor dem Ende von „A“. „B“ beginnt, bevor diese Aufgabe fertig ist.“ – leer ohne Konflikt */
function describeConflicts(c: Conflicts): string {
  const parts: string[] = [];
  if (c.before.length) parts.push(t('gantt.conflictBefore', { titles: c.before.map((x) => `„${x.title}“`).join(', ') }));
  if (c.after.length) parts.push(t('gantt.conflictAfter', { titles: c.after.map((x) => `„${x.title}“`).join(', ') }));
  return parts.join(' ');
}

const Bar = memo(function Bar({
  task,
  top,
  w,
  dayW,
  now,
  edit,
  onOpen,
  projectKey,
  related,
  onPreview,
  conflictsFor,
}: {
  task: TaskDto;
  top: number;
  w: GanttWindow;
  dayW: number;
  now: string;
  edit: boolean;
  onOpen: (id: string) => void;
  projectKey: string;
  related: boolean;
  onPreview: (p: { id: string; startDate: string | null; dueDate: string | null } | null) => void;
  conflictsFor: (task: TaskDto, next: { startDate: string | null; dueDate: string | null }) => Conflicts;
}) {
  const span = spanOf(task)!;
  const pos = barDays(w, span);
  const [drag, setDrag] = useState<{ mode: 'move' | 'end'; x0: number; days: number } | null>(null);
  const moved = useRef(false);
  // Esc bricht das Ziehen ab – nichts wird geändert
  useEffect(() => {
    if (!drag) return;
    const onEsc = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      moved.current = true;
      setDrag(null);
      onPreview(null);
    };
    window.addEventListener('keydown', onEsc, true);
    return () => window.removeEventListener('keydown', onEsc, true);
  }, [drag, onPreview]);
  if (!pos) return null;
  const ownConflict = describeConflicts(conflictsFor(task, task));
  const done = !!task.completedAt;
  const late = !done && !!task.dueDate && task.dueDate < now;
  const blocked = !done && task.blockers > 0;
  const state = done ? t('gantt.stateDone') : late ? t('gantt.stateLate') : blocked ? t('gantt.stateBlocked') : '';
  const label = t('gantt.bar', { key: taskKey(projectKey, task.number), title: task.title, from: short(span.start), to: short(span.end), state }) + (ownConflict ? `. ${ownConflict}` : '');
  const apply = (days: number, mode: 'move' | 'end') => {
    if (!days || !edit) return;
    const next = shifted(task, days, mode);
    // Eine Rückmeldung mit den neuen Daten und erkennbaren Konflikten; Nachfolger werden nicht nachgezogen
    const conflict = describeConflicts(conflictsFor(task, next));
    const text = t('gantt.moved', { title: task.title, from: short(next.startDate ?? next.dueDate!), to: short(next.dueDate ?? next.startDate!) }) + (conflict ? ` ${conflict}` : '');
    void changeTask(task, next, next, undefined, text).catch(() => {});
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    apply((e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 7 : 1), e.altKey ? 'end' : 'move');
  };
  const start = (mode: 'move' | 'end') => (e: ReactPointerEvent) => {
    // Ziehen nur mit der Maus – am Handy scrollt der Finger (Weg ohne Ziehen: Tastatur, Details)
    if (!edit || e.pointerType !== 'mouse' || e.button !== 0) return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    moved.current = false;
    setDrag({ mode, x0: e.clientX, days: 0 });
  };
  const onMove = (e: ReactPointerEvent) => {
    if (!drag) return;
    const days = Math.round((e.clientX - drag.x0) / dayW);
    if (days !== drag.days) {
      moved.current = true;
      setDrag({ ...drag, days });
      onPreview(days ? { id: task.id, ...shifted(task, days, drag.mode) } : null);
    }
  };
  const onUp = () => {
    if (!drag) return;
    apply(drag.days, drag.mode);
    setDrag(null);
    onPreview(null);
  };
  const cancel = () => {
    setDrag(null);
    onPreview(null);
  };
  const dx = drag?.mode === 'move' ? drag.days * dayW : 0;
  const dw = drag?.mode === 'end' ? drag.days * dayW : 0;
  const milestone = task.milestone && task.dueDate;
  const color = done ? 'bg-zinc-300 dark:bg-zinc-700' : late ? 'bg-red-500' : 'bg-[var(--color-accent)]';
  return (
    <div className={`absolute z-20 ${related ? 'rounded-md ring-2 ring-[var(--color-accent)] ring-offset-1' : ''}`} data-related={related || undefined} style={{ top: top + 8, left: pos.left * dayW + dx, width: Math.max(pos.width * dayW + dw, milestone ? 0 : 6), height: ROW - 16 }}>
      {milestone && pos.width === 1 && !task.startDate ? (
        <button
          type="button"
          aria-label={`${t('gantt.milestone')}: ${label}`}
          title={label}
          onClick={() => !moved.current && onOpen(task.id)}
          onKeyDown={onKey}
          onPointerDown={start('move')}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={cancel}
          className="absolute top-1/2 left-1/2 grid size-7 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-md focus-visible:outline-2"
          style={{ left: dayW / 2 }}
        >
          <Diamond className={`size-4 ${done ? 'fill-zinc-400 text-zinc-400' : late ? 'fill-red-500 text-red-600' : 'fill-[var(--color-accent)] text-[var(--color-accent-text)]'}`} aria-hidden />
        </button>
      ) : (
        <button
          type="button"
          aria-label={label}
          title={label}
          onClick={() => !moved.current && onOpen(task.id)}
          onKeyDown={onKey}
          onPointerDown={start('move')}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={cancel}
          className={`relative flex h-full w-full items-center overflow-hidden px-2 text-left text-[11px] text-white focus-visible:outline-2 focus-visible:outline-offset-2 ${color} ${pos.clipStart ? '' : 'rounded-l-md'} ${pos.clipEnd ? '' : 'rounded-r-md'} ${blocked ? 'opacity-70' : ''} ${edit ? 'cursor-grab active:cursor-grabbing' : ''}`}
        >
          {blocked && <Hourglass className="mr-1 size-3 shrink-0" aria-hidden />}
          <span className="truncate">{pos.width * dayW > 60 ? task.title : ''}</span>
          {edit && !pos.clipEnd && <span aria-hidden onPointerDown={start('end')} className="absolute inset-y-0 right-0 w-2 cursor-ew-resize" />}
        </button>
      )}
    </div>
  );
});
