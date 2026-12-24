import '../../../i18n/deLazy.js';
import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Activity, BellRing, CalendarDays, Check, Clock3, Flag, FolderInput, ListChecks, ListPlus, MessageCircleQuestion, StickyNote, TrafficCone, Upload } from 'lucide-react';
import { addDays } from '@werft/domain';
import type { LobbyEventsDto, LobbyTaskDto, LobbyTasksDto, LobbyWidget, TaskDto } from '@werft/contracts';
import { formatDue, locale, t, today as todayLocal, type MessageKey } from '../../../i18n/index.js';
import { api } from '../../../platform/api.js';
import { queryClient } from '../../../platform/queries.js';
import { toast } from '../../../platform/toast.js';
import { setCompleted } from '../../project/taskActions.js';
import { DropSheet } from './DropSheet.js';
import { ContrastToggle, FieldScope, useFieldContrast, WidgetTone } from './fields.js';
import { AskWidget, HealthWidget, NewsWidget, NoteWidget, QuickWidget, WaitingWidget } from './LobbyWidgets2.js';

/**
 * ADR 0332: Widgets der Lobby in zwei Bereichen (über bzw. unter den Projekten). Im Stil der Projektkarten, optional mit
 * Bild aus der Fotobibliothek als Kopf. Jedes Widget lädt seine Daten selbst und nur, was die Person sieht.
 */
const SPAN: Record<LobbyWidget['width'], string> = { third: 'md:col-span-2', half: 'md:col-span-3', full: 'md:col-span-6' };
const ICON = { tasks: ListChecks, events: CalendarDays, clock: Clock3, drop: Upload, news: Activity, waiting: BellRing, ask: MessageCircleQuestion, note: StickyNote, health: TrafficCone, quick: ListPlus } as const;

export function widgetTitle(w: LobbyWidget): string {
  if (w.title?.trim()) return w.title.trim();
  if (w.kind === 'tasks') return t(`lw.tasks.title.${w.who}.${w.when}` as MessageKey);
  if (w.kind === 'note' && w.shared) return t('lw.note.sharedTitle');
  return t(`lw.kind.${w.kind}` as MessageKey);
}

export function LobbyZone({ workspaceId, widgets, zone, ai = false }: { workspaceId: string; widgets: LobbyWidget[]; zone: LobbyWidget['zone']; ai?: boolean }) {
  if (!widgets.length) return null;
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-6" data-lobby-zone={zone}>
      {widgets.map((w) => (
        <WidgetShell key={w.id} widget={w}>
          {w.kind === 'tasks' ? <TasksWidget workspaceId={workspaceId} w={w} /> : w.kind === 'events' ? <EventsWidget workspaceId={workspaceId} w={w} /> : w.kind === 'clock' ? <ClockWidget w={w} /> : w.kind === 'drop' ? <DropWidget workspaceId={workspaceId} /> : w.kind === 'news' ? <NewsWidget workspaceId={workspaceId} w={w} ai={ai} /> : w.kind === 'waiting' ? <WaitingWidget workspaceId={workspaceId} /> : w.kind === 'ask' ? <AskWidget workspaceId={workspaceId} /> : w.kind === 'note' ? <NoteWidget workspaceId={workspaceId} w={w} /> : w.kind === 'health' ? <HealthWidget workspaceId={workspaceId} w={w} /> : <QuickWidget workspaceId={workspaceId} w={w} />}
        </WidgetShell>
      ))}
    </div>
  );
}

/** Auf dunklem Bild: gedämpfte Grautöne, Rahmen und Flächen in Weiß-Abstufungen (Glas), Links weiß – Eingabefelder (.lw-field) haben ihre eigene Optik */
const ON_DARK =
  '[&_.text-zinc-400]:text-white/60 [&_.text-zinc-500]:text-white/75 [&_.text-zinc-600]:text-white/80 [&_.text-zinc-800]:text-white/90 [&_.text-red-700]:text-red-300 [&_.border-zinc-200]:border-white/25 [&_.border-zinc-300]:border-white/40 [&_.divide-zinc-100]:divide-white/15 [&_.bg-zinc-50]:bg-white/10 [&_.bg-zinc-100]:bg-white/15 ' +
  // 0.337.2: Karten in Bereichen (Journal, Statistik …) als Glas statt weißer Fläche
  '[&_.bg-white:not(.lw-field)]:bg-white/10 [&_.border-zinc-100]:border-white/15 [&_.bg-zinc-200]:bg-white/25 [&_.text-zinc-900:not(.lw-field)]:text-white [&_.text-zinc-700]:text-white/85 [&_.text-teal-700]:text-teal-200 [&_.text-teal-800]:text-teal-100 [&_.bg-teal-100]:bg-teal-300/25 [&_.border-teal-200]:border-teal-200/40 ' +
  // 0.371.7: warnings (amber/orange, e.g. „wartet auf …“ in the key figures) were dark brown on the dark photo
  '[&_.text-amber-700]:text-amber-300 [&_.text-amber-800]:text-amber-200 [&_.text-amber-900]:text-amber-100 [&_.text-orange-700]:text-orange-300 [&_.text-orange-800]:text-orange-200 [&_.text-red-800]:text-red-200';

/** Widgets mit eigenen Eingabefeldern haben ihren Kontrast-Knopf schon im Inhalt */
const OWN_TOGGLE = new Set(['quick', 'note', 'ask']);

type ShellWidget = { id?: string; kind: string; width: LobbyWidget['width']; image?: string | null; style?: LobbyWidget['style'] };
export function WidgetShell(props: { widget: ShellWidget; children: ReactNode; title?: string; icon?: typeof ListChecks }) {
  return (
    <FieldScope.Provider value={props.widget.id ?? props.widget.kind}>
      <Shell {...props} />
    </FieldScope.Provider>
  );
}
function Shell({ widget, children, title: givenTitle, icon }: { widget: ShellWidget; children: ReactNode; title?: string; icon?: typeof ListChecks }) {
  const [bright] = useFieldContrast();
  const Icon = icon ?? ICON[widget.kind as keyof typeof ICON] ?? ListChecks;
  const title = givenTitle ?? widgetTitle(widget as LobbyWidget);
  // ADR 0333: Widget-Optik – Bild vollflächig im Hintergrund, abgedunkelt, Inhalt in Weiß (wie Lobby-Kopf und Kennzahlen)
  if (widget.style === 'cover')
    return (
      <section aria-label={title} className={`relative isolate min-w-0 overflow-hidden rounded-2xl bg-zinc-800 text-white shadow-sm ${SPAN[widget.width]}`} style={{ '--color-accent-text': '#ffffff' } as React.CSSProperties} data-lobby-widget={widget.kind} data-lobby-widget-style="cover">
        {widget.image && <img src={widget.image} alt="" loading="lazy" decoding="async" className="pointer-events-none absolute inset-0 -z-20 size-full object-cover" />}
        <div className="pointer-events-none absolute inset-0 -z-10 bg-gradient-to-br from-black/80 via-black/60 to-black/40" />
        <h2 className="flex items-center gap-2 px-4 pt-4 font-semibold">
          <Icon className="size-4 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1 truncate">{title}</span>
          {!OWN_TOGGLE.has(widget.kind) && <span className="-my-2 -mr-2 font-normal"><ContrastToggle /></span>}
        </h2>
        {bright && !OWN_TOGGLE.has(widget.kind) ? (
          // 0.337.2: umschaltbar – Inhalt auf heller Fläche mit dunkler Schrift (besser lesbar)
          <div className="p-4">
            <div className="rounded-xl bg-white/95 p-3 text-zinc-900 shadow-sm [--color-accent-text:var(--color-accent-text-light,#a5370a)] dark:bg-zinc-900/95 dark:text-zinc-100 dark:[--color-accent-text:var(--color-accent-text-dark,#da8d6d)]" data-lw-bright="">
              <WidgetTone.Provider value="light">{children}</WidgetTone.Provider>
            </div>
          </div>
        ) : (
          <div className={`lw-on-dark p-4 ${ON_DARK}`}>
            <WidgetTone.Provider value="dark">{children}</WidgetTone.Provider>
          </div>
        )}
      </section>
    );
  return (
    <section aria-label={title} className={`min-w-0 overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-900 ${SPAN[widget.width]}`} data-lobby-widget={widget.kind}>
      {widget.image ? (
        <div className="relative isolate h-24 overflow-hidden">
          <img src={widget.image} alt="" loading="lazy" decoding="async" className="absolute inset-0 -z-20 size-full object-cover" />
          <div className="absolute inset-0 -z-10 bg-gradient-to-t from-black/70 via-black/30 to-transparent" />
          <h2 className="absolute right-4 bottom-2 left-4 flex items-center gap-2 truncate font-semibold text-white">
            <Icon className="size-4 shrink-0" aria-hidden />
            {title}
          </h2>
        </div>
      ) : (
        <h2 className="flex items-center gap-2 px-4 pt-4 font-semibold">
          <Icon className="size-4 shrink-0 text-[var(--color-accent-text)]" aria-hidden />
          <span className="truncate">{title}</span>
        </h2>
      )}
      <div className="p-4">{children}</div>
    </section>
  );
}

/* ---------- Aufgaben ---------- */

export function TasksWidget({ workspaceId, w }: { workspaceId: string; w: Pick<Extract<LobbyWidget, { kind: 'tasks' }>, 'who' | 'when' | 'limit' | 'projectId'> }) {
  const key = ['ws', workspaceId, 'lobby', 'tasks', w.who, w.when, w.projectId ?? '', w.limit];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get<LobbyTasksDto>(`/api/workspaces/${workspaceId}/lobby/tasks?who=${w.who}&when=${w.when}&limit=${w.limit}${w.projectId ? `&project=${w.projectId}` : ''}`),
    staleTime: 30_000,
  });
  const [done, setDone] = useState<Set<string>>(new Set());
  const now = todayLocal();
  async function complete(x: LobbyTaskDto) {
    setDone((d) => new Set(d).add(x.id));
    try {
      const task = await api.get<TaskDto>(`/api/tasks/${x.id}`);
      await setCompleted(task, true);
      toast(t('lw.tasks.done', { title: x.title }), { kind: 'success' });
    } catch {
      setDone((d) => {
        const n = new Set(d);
        n.delete(x.id);
        return n;
      });
    } finally {
      void queryClient.invalidateQueries({ queryKey: ['ws', workspaceId, 'lobby', 'tasks'] });
    }
  }
  if (q.isLoading) return <p className="text-sm text-zinc-500">{t('lw.loading')}</p>;
  if (q.isError) return <p className="text-sm text-zinc-500">{t('lw.error')}</p>;
  const items = (q.data?.items ?? []).filter((x) => !done.has(x.id));
  return (
    <div className="space-y-2" data-lw-tasks="">
      {!items.length && <p className="text-sm text-zinc-500">{t(w.when === 'overdue' ? 'lw.tasks.noneOverdue' : 'lw.tasks.none')}</p>}
      <ul className="space-y-1">
        {items.map((x) => (
          <li key={x.id} className="flex items-start gap-2" data-lw-task={x.title}>
            {x.canComplete ? (
              <button type="button" onClick={() => void complete(x)} aria-label={t('lw.tasks.complete', { title: x.title })} className="mt-0.5 flex size-11 shrink-0 items-center justify-center rounded-full text-zinc-400 hover:text-emerald-600 -m-3">
                <span className="flex size-5 items-center justify-center rounded-full border-2 border-current">
                  <Check className="size-3 opacity-0 hover:opacity-100" aria-hidden />
                </span>
              </button>
            ) : (
              <span className="mt-1 size-5 shrink-0 rounded-full border-2 border-zinc-200 dark:border-zinc-700" aria-hidden />
            )}
            <Link to="/p/$projectId" params={{ projectId: x.projectId }} search={{ aufgabe: x.id }} className="min-w-0 flex-1 hover:underline">
              <span className="block truncate text-sm">
                {x.milestone && <Flag className="mr-1 inline size-3 text-amber-600" aria-label={t('lw.milestone')} />}
                {x.title}
              </span>
              <span className="block truncate text-xs text-zinc-500">
                {x.projectName}
                {x.due && <span className={x.due < now ? 'text-red-700 dark:text-red-400' : ''}> · {formatDue(x.due, now)}</span>}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {(q.data?.more || w.who === 'me') && (
        <p className="pt-1 text-xs">
          {w.who === 'me' ? (
            <Link to="/heute" className="text-[var(--color-accent-text)] hover:underline">{t('lw.tasks.toMyDay')}</Link>
          ) : (
            <span className="text-zinc-500">{t('lw.tasks.more')}</span>
          )}
        </p>
      )}
    </div>
  );
}

/* ---------- Termine ---------- */

const dayLabel = (d: string, now: string) =>
  d === now ? t('lw.today') : d === addDays(now, 1) ? t('lw.tomorrow') : new Date(`${d}T12:00:00`).toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short' });

export function EventsWidget({ workspaceId, w, projectId }: { workspaceId: string; w: Pick<Extract<LobbyWidget, { kind: 'events' }>, 'days' | 'month' | 'width'>; projectId?: string }) {
  const q = useQuery({ queryKey: ['ws', workspaceId, 'lobby', 'events', w.days, projectId ?? ''], queryFn: () => api.get<LobbyEventsDto>(`/api/workspaces/${workspaceId}/lobby/events?days=${w.days}${projectId ? `&project=${projectId}` : ''}`), staleTime: 60_000 });
  if (q.isLoading) return <p className="text-sm text-zinc-500">{t('lw.loading')}</p>;
  if (q.isError || !q.data) return <p className="text-sm text-zinc-500">{t('lw.error')}</p>;
  const { items, today } = q.data;
  const days = [...new Set(items.map((x) => x.day))];
  return (
    <div className={w.month && w.width !== 'third' ? 'grid gap-4 sm:grid-cols-[auto_1fr]' : 'space-y-3'} data-lw-events="">
      {w.month && <MiniMonth today={today} marked={new Set(items.map((x) => x.day))} />}
      <div className="min-w-0 space-y-2">
        {!items.length && <p className="text-sm text-zinc-500">{t('lw.events.none', { n: w.days })}</p>}
        {days.slice(0, 8).map((d) => (
          <div key={d}>
            <p className="text-xs font-medium text-zinc-500">{dayLabel(d, today)}</p>
            <ul>
              {items
                .filter((x) => x.day === d)
                .map((x) => (
                  <li key={`${x.kind}${x.id}`} className="flex items-baseline gap-2 text-sm" data-lw-event={x.title}>
                    <span className="w-12 shrink-0 text-xs text-zinc-500 tabular-nums">{x.kind === 'milestone' ? <Flag className="inline size-3 text-amber-600" aria-label={t('lw.milestone')} /> : (x.time ?? t('lw.allDay'))}</span>
                    {x.kind === 'event' ? (
                      <Link to="/p/$projectId/termine" params={{ projectId: x.projectId }} search={{ termin: x.id }} className="min-w-0 flex-1 truncate hover:underline">
                        {x.title}
                      </Link>
                    ) : (
                      <Link to="/p/$projectId" params={{ projectId: x.projectId }} search={{ aufgabe: x.id }} className="min-w-0 flex-1 truncate hover:underline">
                        {x.title}
                      </Link>
                    )}
                    <span className="hidden max-w-[40%] shrink-0 truncate text-xs text-zinc-500 sm:inline">{x.projectName}</span>
                  </li>
                ))}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}

function MiniMonth({ today, marked }: { today: string; marked: Set<string> }) {
  const [y, m] = today.split('-').map(Number) as [number, number];
  const first = new Date(Date.UTC(y, m - 1, 1));
  const lead = (first.getUTCDay() + 6) % 7;
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells = [...Array(lead).fill(null), ...Array.from({ length: count }, (_, i) => `${y}-${String(m).padStart(2, '0')}-${String(i + 1).padStart(2, '0')}`)];
  const names = Array.from({ length: 7 }, (_, i) => new Date(Date.UTC(2024, 0, 1 + i)).toLocaleDateString(locale, { weekday: 'narrow', timeZone: 'UTC' }));
  return (
    <div className="w-fit" data-lw-month="">
      <p className="mb-1 text-sm font-medium">{first.toLocaleDateString(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' })}</p>
      <div className="grid grid-cols-7 gap-1 text-center text-xs">
        {names.map((n, i) => (
          <span key={i} className="text-zinc-400">{n}</span>
        ))}
        {cells.map((d, i) =>
          d ? (
            <span key={d} className={`relative flex size-7 items-center justify-center rounded-full tabular-nums ${d === today ? 'bg-[var(--color-accent)] font-semibold text-on-accent' : d < today ? 'text-zinc-400' : ''}`}>
              {Number(d.slice(8))}
              {marked.has(d) && <span className={`absolute bottom-0.5 size-1 rounded-full ${d === today ? 'bg-white' : 'bg-[var(--color-accent)]'}`} aria-hidden />}
            </span>
          ) : (
            <span key={`x${i}`} />
          ),
        )}
      </div>
    </div>
  );
}

/* ---------- Uhr ---------- */

/** ISO-Kalenderwoche */
export function isoWeek(d: Date): number {
  const x = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = x.getUTCDay() || 7;
  x.setUTCDate(x.getUTCDate() + 4 - day);
  const start = new Date(Date.UTC(x.getUTCFullYear(), 0, 1));
  return Math.ceil(((x.getTime() - start.getTime()) / 86_400_000 + 1) / 7);
}

function useNow() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

export function ClockWidget({ w }: { w: { zone2?: string | null } }) {
  const now = useNow();
  const zoneOk = useMemo(() => {
    if (!w.zone2) return null;
    try {
      new Intl.DateTimeFormat(locale, { timeZone: w.zone2 });
      return w.zone2;
    } catch {
      return null;
    }
  }, [w.zone2]);
  return (
    <div className="flex flex-wrap items-end justify-between gap-4" data-lw-clock="">
      <div>
        <p className="text-4xl font-semibold tabular-nums">{now.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}</p>
        <p className="text-sm text-zinc-500">
          {now.toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long' })} · {t('lw.clock.week', { n: isoWeek(now) })}
        </p>
      </div>
      {zoneOk && (
        <div className="text-right" data-lw-clock2="">
          <p className="text-xl font-medium tabular-nums">{now.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', timeZone: zoneOk })}</p>
          <p className="text-xs text-zinc-500">{zoneOk.split('/').pop()!.replace(/_/g, ' ')}</p>
        </div>
      )}
    </div>
  );
}

/* ---------- Ablage ---------- */

export function DropWidget({ workspaceId, projectId }: { workspaceId: string; projectId?: string }) {
  const [files, setFiles] = useState<File[] | null>(null);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const take = (list: FileList | null) => {
    const arr = list ? [...list].slice(0, 20) : [];
    if (arr.length) setFiles(arr);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    take(e.dataTransfer.files);
  };
  return (
    <>
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        className={`flex min-h-28 flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed p-4 text-center text-sm ${over ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/5' : 'border-zinc-300 dark:border-zinc-700'}`}
        data-lw-drop=""
      >
        <FolderInput className="size-6 text-zinc-400" aria-hidden />
        <p>{t('lw.drop.hint')}</p>
        <button type="button" onClick={() => input.current?.click()} className="min-h-11 rounded-lg px-3 text-[var(--color-accent-text)] hover:underline">
          {t('lw.drop.choose')}
        </button>
        <input ref={input} type="file" multiple className="hidden" onChange={(e) => (take(e.target.files), (e.target.value = ''))} data-lw-drop-input="" />
      </div>
      {files && <DropSheet workspaceId={workspaceId} files={files} onClose={() => setFiles(null)} projectId={projectId} />}
    </>
  );
}
