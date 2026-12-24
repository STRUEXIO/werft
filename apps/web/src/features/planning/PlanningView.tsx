import { useEffect, useRef, useState, type ReactNode, type FormEvent } from 'react';
import { onlineUrl } from '@werft/domain';
import { OnlineJoin } from '../schedule/OnlineJoin.js';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  planAddDays,
  planLocal,
  planMidnight,
  planZonedTimes,
  planItemInterval,
  type PlanTimeline,
  type PlanBlock,
  type PlanCandidate,
  type PlanItem,
  type PlanPrefs,
  type PlanSource,
} from '@werft/domain';
import {
  api,
  newOpId,
  newUuid,
  usePlannerUser,
  plannerWrite,
  plannerError,
  usePlannerDrafts,
  removePlannerDraft,
} from './bridge.js';
import { p } from './labels.js';
import './planning.css';
import { TaskPicker } from './TaskPicker';
import { gridTime, GRID_STEP } from './selection';
import { CalendarOAuthForm } from './CalendarOAuthForm.js';
import { locale } from '../../i18n/index.js';
const ROOT = '/api/me/planning';
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const dateLabel = (day: string) =>
  new Date(day + 'T12:00:00Z').toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short' });
const isTaskDate = (_i: PlanItem) => false;
const itemTitle = (i: PlanItem) => i.title;
const at = (iso: string, z: string) => planLocal(iso, z).time;
const timeLabel = (i: PlanItem, z: string) => !i.start ? p('allDay') :
  i.start === i.end ? `${at(i.start, z)} · ${p('pointInTime')}` :
  `${at(i.start, z)} – ${i.end ? at(i.end, z) : '?'}`;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const weekdays = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
type Editor = { recoveryId?: string; block?: PlanBlock; task?: PlanCandidate; start?: string; end?: string };
type Preview = {
  conflicts: { id: string; title: string; start: string | null; end: string | null }[];
  incomplete: boolean;
  confirmation: string;
};

function Dialog({
  title,
  onClose,
  children,
  embedded = false,
  className = '',
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  embedded?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const inlineRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!embedded) return;
    const node = inlineRef.current;
    node?.addEventListener('kaba-escape', onClose);
    return () => node?.removeEventListener('kaba-escape', onClose);
  }, [embedded, onClose]);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    if (embedded) inlineRef.current?.querySelector<HTMLInputElement>('input')?.focus();
    else ref.current?.showModal();
    return () => previous?.focus();
  }, [embedded]);
  if (embedded) return <div ref={inlineRef} className="plan-dialog plan-embedded" data-keep-escape>
    <header><strong>{title}</strong><button type="button" onClick={onClose} aria-label={p('close')}>×</button></header>
    {children}
  </div>;
  return (
    <dialog
      ref={ref}
      className={`plan-dialog ${className}`}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <header>
        <h2>{title}</h2>
        <button type="button" onClick={onClose} aria-label={p('close')}>
          ×
        </button>
      </header>
      {children}
    </dialog>
  );
}
export default function PlanningView() {
  const userId = usePlannerUser(),
    cache = useQueryClient(),
    drafts = usePlannerDrafts();
  const [day, setDay] = useState(() => planLocal(Date.now(), zone()).day);
  const [view, setView] = useState<'day' | 'week' | 'workweek' | 'list'>('day');
  const [settings, setSettings] = useState<'work' | 'calendars' | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [detail, setDetail] = useState<PlanItem | null>(null);
  const [online, setOnline] = useState(navigator.onLine);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
      clearInterval(timer);
    };
  }, []);
  const count = view === 'week' ? 7 : view === 'workweek' ? 5 : 1;
  const monday = planAddDays(day, -((new Date(day + 'T12:00Z').getUTCDay() + 6) % 7));
  const from = count > 1 ? monday : day,
    to = planAddDays(from, count);
  const query = useQuery({
    queryKey: ['planning', userId, from, to],
    queryFn: () => api.get<PlanTimeline>(`${ROOT}?${new URLSearchParams({ from, to, zone: zone() })}`),
    enabled: !!userId,
    refetchInterval: 30000,
    refetchOnWindowFocus: true,
    gcTime: 0,
    staleTime: 0,
  });
  const data = query.data;
  const reload = () => void cache.invalidateQueries({ queryKey: ['planning', userId] });
  useEffect(() => {
    if (userId && online) void api.post(ROOT + '/sync', { from, to, zone: zone() }).catch(() => {});
  }, [userId, online, from, to]);
  const z = data?.zone ?? zone();
  const add = (task?: PlanCandidate, start?: string, end?: string) =>
    setEditor({ task, start: start ?? planZonedTimes(day, '09:00', z)[0], end });
  return (
    <section className="planner" aria-label={p('title')}>
      <header className="plan-heading">
        <div>
          <h2>{p('title')}</h2>
          <p>{p('intro')}</p>
        </div>
        <div className="plan-actions">
          <button onClick={() => setSettings('calendars')}>
            {p('calendars')} {data?.connections.length ? `(${data.connections.length})` : ''}
          </button>
          <button onClick={() => setSettings('work')}>{p('working')}</button>
          <button className="plan-primary" disabled={!data} onClick={() => add()}>
            + {p('add')}
          </button>
        </div>
      </header>
      <nav className="plan-toolbar" aria-label={p('dateRange')}>
        <div className="plan-actions">
          <button aria-label={p('previous')} onClick={() => setDay(planAddDays(day, -count))}>
            ‹
          </button>
          <button onClick={() => setDay(planLocal(Date.now(), z).day)}>{p('today')}</button>
          <button aria-label={p('next')} onClick={() => setDay(planAddDays(day, count))}>
            ›
          </button>
          <input
            aria-label={p('date')}
            type="date"
            value={day}
            min={planAddDays(planLocal(now, z).day, -365)}
            max={planAddDays(planLocal(now, z).day, 365)}
            onChange={(e) => e.target.value && setDay(e.target.value)}
          />
        </div>
        <div className="plan-actions">
          {(['day', 'workweek', 'week', 'list'] as const).map((v) => (
            <button key={v} aria-pressed={view === v} onClick={() => setView(v)}>
              {p(v)}
            </button>
          ))}
        </div>
        <span className="plan-muted">{z}</span>
      </nav>
      {!online && (
        <p role="status" className="plan-warning">
          {p('offline')}
        </p>
      )}
      {query.isError && (
        <p role="alert" className="plan-warning">
          {message(query.error)} <button onClick={() => void query.refetch()}>{p('retry')}</button>
        </p>
      )}
      {!data && !query.isError && <p role="status">{p('loading')}</p>}
      {data && (
        <>
          {!data.prefs.confirmed && (
            <p className="plan-warning">
              <button onClick={() => setSettings('work')}>{p('configure')}</button>
            </p>
          )}
          {!!data.warnings.length && (
            <details className="plan-warning">
              <summary>{p('incomplete')}</summary>
              {data.warnings.map((w) => (
                <p key={w}>{w}</p>
              ))}
            </details>
          )}
          {drafts.length > 0 && (
            <section className="plan-warning" aria-label={p('pending')}>
              <strong>{p('pending')}</strong>
              {drafts.map((row) => (
                <div key={row.id} className="plan-actions">
                  <span>
                    {String(row.body.title || p('task'))} · {row.pending ? p('pending') : row.error}
                  </span>
                  {!row.pending && (
                    <>
                      <button
                        onClick={() => {
                          const value = row.body;
                          const current = data.items.find((i) => i.id === value.id)?.block;
                          setEditor({
                            recoveryId: row.id,
                            block: {
                              id: String(value.id),
                              taskId: value.taskId ? String(value.taskId) : null,
                              title: String(value.title ?? ''),
                              kind: value.kind as PlanBlock['kind'],
                              start: String(value.start),
                              end: String(value.end),
                              zone: String(value.zone),
                              state: value.state as PlanBlock['state'],
                              reason: null,
                              version: current?.version ?? Number(value.expectedVersion),
                            },
                          });
                        }}
                      >
                        {p('edit')}
                      </button>
                      <button onClick={() => removePlannerDraft(row.id)}>{p('clear')}</button>
                    </>
                  )}
                </div>
              ))}
            </section>
          )}
          <p className="plan-muted plan-pointer-hint">{p('timePointerHint')}</p>
          <div className="plan-layout">
            <div className="plan-main">
              {view === 'list' ? (
                <div className="plan-agenda">
                  {data.items
                    .filter((i) => !i.hidden)
                    .sort((a, b) => (a.start ?? a.startDay ?? '').localeCompare(b.start ?? b.startDay ?? ''))
                    .map((i) => (
                      <button
                        key={i.id}
                        className="plan-list-item"
                        onClick={() => (i.block ? setEditor({ block: i.block }) : setDetail(i))}
                        style={{ borderInlineStartColor: i.color }}
                      >
                        <span>{i.start ? timeLabel(i, z) : p('allDay')}</span>
                        <strong>{i.title}</strong>
                        <small>{i.context}</small>
                      </button>
                    ))}
                  {!data.items.some((i) => !i.hidden) && <p>{p('empty')}</p>}
                </div>
              ) : (
                <Timeline
                  data={data}
                  online={online && !query.isError}
                  now={now}
                  onEdit={setEditor}
                  onDetail={setDetail}
                />
              )}
            </div>
          </div>
          <p className="plan-muted">
            {p('ownOnly')} · {p('notTaskDone')}
          </p>
          {settings === 'work' && (
            <WorkSettings prefs={data.prefs} onClose={() => setSettings(null)} onSaved={reload} />
          )}
          {settings === 'calendars' && (
            <CalendarSettings data={data} onClose={() => setSettings(null)} onSaved={reload} />
          )}
          {editor && (
            <BlockEditor
              key={editor.block?.id ?? editor.start ?? 'new'}
              data={data}
              initial={editor}
              day={day}
              onClose={() => setEditor(null)}
              onSaved={reload}
            />
          )}
          {detail && (
            <Dialog title={detail.title} onClose={() => setDetail(null)}>
              <div className="plan-form">
                <p>
                  {p('external')} · {p('readOnly')}
                </p>
                <p>
                  {detail.start
                    ? `${dateLabel(planLocal(detail.start, z).day)} · ${timeLabel(detail, z)}`
                    : p('allDay')}
                </p>
                <p>{detail.context}</p>
                {detail.location && (onlineUrl(detail.location) ? (
                  // ADR 0231: a participation link as a button instead of a long address
                  <OnlineJoin url={detail.location} />
                ) : (
                  <p>
                    {p('location')}: {detail.location}
                  </p>
                ))}
                {detail.href && (
                  <a href={detail.href} target="_blank" rel="noopener noreferrer">
                    {p('openExternal')}
                  </a>
                )}
              </div>
            </Dialog>
          )}
        </>
      )}
    </section>
  );
}

function Timeline({
  data,
  online,
  now,
  onEdit,
  onDetail,
}: {
  data: PlanTimeline;
  online: boolean;
  now: number;
  onEdit: (e: Editor) => void;
  onDetail: (i: PlanItem) => void;
}) {
  const scroll = useRef<HTMLDivElement>(null), marker = useRef<HTMLDivElement>(null);
  const pointer = useRef('mouse');
  const [selection, setSelection] = useState<{ day: string; time: number; mode: 'hover' | 'touch' | 'keyboard' | 'fixed' } | null>(null);
  useEffect(() => setSelection(null), [data.from, data.to, data.zone]);
  useEffect(() => {
    if (selection?.mode !== 'keyboard' || !marker.current || !scroll.current) return;
    const frame = scroll.current, bounds = frame.getBoundingClientRect();
    const head = frame.querySelector('.plan-dayheads')?.getBoundingClientRect().height ?? 0;
    const y = marker.current.getBoundingClientRect().top;
    if (y < bounds.top + head + 36) frame.scrollTop += y - (bounds.top + head + 36);
    else if (y > bounds.bottom - 70) frame.scrollTop += y - (bounds.bottom - 70);
  }, [selection]);
  const openAt = (day: string, time: number) => {
    setSelection({ day, time, mode: 'fixed' });
    onEdit({ start: new Date(time).toISOString() });
  };
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 7 * 64;
  }, [data.from]);
  const z = data.zone;
  const span = (day: string) => ({
    start: planMidnight(day, z),
    end: planMidnight(planAddDays(day, 1), z),
  });
  const variedClocks = data.days.some(d => span(d.day).end - span(d.day).start !== 86400000);
  const height = (day: string) =>
    ((span(day).end - span(day).start) / 3600000) * 64;
  const top = (value: number, day: string) =>
    ((value - span(day).start) / 3600000) * 64;
  return (
    <div className="plan-calendar" ref={scroll} role="region" aria-label={p('timeGrid')}
      onScroll={() => setSelection(s => s?.mode === 'hover' ? null : s)}>
      <div className="plan-canvas" style={{ minWidth: 48 + data.days.length * 150 }}>
      <div
        className="plan-dayheads"
        style={{
          gridTemplateColumns: `48px repeat(${data.days.length},minmax(150px,1fr))`,
        }}
      >
        <span />
        {data.days.map((d) => (
          <div key={d.day}>
            <strong>{dateLabel(d.day)}</strong>
            <small>
              {d.availability === 'confirmed' && online
                ? `${Math.round(d.freeMinutes)} ${p('minutes')} ${p('free').toLowerCase()}`
                : p('unknown')}
            </small>
            {data.items
              .filter(
                (i) =>
                  !i.hidden &&
                  ((i.startDay && i.startDay <= d.day && i.endDay! > d.day) ||
                    (isTaskDate(i) && i.start && planLocal(i.start, z).day === d.day)),
              )
              .map((i) => (
                <button
                  key={i.id}
                  onClick={() => onDetail(i)}
                  className={`plan-allday ${isTaskDate(i) ? 'plan-task-date' : ''}`}
                  title={isTaskDate(i) ? p('taskDateHint') : undefined}
                  style={{ borderInlineStartColor: i.color }}
                >
                  {isTaskDate(i) && i.start ? `${at(i.start, z)} · ` : ''}{itemTitle(i)}
                </button>
              ))}
          </div>
        ))}
      </div>
        <div
          className="plan-grid"
          style={{
            gridTemplateColumns: `48px repeat(${data.days.length},minmax(150px,1fr))`,
            height: Math.max(...data.days.map((d) => height(d.day))),
          }}
        >
          <div className="plan-hours">{!variedClocks&&Array.from({length:25},(_,n)=><span key={n} style={{top:n*64}}>{String(n%24).padStart(2,'0')}:00</span>)}</div>
          {data.days.map((d) => {
            const bounds = span(d.day);
            const events = data.items
              .filter(
                (i) =>
                  !i.hidden &&
                  !isTaskDate(i) &&
                  i.start &&
                  i.end &&
                  Date.parse(i.start) < bounds.end &&
                  (i.start === i.end ? Date.parse(i.start) >= bounds.start : Date.parse(i.end) > bounds.start),
              )
              .sort((a, b) => Date.parse(a.start!) - Date.parse(b.start!));
            const slots: { item: PlanItem; col: number; columns: number }[] =
              [];
            let group: typeof slots = [];
            let ends: number[] = [];
            let groupEnd = 0;
            const flush = () => {
              for (const s of group) s.columns = ends.length;
              group = [];
              ends = [];
            };
            for (const item of events) {
              const start = Date.parse(item.start!),
                end = Date.parse(item.end!);
              if (start >= groupEnd) flush();
              let col = ends.findIndex((e) => e <= start);
              if (col < 0) col = ends.length;
              ends[col] = end;
              groupEnd = Math.max(groupEnd, end);
              const s = { item, col, columns: 1 };
              slots.push(s);
              group.push(s);
            }
            flush();
            return (
              <div
                key={d.day}
                className="plan-daycolumn"
                style={{ height: height(d.day) }}
                tabIndex={0} role="group" aria-label={`${dateLabel(d.day)} · ${p('plan')}. ${p('timeKeyboardHint')}`}
                onPointerDown={e => { pointer.current = e.pointerType; }}
                onPointerMove={e => {
                  if (e.pointerType === 'touch' || e.buttons) return;
                  if ((e.target as HTMLElement).closest('button, a')) { setSelection(s => s?.mode === 'hover' ? null : s); return; }
                  setSelection({ day: d.day, time: gridTime(d.day, z, e.clientY - e.currentTarget.getBoundingClientRect().top), mode: 'hover' });
                }}
                onPointerLeave={() => setSelection(s => s?.mode === 'hover' ? null : s)}
                onClick={e => {
                  if ((e.target as HTMLElement).closest('button, a')) return;
                  const time = gridTime(d.day, z, e.clientY - e.currentTarget.getBoundingClientRect().top);
                  if (pointer.current === 'touch') setSelection({ day: d.day, time, mode: 'touch' });
                  else openAt(d.day, time);
                }}
                onFocus={e => {
                  if (e.target === e.currentTarget && e.currentTarget.matches(':focus-visible')) {
                    setSelection({ day: d.day, time: Date.parse(planZonedTimes(d.day, '09:00', z)[0]!), mode: 'keyboard' });
                  }
                }}
                onKeyDown={e => {
                  if (e.target !== e.currentTarget || !['ArrowUp','ArrowDown','PageUp','PageDown','Home','End','Enter',' ','Escape'].includes(e.key)) return;
                  e.preventDefault();
                  if (e.key === 'Escape') { setSelection(null); return; }
                  const current = selection?.day === d.day ? selection.time : Date.parse(planZonedTimes(d.day, '09:00', z)[0]!);
                  if (e.key === 'Enter' || e.key === ' ') { openAt(d.day, current); return; }
                  const delta = e.key === 'ArrowUp' ? -GRID_STEP : e.key === 'ArrowDown' ? GRID_STEP : e.key === 'PageUp' ? -60 : 60;
                  const next = e.key === 'Home' ? bounds.start : e.key === 'End' ? bounds.end : current + delta * 60000;
                  setSelection({ day: d.day, time: gridTime(d.day, z, (next - bounds.start) / 3600000 * 64), mode: 'keyboard' });
                }}
              >
                {variedClocks&&Array.from({length:Math.ceil(height(d.day)/64)},(_,n)=><span key={'clock:'+n} className="plan-dayclock" style={{top:n*64}}>{planLocal(bounds.start+n*3600000,z).time}</span>)}
                {online &&
                  d.gaps.map((g) => (
                    <div key={g.start} className="plan-gap" aria-hidden="true"
                      style={{ top: top(Date.parse(g.start), d.day), height: ((Date.parse(g.end) - Date.parse(g.start)) / 3600000) * 64 }}>
                      <span>{g.minutes} {p('minutes')} {p('free')}</span>
                    </div>
                  ))}
                {slots.map(({ item: i, col, columns }) => {
                  const begin = Math.max(bounds.start, Date.parse(i.start!)),
                    end = Math.min(bounds.end, Date.parse(i.end!));
                  return (
                    <button
                      key={i.id}
                      className={`plan-event ${i.block && i.block.state !== 'planned' ? 'plan-event-muted' : ''}`}
                      style={{
                        top: top(begin, d.day),
                        height: Math.max(24, ((end - begin) / 3600000) * 64),
                        left: `${(col / columns) * 100}%`,
                        width: `calc(${100 / columns}% - 4px)`,
                        borderInlineStartColor: i.color,
                      }}
                      onClick={() =>
                        i.block ? onEdit({ block: i.block }) : onDetail(i)
                      }
                      aria-label={`${timeLabel(i, z)}: ${i.title}`}
                    >
                      <small>
                        {timeLabel(i, z)}
                      </small>
                      <strong>{i.title}</strong>
                      <small>{i.context}</small>
                      {i.block && i.block.state !== 'planned' && (
                        <small>{p(i.block.state)}</small>
                      )}
                    </button>
                  );
                })}
                {selection?.day === d.day && <div ref={marker} className={`plan-selection ${top(selection.time, d.day) < 40 ? 'plan-selection-first' : ''} ${height(d.day) - top(selection.time, d.day) < 64 ? 'plan-selection-end' : ''}`} data-time={new Date(selection.time).toISOString()}
                  style={{ top: top(selection.time, d.day) }}>
                  <span className="plan-selection-label" role={selection.mode === 'keyboard' ? 'status' : undefined}>{variedClocks
                    ? new Date(selection.time).toLocaleTimeString(locale, { timeZone: z, hour: '2-digit', minute: '2-digit', timeZoneName: 'shortOffset' })
                    : at(new Date(selection.time).toISOString(), z)}</span>
                  {selection.mode === 'touch' && <button type="button" className="plan-selection-add"
                    onClick={e => { e.stopPropagation(); openAt(d.day, selection.time); }}>
                    + {p('plan')} · {at(new Date(selection.time).toISOString(), z)}
                  </button>}
                </div>}
                {now >= bounds.start && now < bounds.end && (
                  <div
                    className="plan-now"
                    style={{ top: top(now, d.day) }}
                    aria-label={at(new Date(now).toISOString(), z)}
                  >
                    <span>{at(new Date(now).toISOString(), z)}</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function BlockEditor({
  data,
  initial,
  day,
  onClose,
  onSaved,
  embedded = false,
}: {
  data: Pick<PlanTimeline, 'zone' | 'candidates'> & Partial<Pick<PlanTimeline, 'items'>>;
  initial: Editor;
  day: string;
  onClose: () => void;
  onSaved: () => void;
  embedded?: boolean;
}) {
  const b = initial.block;
  const [id] = useState(() => b?.id ?? newUuid());
  const [opId] = useState(newOpId);
  const z = data.zone;
  const initialStart =
    b?.start ?? initial.start ?? planZonedTimes(day, '09:00', z)[0]!;
  const initialEnd =
    b?.end ??
    initial.end ??
    new Date(
      Date.parse(initialStart) + (initial.task?.estimate ?? 30) * 60000,
    ).toISOString();
  const [startDay, setStartDay] = useState(planLocal(initialStart, z).day),
    [endDay, setEndDay] = useState(planLocal(initialEnd, z).day),
    [start, setStart] = useState(at(initialStart, z)),
    [end, setEnd] = useState(at(initialEnd, z));
  const [taskId, setTaskId] = useState(b?.taskId ?? initial.task?.id ?? '');
  const [title, setTitle] = useState(b?.title ?? '');
  const [kind, setKind] = useState<PlanBlock['kind']>(
    b?.kind ?? 'task',
  );
  const [state, setState] = useState<PlanBlock['state']>(b?.state ?? 'planned');
  const [step, setStep] = useState<'task' | 'time'>(b || initial.task ? 'time' : 'task');
  const timeEdited = useRef(false), formRef = useRef<HTMLFormElement>(null);
  const showPicker = !embedded && kind === 'task';
  const selectedTask = data.candidates.find(t => t.id === taskId) ?? initial.task;
  useEffect(() => {
    if (!embedded && step === 'time' && window.matchMedia('(max-width: 800px)').matches) {
      formRef.current?.querySelector<HTMLInputElement>('input[type="date"]')?.focus({ preventScroll: true });
      const dialog = formRef.current?.closest('dialog');
      if (dialog) dialog.scrollTop = 0;
    }
  }, [step, embedded]);

  const [startOffset, setStartOffset] = useState(
      Math.max(0, planZonedTimes(startDay, start, z).indexOf(initialStart)),
    ),
    [endOffset, setEndOffset] = useState(
      Math.max(0, planZonedTimes(endDay, end, z).indexOf(initialEnd)),
    );
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [preview, setPreview] = useState<Preview | null>(null);
  const starts = planZonedTimes(startDay, start, z),
    ends = planZonedTimes(endDay, end, z);
  const payload = () => ({
    opId,
    id,
    expectedVersion: b?.version ?? 0,
    taskId: kind === 'task' ? taskId : null,
    title: kind === 'task' ? '' : title,
    kind,
    start: starts[Math.max(0, startOffset)] ?? starts[0],
    end: ends[Math.max(0, endOffset)] ?? ends[0],
    zone: z,
    state,
  });
  const changed = () => setPreview(null);
  const selectTask = (task: PlanCandidate) => {
    setTaskId(task.id); setStep('time'); changed();
    if (!b && !timeEdited.current) {
      const base = starts[Math.max(0, startOffset)];
      if (base) {
        const finish = new Date(Date.parse(base) + Math.min(1440, Math.max(1, task.estimate ?? 30)) * 60000).toISOString();
        const local = planLocal(finish, z);
        setEndDay(local.day); setEnd(local.time);
        setEndOffset(Math.max(0, planZonedTimes(local.day, local.time, z).indexOf(finish)));
      }
    }
  };

  const submit = async (confirm = false) => {
    setError('');
    const value = payload();
    if (kind === 'task' && !taskId) { setError(p('selectTask')); setStep('task'); return; }
    if (!value.start || !value.end) {
      setError(p('invalidTime'));
      return;
    }
    if (
      Date.parse(value.end) <= Date.parse(value.start) ||
      Date.parse(value.end) - Date.parse(value.start) > 86400000
    ) {
      setError(p('invalidDuration'));
      return;
    }
    setBusy(true);
    try {
      const check =
        navigator.onLine === false
          ? null
          : confirm
            ? preview
            : await api.post<Preview>(ROOT + '/preview', value);
      if (
        !confirm &&
        state === 'planned' &&
        check &&
        (check.conflicts.length || check.incomplete)
      ) {
        setPreview(check);
        return;
      }
      await plannerWrite('PUT', `${ROOT}/blocks/${id}`, {
        ...value,
        confirmation: check?.confirmation,
      });
      if (initial.recoveryId) removePlannerDraft(initial.recoveryId);
      onSaved();
      onClose();
    } catch (e) {
      setError(message(e));
      const current = (plannerError(e) as { current?: Preview } | undefined)
        ?.current;
      if (current?.confirmation) setPreview(current);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true);
    try {
      await plannerWrite('DELETE', `${ROOT}/blocks/${id}`, {
        opId: newOpId(),
        expectedVersion: b!.version,
      });
      onSaved();
      onClose();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog title={b ? p('edit') : p('newBlock')} onClose={onClose} embedded={embedded}
      className={!embedded ? `plan-block-dialog ${showPicker ? 'plan-dialog-wide' : ''}` : ''}>
      {!embedded && <div className="plan-placement"><strong>{p('pickedTime')}</strong><span>{dateLabel(startDay)} · {start} – {endDay !== startDay ? dateLabel(endDay) + ' · ' : ''}{end} · {z}</span></div>}
      <div className={`plan-editor-layout ${showPicker ? 'plan-editor-split' : ''} plan-step-${step}`}>
      {showPicker && <TaskPicker tasks={data.candidates} items={data.items ?? []} selected={taskId} onSelect={selectTask}
        onFree={() => { setKind('focus'); setStep('time'); changed(); }} />}
      <form ref={formRef}
        className="plan-form plan-time-form"
        onChange={e => { changed(); const input = e.nativeEvent.target; if (input instanceof HTMLInputElement && ['date', 'time'].includes(input.type)) timeEdited.current = true; }}
        onSubmit={(e) => { e.preventDefault(); void submit(); }}
      >
        {!embedded && <label>{p('kind')}<select value={kind} onChange={e => {
          const next = e.target.value as PlanBlock['kind']; setKind(next);
          if (next === 'task' && !taskId) setStep('task'); else setStep('time');
        }}>{(['task', 'focus', 'break', 'travel', 'other'] as const).map(k => <option key={k} value={k}>{p(k)}</option>)}</select></label>}
        {kind === 'task' ? <div className="plan-selected-task">
          <p>{p('workForTask')} <strong>{selectedTask?.title ?? b?.title ?? p('selectTask')}</strong></p>
          {selectedTask && <small>{selectedTask.context}</small>}
          {!embedded && <button type="button" className="plan-change-task" onClick={() => setStep('task')}>{p('changeTask')}</button>}
          {!taskId && <p className="plan-muted">{p('pickHint')}</p>}
        </div> : <label>{p('name')}<input required maxLength={200} value={title} onChange={e => setTitle(e.target.value)} /></label>}
        <div className="plan-fields">
          <label>
            {p('date')}
            <input
              required
              type="date"
              value={startDay}
              onChange={(e) => {
                setStartDay(e.target.value);
                if (endDay < e.target.value) setEndDay(e.target.value);
              }}
            />
          </label>
          <label>
            {p('start')}
            <input
              required
              type="time"
              value={start}
              onChange={(e) => setStart(e.target.value)}
            />
          </label>
          <label>
            {p('endDate')}
            <input
              required
              type="date"
              value={endDay}
              onChange={(e) => setEndDay(e.target.value)}
            />
          </label>
          <label>
            {p('end')}
            <input
              required
              type="time"
              value={end}
              onChange={(e) => setEnd(e.target.value)}
            />
          </label>
        </div>
        {(
          [
            [starts, startOffset, setStartOffset, p('start')],
            [ends, endOffset, setEndOffset, p('end')],
          ] as const
        ).map(
          ([values, offset, setOffset, label]) =>
            values.length === 2 && (
              <label key={label}>
                {label}: {p('ambiguous')}
                <select
                  value={Math.max(0, offset)}
                  onChange={(e) => setOffset(Number(e.target.value))}
                >
                  {values.map((v, n) => (
                    <option key={v} value={n}>
                      {p(n === 0 ? 'first' : 'second')} · {v}
                    </option>
                  ))}
                </select>
              </label>
            ),
        )}
        <p className="plan-muted">
          {z} · {p('notTaskDone')}
          {kind === 'task' && ' ' + p('taskDatesUnchanged')}
        </p>
        <label>
          {p('state')}
          <select
            value={state}
            onChange={(e) => setState(e.target.value as PlanBlock['state'])}
          >
            {(['planned', 'performed', 'skipped', 'inactive'] as const).map(
              (s) => (
                <option key={s} value={s}>
                  {p(s)}
                </option>
              ),
            )}
          </select>
        </label>
        {preview && (
          <div className="plan-warning" role="alert">
            <p>{preview.incomplete ? p('incomplete') : p('conflict')}</p>
            <ul>
              {preview.conflicts.map((c) => (
                <li key={c.id}>
                  {c.start ? at(c.start, z) + ' · ' : ''}
                  {c.title}
                </li>
              ))}
            </ul>
            <button
              type="button"
              disabled={busy}
              onClick={() => void submit(true)}
            >
              {p('accept')}
            </button>
          </div>
        )}
        {error && <p role="alert">{error}</p>}
        <footer>
          <button className="plan-primary" disabled={busy || (kind === 'task' && !taskId)} type="submit">
            {p(busy ? 'saving' : 'save')}
          </button>
          {b && (
            <button disabled={busy} type="button" onClick={() => void remove()}>
              {p('delete')}
            </button>
          )}
          <button type="button" onClick={onClose}>
            {p('cancel')}
          </button>
          {!embedded && b?.href && <a href={b.href}>{p('openTask')}</a>}
        </footer>
      </form>
      </div>
    </Dialog>
  );
}

function WorkSettings({ prefs, onClose, onSaved }: { prefs: PlanPrefs; onClose: () => void; onSaved: () => void }) {
  const [value, setValue] = useState<PlanPrefs>(structuredClone(prefs));
  const [exception, setException] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const windows = (key: string, override = false) => {
    const dict = override ? 'overrides' : 'windows';
    const rows = value[dict][key] ?? [];
    const update = (next: typeof rows) => setValue({ ...value, [dict]: { ...value[dict], [key]: next } });
    return (
      <div className="plan-workday" key={key}>
        <strong>{override ? dateLabel(key) : weekdays[Number(key)]}</strong>
        {rows.map((w, n) => (
          <div className="plan-actions" key={n}>
            <input
              aria-label={p('start')}
              type="time"
              required
              value={w.start}
              onChange={(e) => update(rows.map((a, i) => (i === n ? { ...a, start: e.target.value } : a)))}
            />
            <span>–</span>
            <input
              aria-label={p('end')}
              type="time"
              required
              value={w.end}
              onChange={(e) => update(rows.map((a, i) => (i === n ? { ...a, end: e.target.value } : a)))}
            />
            <button type="button" aria-label={p('delete')} onClick={() => update(rows.filter((_, i) => i !== n))}>
              ×
            </button>
          </div>
        ))}
        {rows.length < 8 && (
          <button type="button" onClick={() => update([...rows, { start: '09:00', end: '17:00' }])}>
            + {p('window')}
          </button>
        )}
      </div>
    );
  };
  return (
    <Dialog title={p('working')} onClose={onClose}>
      <form
        className="plan-form"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await plannerWrite('PUT', ROOT + '/prefs', {
              ...value,
              opId: newOpId(),
              expectedVersion: prefs.version,
              version: undefined,
              confirmed: true,
            });
            onSaved();
            onClose();
          } catch (err) {
            setError(message(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        <p>{p('workHint')}</p>
        <label>
          {p('zone')}
          <input required value={value.zone} onChange={(e) => setValue({ ...value, zone: e.target.value })} />
        </label>
        {['1', '2', '3', '4', '5', '6', '0'].map((k) => windows(k))}
        <details>
          <summary>{p('exceptions')}</summary>
          {Object.keys(value.overrides)
            .sort()
            .map((k) => (
              <div key={k}>
                {windows(k, true)}
                <button
                  type="button"
                  onClick={() => {
                    const overrides = { ...value.overrides };
                    delete overrides[k];
                    setValue({ ...value, overrides });
                  }}
                >
                  {p('delete')}
                </button>
              </div>
            ))}
          <div className="plan-actions">
            <input
              aria-label={p('date')}
              type="date"
              value={exception}
              onChange={(e) => setException(e.target.value)}
            />
            <button
              type="button"
              disabled={!exception}
              onClick={() => {
                setValue({ ...value, overrides: { ...value.overrides, [exception]: [] } });
                setException('');
              }}
            >
              {p('addException')}
            </button>
          </div>
        </details>
        <div className="plan-fields">
          <label>
            {p('minGap')}
            <select value={value.minGap} onChange={(e) => setValue({ ...value, minGap: Number(e.target.value) })}>
              {[5, 10, 15, 30, 60].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
          {(['bufferBefore', 'bufferAfter'] as const).map((key, i) => (
            <label key={key}>
              {p(i === 0 ? 'before' : 'after')}
              <input
                type="number"
                min={0}
                max={120}
                value={value[key]}
                onChange={(e) => setValue({ ...value, [key]: Number(e.target.value) })}
              />
            </label>
          ))}
        </div>
        {error && <p role="alert">{error}</p>}
        <footer>
          <button disabled={busy} className="plan-primary">
            {p(busy ? 'saving' : 'confirmWork')}
          </button>
          <button type="button" onClick={onClose}>
            {p('cancel')}
          </button>
        </footer>
      </form>
    </Dialog>
  );
}

function CalendarSettings({
  data,
  onClose,
  onSaved,
}: {
  data: PlanTimeline;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [provider, setProvider] = useState<'google' | 'microsoft' | 'ics' | 'caldav'>('google');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [remove, setRemove] = useState<string | null>(null);
  const [editOAuth, setEditOAuth] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setError('');
    setBusy(true);
    try {
      await fn();
      onSaved();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  const oauth = async (which: 'google' | 'microsoft', reconnectId?: string) => {
    const popup = window.open('about:blank', '_blank');
    if (popup) popup.opener = null;
    try {
      const r = await api.post<{ url: string }>(ROOT + '/oauth', {
        provider: which,
        reconnectId,
        zone: data.zone,
        returnTo: 'web',
      });
      if (popup) popup.location.href = r.url;
      else window.location.assign(r.url);
    } catch (e) {
      popup?.close();
      throw e;
    }
  };
  return (
    <Dialog title={p('calendars')} onClose={onClose}>
      <div className="plan-form">
        <p>{p('calendarHint')}</p>
        {data.connections.map((c) => (
          <section key={c.id} className="plan-connection">
            <h3>{c.name}</h3>
            <small>
              {p(c.provider)} · {c.account} · {p('readOnly')}
            </small>
            <div className="plan-actions">
              <button
                disabled={busy}
                onClick={() =>
                  void run(() =>
                    plannerWrite('PUT', `${ROOT}/connections/${c.id}`, {
                      opId: newOpId(),
                      expectedVersion: c.version,
                      name: c.name,
                      paused: !c.paused,
                    }),
                  )
                }
              >
                {p(c.paused ? 'resume' : 'pause')}
              </button>
              {(c.provider === 'google' || c.provider === 'microsoft') && (
                <button
                  disabled={busy}
                  onClick={() => void run(() => oauth(c.provider as 'google' | 'microsoft', c.id))}
                >
                  {p('renew')}
                </button>
              )}
              <button disabled={busy} onClick={() => setRemove(c.id)}>
                {p('disconnect')}
              </button>
            </div>
            {(c.provider === 'google' || c.provider === 'microsoft') && <>
              <button type="button" aria-expanded={editOAuth === c.id} onClick={() => setEditOAuth(editOAuth === c.id ? null : c.id)}>{p('oauthAppSettings')}</button>
              {editOAuth === c.id && <CalendarOAuthForm key={`${c.id}:${c.version}`} provider={c.provider} connectionId={c.id} expectedVersion={c.version} redirectUri={data.oauthRedirectUri ?? window.location.origin + ROOT + '/oauth/callback'} zone={data.zone} enabled={!!data.providers.find(v => v.provider === c.provider)?.enabled} onSaved={onSaved} />}
            </>}
            {remove === c.id && (
              <p className="plan-warning">
                {p('confirmDisconnect')}{' '}
                <button
                  disabled={busy}
                  onClick={() =>
                    void run(() =>
                      plannerWrite('DELETE', `${ROOT}/connections/${c.id}`, {
                        opId: newOpId(),
                        expectedVersion: c.version,
                      }),
                    )
                  }
                >
                  {p('disconnect')}
                </button>
                <button onClick={() => setRemove(null)}>{p('cancel')}</button>
              </p>
            )}
            {c.sources.map((s) => (
              <SourceSettings
                key={`${s.id}:${s.version}`}
                source={s}
                disabled={busy}
                save={(values) =>
                  run(() =>
                    plannerWrite('PUT', `${ROOT}/sources/${s.id}`, {
                      ...values,
                      opId: newOpId(),
                      expectedVersion: s.version,
                    }),
                  )
                }
              />
            ))}
          </section>
        ))}
        {!data.connections.length && <p>{p('noCalendars')}</p>}
        <button
          disabled={busy}
          onClick={() => void run(() => api.post(ROOT + '/sync', { from: data.from, to: data.to, zone: data.zone }))}
        >
          {p('refresh')}
        </button>
        <hr />
        <h3>{p('connect')}</h3>
        <label>
          {p('provider')}
          <select value={provider} onChange={(e) => setProvider(e.target.value as typeof provider)}>
            {data.providers.map((v) => (
              <option key={v.provider} value={v.provider}>
                {p(v.provider)}
                {v.enabled ? '' : ' · ' + p('unconfigured')}
              </option>
            ))}
          </select>
        </label>
        {provider === 'google' || provider === 'microsoft' ? (
          <CalendarOAuthForm key={provider} provider={provider} defaultConfigured={data.providers.find(v => v.provider === provider)?.defaultConfigured} redirectUri={data.oauthRedirectUri ?? window.location.origin + ROOT + '/oauth/callback'} zone={data.zone} enabled={!!data.providers.find(v => v.provider === provider)?.enabled} onSaved={onSaved} />
        ) : (
          <form
            className="plan-form"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              void run(async () => {
                await api.post(ROOT + '/connections', {
                  opId: newOpId(),
                  provider,
                  name,
                  url,
                  username: provider === 'caldav' ? username : undefined,
                  password: provider === 'caldav' ? password : undefined,
                  zone: data.zone,
                });
                setPassword('');
                setUrl('');
                setName('');
              });
            }}
          >
            <label>
              {p('accountName')}
              <input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label>
              {p('address')}
              <input required type="url" value={url} onChange={(e) => setUrl(e.target.value)} autoComplete="off" />
            </label>
            {provider === 'caldav' && (
              <>
                <p>{p('davHint')}</p>
                <label>
                  {p('username')}
                  <input required value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" />
                </label>
                <label>
                  {p('password')}
                  <input
                    required
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="new-password"
                  />
                </label>
              </>
            )}
            <button
              disabled={busy || !data.providers.find((v) => v.provider === provider)?.enabled}
              className="plan-primary"
            >
              {p(busy ? 'saving' : 'connect')}
            </button>
          </form>
        )}
        {error && (
          <p role="alert" className="plan-warning">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
function SourceSettings({
  source: s,
  disabled,
  save,
}: {
  source: PlanSource;
  disabled: boolean;
  save: (
    values: Omit<PlanSource, 'id' | 'connectionId' | 'name' | 'health' | 'checkedAt' | 'error' | 'version'>,
  ) => Promise<void>;
}) {
  const [value, setValue] = useState({
    enabled: s.enabled,
    display: s.display,
    blocksTime: s.blocksTime,
    allDayPolicy: s.allDayPolicy,
    useBuffer: s.useBuffer,
    color: s.color,
    zone: s.zone,
  });
  return (
    <details className="plan-source">
      <summary>
        <strong>{s.name}</strong> · {p(s.health)} · {s.enabled ? p('enabled') : p('inactive')}
      </summary>
      <div className="plan-form">
        {s.checkedAt && (
          <small>
            {p('checked')}: {new Date(s.checkedAt).toLocaleString(locale)}
          </small>
        )}
        {s.error && <p className="plan-warning">{s.error}</p>}
        {(['enabled', 'blocksTime', 'useBuffer'] as const).map((k, i) => (
          <label className="plan-checkbox" key={k}>
            <input type="checkbox" checked={value[k]} onChange={(e) => setValue({ ...value, [k]: e.target.checked })} />
            {p((['enabled', 'blocks', 'buffer'] as const)[i]!)}
          </label>
        ))}
        <label>
          {p('display')}
          <select
            value={value.display}
            onChange={(e) => setValue({ ...value, display: e.target.value as PlanSource['display'] })}
          >
            <option value="details">{p('details')}</option>
            <option value="busy">{p('busyOnly')}</option>
            <option value="hidden">{p('hidden')}</option>
          </select>
        </label>
        <label>
          {p('allDayRule')}
          <select
            value={value.allDayPolicy}
            onChange={(e) => setValue({ ...value, allDayPolicy: e.target.value as PlanSource['allDayPolicy'] })}
          >
            <option value="provider">{p('providerRule')}</option>
            <option value="hint">{p('hint')}</option>
            <option value="busy">{p('allBusy')}</option>
          </select>
        </label>
        <div className="plan-fields">
          <label>
            {p('color')}
            <input type="color" value={value.color} onChange={(e) => setValue({ ...value, color: e.target.value })} />
          </label>
          <label>
            {p('zone')}
            <input value={value.zone} onChange={(e) => setValue({ ...value, zone: e.target.value })} />
          </label>
        </div>
        <button disabled={disabled} onClick={() => void save(value)}>
          {p('save')}
        </button>
      </div>
    </details>
  );
}
