import '../../i18n/deLazy.js';
import { lazy, Suspense, memo, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useQueries } from '@tanstack/react-query';
import { AtSign, MoreHorizontal, Sun } from 'lucide-react';
import { addDays, daysBetween, splitDueSuffix, weekday } from '@werft/domain';
import type { MyTaskDto, NotificationDto, ProjectCardDto, TaskDto } from '@werft/contracts';
import { formatDue, formatWhen, locale, t, type MessageKey } from '../../i18n/index.js';
import { useWorkCalendar } from '../project/workCalendar.js';
import { api, newOpId } from '../../platform/api.js';
import { toast } from '../../platform/toast.js';
import { DndContext, closestCenter } from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS as DndCSS } from '@dnd-kit/utilities';
import { useDragSensors } from '../project/TaskList.js';
import { applyOverlays, useOutboxEntries, type OutboxEntry } from '../../platform/outbox.js';
import { keys, useMe, useMyDay, useProjectSnapshot } from '../../platform/queries.js';
import { listName } from '../project/structureActions.js';
import { realtime } from '../../platform/realtime.js';
import { storage } from '../../platform/storage.js';
import { outbox } from '../../platform/sync.js';
import { Menu, MenuItem } from '../../ui/Menu.js';
import { Button, Notice } from '../../ui/ui.js';
import { markRead } from '../project/collabActions.js';
import { TaskMeta, type PickerKind } from '../project/Pickers.js';
import type { TaskDetailTab } from '../project/detailTabs.js';
import { createTask, setCompleted, setPinned } from '../project/taskActions.js';
import { normalizeMyDayPrefs, type MyDayBlock } from '@werft/contracts';
import { dayTaskSearch, type DayOpen } from './dayTaskLink.js';
import { DayDetail } from './DayTask.js';
import { useDockable } from '../../ui/useMedia.js';
import { Num, Ring } from '../../ui/charts.js';
import { useLively } from '../../platform/display.js';

/** ADR 0248: greeting by time of day, first name only */
function greeting(name: string): string {
  const h = new Date().getHours();
  const first = name.split(/\s+/)[0] ?? name;
  return t(h < 11 ? 'myday.hiMorning' : h < 17 ? 'myday.hiDay' : 'myday.hiEvening', { name: first });
}
import { focusToTomorrow, reschedule, setCurrent, setGroupBy, type Reschedule } from './dayActions.js';
import { LoadError, StaleNotice, ViewSkeleton } from '../../ui/Skeleton.js';
import { AgendaBlock, CustomizeButton, CustomizeDay, FilterNotice, hideToday, PlanPrompt, RecentBlock, saveDayPrefs, useDayBlocks, useHiddenToday, useToday, WaitingBlock } from './DayBlocks.js';

/**
 * Mein Tag (Paket P7) – einer der drei projektübergreifenden Orte. Feste Datumsgruppen ohne Einstellungen (Idee:
 * monday „My Work“); leere Gruppen erscheinen nicht. Kleine Änderungen (abhaken, Termin, vormerken) direkt hier,
 * jede Zeile zeigt ihr Projekt. Seit 0.204.0 (ADR 0211) öffnet sich die Aufgabe hier in Mein Tag; „Im Projekt öffnen“
 * wechselt ausdrücklich ins Projekt.
 */

type GroupKey = 'focus' | 'overdue' | 'today' | 'week' | 'nextWeek' | 'later' | 'none';
const GROUPS: GroupKey[] = ['focus', 'overdue', 'today', 'week', 'nextWeek', 'later', 'none'];

/** Briefing AF16: im Tagesfokus = selbst vorgemerkt und (ohne Tag oder) ab heute */
export const inFocus = (x: Pick<MyTaskDto, 'pinned' | 'pinnedFor'>, now: string) => x.pinned && (!x.pinnedFor || x.pinnedFor <= now);

export function groupOf(task: Pick<MyTaskDto, 'dueDate' | 'pinned' | 'pinnedFor'>, now: string): GroupKey {
  if (inFocus(task, now)) return 'focus';
  const due = task.dueDate;
  if (due && due < now) return 'overdue';
  if (due === now) return 'today';
  if (!due) return 'none';
  const sunday = addDays(now, (7 - weekday(now)) % 7);
  if (due <= sunday) return 'week';
  if (due <= addDays(sunday, 7)) return 'nextWeek';
  return 'later';
}

type Row = MyTaskDto & { projectName: string; projectColor: string | null };

const PlanningView=lazy(()=>import('../planning/PlanningView.js'));
const TaskTime = lazy(() => import('../time/TaskTime.js').then((m) => ({ default: m.TaskTime })));
export function MyDayPage({ opened = null }: { opened?: DayOpen | null } = {}) {
  const q = useMyDay();
  const me = useMe().data;
  const navigate = useNavigate();
  const pending = useOutboxEntries(outbox);
  const [showDone, setShowDone] = useState(false);
  // 0.156 (ADR 0158): Tageswechsel um Mitternacht und bei Rückkehr in die App
  const now = useToday();
  const blocksQ = useDayBlocks(now);
  const prefs = blocksQ.data?.prefs ?? normalizeMyDayPrefs(null);
  const hiddenP = new Set(prefs.hiddenProjects);
  const hiddenToday = useHiddenToday(me?.user.id ?? '', now);
  const [customize, setCustomize] = useState(false);
  const [planningView,setPlanningView]=useState(false);
  // AF16: eigene Reihenfolge des Fokus (sofort sichtbar, gespeichert über /me/day/order)
  const [order, setOrder] = useState<string[] | null>(null);
  // AF16: bewusst weitere Aufgaben wählen – für heute oder für morgen
  const [pick, setPick] = useState<'today' | 'tomorrow' | null>(null);

  // Live: jedes Projekt, in dem etwas für mich liegt, mit dem Cursor des gelesenen Stands abonnieren
  const projects = q.data?.projects;
  useEffect(() => {
    if (!projects) return;
    const offs = projects.map((p) => realtime.subscribe({ type: 'project', id: p.id }, p.cursor));
    return () => offs.forEach((off) => off());
  }, [projects?.map((p) => p.id).join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  // R156-06: auch Projekte nur mit Terminen, Einsätzen oder Wartendem live abonnieren (Cursor aus der Bausteine-Abfrage)
  const blockProjects = blocksQ.data?.projects;
  useEffect(() => {
    if (!blockProjects) return;
    const offs = blockProjects.map((p) => realtime.subscribe({ type: 'project', id: p.id }, p.cursor));
    return () => offs.forEach((off) => off());
  }, [blockProjects?.map((p) => p.id).join(',')]); // eslint-disable-line react-hooks/exhaustive-deps

  const all = useMemo(() => withPending(q.data?.items ?? [], q.data?.doneToday ?? [], pending), [q.data, pending]);
  // Projektfilter (persönlich): Ausgefiltertes wird gezählt und genannt, nie still weggelassen
  const hiddenKey = prefs.hiddenProjects.join(',');
  const { open, done } = useMemo(() => ({ open: all.open.filter((x) => !hiddenP.has(x.projectId)), done: all.done.filter((x) => !hiddenP.has(x.projectId)) }), [all, hiddenKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const names = useProjectNames();
  const rows = (list: MyTaskDto[]): Row[] =>
    list.map((x) => ({ ...x, projectName: names.get(x.projectId)?.name ?? '…', projectColor: names.get(x.projectId)?.color ?? null }));
  const grouped = useMemo(() => {
    const g = new Map<GroupKey, Row[]>(GROUPS.map((k) => [k, []]));
    for (const r of rows(open)) g.get(groupOf(r, now))!.push(r);
    for (const [k, list] of g)
      if (k === 'focus') list.sort((a, b) => focusOrder(a, b, order));
      else list.sort((a, b) => (a.dueDate ?? '9999') .localeCompare(b.dueDate ?? '9999') || a.projectName.localeCompare(b.projectName, locale) || (a.position < b.position ? -1 : 1));
    return g;
  }, [open, names, now, order]); // eslint-disable-line react-hooks/exhaustive-deps
  // AF16: Abschluss – nur wenn heute selbst Vorgemerktes erledigt wurde und nichts mehr offen im Fokus ist
  const focusDone = done.filter((x) => x.pinned && (!x.pinnedFor || x.pinnedFor <= now)).length;
  const planDone = grouped.get('focus')!.length === 0 && focusDone > 0;
  const lively = useLively();
  const dayTotal = done.length + grouped.get('focus')!.length + grouped.get('overdue')!.length + grouped.get('today')!.length;
  const tomorrow = addDays(now, 1);
  const forTomorrow = open.filter((x) => x.pinned && x.pinnedFor && x.pinnedFor > now).length;

  // 0.204.0 (ADR 0211): Aufgaben öffnen sich hier in Mein Tag; „Im Projekt öffnen“ steht im Kopf der Aufgabe
  const openTask = (x: Pick<TaskDto, 'id' | 'projectId'>, replace = false) => void navigate({ to: '/heute', search: dayTaskSearch(x.projectId, x.id), replace });
  const closeDetail = () => void navigate({ to: '/heute', search: {} });
  // Projekt des zuletzt geöffneten Inhalts merken, damit die Seitenleiste beim Schließen animiert ausblendet
  const [detailProject, setDetailProject] = useState(opened?.projectId ?? null);
  if (opened && opened.projectId !== detailProject) setDetailProject(opened.projectId);
  const openId = opened?.kind === 'task' ? opened.id : null;
  // 0.205.0 (ADR 0212): Gruppierung nach Datum oder nach Projekt; der Fokus steht immer oben
  const byProject = prefs.groupBy === 'project';
  const sections = useMemo((): Section[] => {
    const tone = (k: GroupKey): Section['tone'] => (k === 'focus' ? 'focus' : k === 'overdue' ? 'overdue' : 'plain');
    if (!byProject) return GROUPS.map((k) => ({ key: k, title: t(`myday.group.${k}` as MessageKey), tone: tone(k), rows: grouped.get(k)! })).filter((x) => x.rows.length);
    const byP = new Map<string, Row[]>();
    // in Gruppenreihenfolge einsammeln – je Projekt bleibt so die Datumsfolge (überfällig, heute, Woche …) erhalten
    for (const k of GROUPS) if (k !== 'focus') for (const r of grouped.get(k)!) (byP.get(r.projectId) ?? byP.set(r.projectId, []).get(r.projectId)!).push(r);
    const projects = [...byP.values()].sort((a, b) => a[0]!.projectName.localeCompare(b[0]!.projectName, locale));
    const focus = grouped.get('focus')!;
    return [
      ...(focus.length ? [{ key: 'focus', title: t('myday.group.focus'), tone: 'focus' as const, rows: focus }] : []),
      ...projects.map((rows) => ({ key: `p:${rows[0]!.projectId}`, title: rows[0]!.projectName, tone: 'plain' as const, color: rows[0]!.projectColor ?? 'var(--color-accent)', rows })),
    ];
  }, [grouped, byProject]);
  const flat = useMemo(() => sections.flatMap((x) => x.rows), [sections]);

  // 0.205.0 (ADR 0212) – Durcharbeiten: am breiten Bildschirm dockt die Aufgabe neben der Liste an
  const wide = useDockable();
  const docked = wide && opened?.kind === 'task';
  const openIdx = openId ? flat.findIndex((r) => r.id === openId) : -1;
  const prevRow = openIdx > 0 ? flat[openIdx - 1] : undefined;
  const nextRow = openIdx >= 0 ? flat[openIdx + 1] : undefined;
  const step = openIdx >= 0 ? { prev: prevRow && (() => openTask(prevRow, true)), next: nextRow && (() => openTask(nextRow, true)), label: t('myday.stepping') } : null;
  // j/k blättern, solange eine Aufgabe offen ist und nicht getippt wird (in der Liste blättert die Liste selbst)
  const stepRef = useRef(step);
  stepRef.current = step;
  useEffect(() => {
    if (!openId) return;
    const on = (e: globalThis.KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || (e.key !== 'j' && e.key !== 'k')) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable || el.closest('[data-day-list],[role="menu"],[role="listbox"]'))) return;
      const go = e.key === 'j' ? stepRef.current?.next : stepRef.current?.prev;
      if (go) (e.preventDefault(), go());
    };
    document.addEventListener('keydown', on);
    return () => document.removeEventListener('keydown', on);
  }, [openId]);

  // 0.205.0 – Erledigt und weiter: wird die offene Aufgabe erledigt, öffnet sich die nächste (aus dem Fokus: die nächste
  // im Fokus; ist der Fokus leer, schließt die Seitenleiste und der Tagesplan meldet sich)
  const lastSeen = useRef<{ id: string; next?: Row; prev?: Row; focus: boolean } | null>(null);
  useEffect(() => {
    if (!openId) return void (lastSeen.current = null);
    const i = flat.findIndex((r) => r.id === openId);
    if (i >= 0) return void (lastSeen.current = { id: openId, next: flat[i + 1], prev: flat[i - 1], focus: inFocus(flat[i]!, now) });
    const l = lastSeen.current;
    lastSeen.current = null;
    if (!l || l.id !== openId || !all.done.some((d) => d.id === openId)) return;
    const live = (r?: Row) => r && flat.some((x) => x.id === r.id) && (!l.focus || inFocus(r, now)) ? r : undefined;
    const target = live(l.next) ?? live(l.prev);
    if (target) {
      openTask(target, true);
      toast(t('myday.doneNext', { title: target.title }));
    } else closeDetail();
  }, [flat, openId, all.done]); // eslint-disable-line react-hooks/exhaustive-deps

  // 0.205.0 – Jetzt dran: gilt nur heute und nur, solange die Aufgabe offen in Mein Tag steht
  const current = prefs.current && prefs.current.day === now ? (flat.find((r) => r.id === prefs.current!.taskId) ?? null) : null;
  const currentDone = !!prefs.current && all.done.some((d) => d.id === prefs.current!.taskId);
  useEffect(() => {
    if (currentDone) setCurrent(prefs, null, now);
  }, [currentDone]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggleCurrent = (x: Row) => setCurrent(prefs, current?.id === x.id ? null : x, now);
  const evening = useAfterHour(16);

  const b = blocksQ.data;
  const agendaKey = (x: { kind: string; id: string }) => `agenda:${x.kind}:${x.id}`;
  const agenda = (b?.agenda ?? []).filter((x) => !hiddenP.has(x.projectId) && !hiddenToday.has(agendaKey(x)));
  const waiting = (b?.waiting ?? []).filter((x) => !hiddenP.has(x.projectId) && !hiddenToday.has(`waiting:${x.kind}:${x.id}`));
  const recent = (b?.recent ?? []).filter((x) => !hiddenP.has(x.projectId));
  const filteredOut = all.open.filter((x) => hiddenP.has(x.projectId)).length + (b?.agenda ?? []).filter((x) => hiddenP.has(x.projectId)).length + (b?.waiting ?? []).filter((x) => hiddenP.has(x.projectId)).length;
  const knownProjects = [...new Map([...(q.data?.projects ?? []).map((p) => [p.id, p.name] as const), ...[...(b?.agenda ?? []), ...(b?.waiting ?? []), ...(b?.recent ?? [])].map((x) => [x.projectId, x.projectName] as const), ...prefs.hiddenProjects.map((id) => [id, names.get(id)?.name ?? '…'] as const)])].map(([id, name]) => ({ id, name: names.get(id)?.name ?? name }));
  const hiddenNames = prefs.hiddenProjects.map((id) => names.get(id)?.name ?? knownProjects.find((p) => p.id === id)?.name ?? '…');
  const on = (k: MyDayBlock) => prefs.blocks.some((x) => x.key === k && x.on);
  const timedToday = agenda.filter((x) => x.kind === 'event').length;
  const planOffer = on('agenda') && on('focus') && timedToday > 0 && grouped.get('focus')!.length === 0 && !planDone && !pick && open.some((x) => !x.pinned) && !hiddenToday.has('plan');
  const me_ = me?.user.id ?? '';
  // Wiederholungen nach einem Fehler halten den Tag nicht auf (dann Fehler mit „Erneut versuchen“)
  const blocksFailed = !b && (blocksQ.isError || blocksQ.failureCount > 0);
  const dayReady = !!q.data && (!blocksQ.isPending || blocksFailed);


  const focusBlock = (
    <div key="focus" data-day-block="focus" className="space-y-4">
      {planDone && !pick && (
        <section role="status" data-plan-done="" className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 dark:border-emerald-900 dark:bg-emerald-950/40">
          <p className="font-medium text-emerald-900 dark:text-emerald-200">{t('myday.planDone')}</p>
          <p className="mt-1 text-sm text-emerald-900/80 dark:text-emerald-200/80">{t('myday.planDoneHint', { n: focusDone })}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setPick('today')}>
              {t('myday.pickMore')}
            </Button>
            <Button variant="ghost" onClick={() => setPick('tomorrow')}>
              {t('myday.pickTomorrow')}
            </Button>
          </div>
        </section>
      )}
      {pick && (
        <p className="flex flex-wrap items-center gap-2 rounded-xl bg-zinc-100 px-3 py-2 text-sm dark:bg-zinc-900">
          <span className="flex-1">{pick === 'today' ? t('myday.pickingToday') : t('myday.pickingTomorrow')}</span>
          <Button variant="ghost" onClick={() => setPick(null)}>
            {t('common.done')}
          </Button>
        </p>
      )}
      {forTomorrow > 0 && <p className="text-xs text-zinc-500">{t('myday.forTomorrow', { n: forTomorrow })}</p>}
      {current && <NowCard x={current} onOpen={() => openTask(current)} onClear={() => setCurrent(prefs, null, now)} />}
      {evening && !pick && grouped.get('focus')!.length > 0 && !hiddenToday.has('close') && (
        <CloseDay n={grouped.get('focus')!.length} onAll={() => focusToTomorrow(grouped.get('focus')!, now)} onLater={() => hideToday(me_, 'close')} />
      )}
      {!q.data ? (
        <p className="text-sm text-zinc-500">{t('common.loading')}</p>
      ) : flat.length === 0 ? (
        <p className="text-sm text-zinc-500">{t('myday.empty')}</p>
      ) : (
        <DayRows
          compact={prefs.compact}
          sections={sections}
          flat={flat}
          onOpen={openTask}
          openId={openId}
          following={docked}
          currentId={current?.id ?? null}
          onCurrent={toggleCurrent}
          hideProject={byProject}
          now={now}
          pick={pick ? (pick === 'today' ? now : tomorrow) : null}
          onReorder={(ids) => {
            setOrder(ids);
            saveOrder(ids);
          }}
        />
      )}
    </div>
  );
  const doneList = (
    <ul className="mt-2 divide-y divide-zinc-100 dark:divide-zinc-800">
      {rows(done).map((x) => (
        <li key={x.id} className="flex items-center gap-1 py-0.5">
          <label className="flex size-11 shrink-0 items-center justify-center">
            <input type="checkbox" checked onChange={() => void setCompleted(x, false).catch(() => {})} aria-label={t('task.toggle', { title: x.title })} className="size-5 accent-[var(--color-accent)]" />
          </label>
          <button type="button" onClick={() => openTask(x)} className="min-h-11 min-w-0 flex-1 truncate text-left text-zinc-400 line-through">
            {x.title}
          </button>
          <span className="flex max-w-[40%] shrink-0">
            <ProjectChip name={x.projectName} color={x.projectColor} />
          </span>
        </li>
      ))}
    </ul>
  );
  const blockOf = (k: MyDayBlock) =>
    k === 'focus'
      ? focusBlock
      : k === 'agenda'
        ? agenda.length > 0 && <AgendaBlock key="agenda" items={agenda} compact={prefs.compact} onHide={(x) => hideToday(me_, agendaKey(x))} />
        : k === 'waiting'
          ? waiting.length > 0 && <WaitingBlock key="waiting" items={waiting} onHide={(x) => hideToday(me_, `waiting:${x.kind}:${x.id}`)} />
          : k === 'recent'
            ? recent.length > 0 && <RecentBlock key="recent" items={recent} />
            : done.length > 0 && (
                // Heute geschafft: ruhiger Rückblick auf eigene Arbeit – keine Rangliste, keine Quote
                <section key="done" aria-label={t('dayb.block.done')} data-day-block="done">
                  <h2 className="text-sm font-semibold text-zinc-600 dark:text-zinc-400">
                    {t('dayb.block.done')} <span className="font-normal text-zinc-500">{done.length}</span>
                  </h2>
                  {doneList}
                </section>
              );
  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <header className="space-y-1 border-b border-zinc-200 pb-4 dark:border-zinc-700">
        <div className="flex items-center gap-3">
          <h1 className="flex flex-1 items-center gap-2 text-2xl font-semibold">
            <Sun className="size-6 text-[var(--color-accent-text)]" aria-hidden /> {lively && me ? greeting(me.user.name) : t('myday.title')}
          </h1>
          {/* ADR 0245: the day as a ring – done today of (done today + focus, overdue and due today) */}
          {dayReady && dayTotal > 0 && (
            <span className="flex items-center gap-2" data-day-ring={`${done.length}/${dayTotal}`}>
              <span className="hidden whitespace-pre-line text-right text-xs leading-tight text-zinc-500 sm:block">{t('myday.ringLabel')}</span>
              <Ring value={done.length} max={dayTotal} size={52} stroke={6} label={t('myday.ringAlt', { done: done.length, n: dayTotal })}>
                <span className="text-xs font-semibold leading-none tabular-nums">
                  <Num value={done.length} />
                  <span className="font-normal text-zinc-500">/{dayTotal}</span>
                </span>
              </Ring>
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <p className="flex-1 text-sm text-zinc-500" data-day-summary="">
            {new Date().toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long' })}
            {/* ADR 0248: one friendly sentence about the day (lively style) */}
            {lively && dayReady && <span className="font-medium text-zinc-700 dark:text-zinc-300"> · {dayTotal === 0 ? t('myday.sumFree') : done.length >= dayTotal ? t('myday.sumDone') : t('myday.sumLeft', { n: dayTotal - done.length })}</span>}
          </p>
          {/* 0.157: Knopf steht von Anfang an (kein späteres Einschieben); bereit, sobald die Einstellungen da sind */}
          {!planningView && (
            <span role="group" aria-label={t('myday.groupBy')} className="inline-flex rounded-lg border border-zinc-200 p-0.5 dark:border-zinc-700" data-day-groupby={byProject ? 'project' : 'date'}>
              {(['date', 'project'] as const).map((g) => (
                <button
                  key={g}
                  type="button"
                  disabled={!b}
                  aria-pressed={(g === 'project') === byProject}
                  onClick={() => setGroupBy(prefs, g, now)}
                  className={`min-h-10 rounded-md px-3 text-sm ${(g === 'project') === byProject ? 'bg-zinc-100 font-medium dark:bg-zinc-800' : 'text-zinc-600 hover:bg-zinc-50 dark:text-zinc-400 dark:hover:bg-zinc-900'}`}
                >
                  {t(g === 'date' ? 'myday.byDate' : 'myday.byProject')}
                </button>
              ))}
            </span>
          )}
          <CustomizeButton disabled={!b} onClick={() => setCustomize(true)} />
        </div>
      </header>
      <div className="flex gap-2"><Button aria-pressed={!planningView} onClick={()=>setPlanningView(false)}>{t('myday.overview')}</Button><Button aria-pressed={planningView} onClick={()=>setPlanningView(true)}>{t('myday.planning')}</Button></div>
      {planningView ? <Suspense fallback={<ViewSkeleton kind="list" />}><PlanningView /></Suspense> : <>
      {me && <AddForToday userId={me.user.id} />}
      {dayReady && <FilterNotice names={hiddenNames} hiddenCount={filteredOut} onClear={() => void saveDayPrefs({ ...prefs, hiddenProjects: [] }, now)} />}
      {dayReady && planOffer && <PlanPrompt events={timedToday} onPick={() => setPick('today')} onDismiss={() => hideToday(me_, 'plan')} />}
      {dayReady && q.data && q.data.mentions.length > 0 && <Mentions items={q.data.mentions} me={me_} />}
      {/* 0.157 (ADR 0163): Reihenfolge und Bausteine stehen erst fest, wenn Aufgaben UND Einstellungen da sind – vorher
          die Ladestruktur, damit keine Agenda nachträglich vor eine schon bediente Aufgabenliste rutscht */}
      {!q.data && (q.isError || q.failureCount > 0) ? (
        <LoadError onRetry={() => void q.refetch()} />
      ) : !dayReady ? (
        <ViewSkeleton kind="list" />
      ) : (
        <div className={prefs.compact ? 'space-y-4' : 'space-y-6'} data-day-compact={prefs.compact ? '' : undefined}>
          {(q.isRefetchError || blocksQ.isRefetchError) && <StaleNotice onRetry={() => void Promise.all([q.refetch(), blocksQ.refetch()])} />}
          {blocksFailed && <LoadError onRetry={() => void blocksQ.refetch()} />}
          {prefs.blocks.filter((x) => x.on).map((x) => blockOf(x.key))}
        </div>
      )}
      {!on('done') && done.length > 0 && (
        <div>
          <Button variant="ghost" aria-expanded={showDone} onClick={() => setShowDone((v) => !v)}>
            {showDone ? t('myday.hideDone') : t('myday.showDone', { n: done.length })}
          </Button>
          {showDone && doneList}
        </div>
      )}
      {customize && b && <CustomizeDay prefs={prefs} projects={knownProjects} day={now} onClose={() => setCustomize(false)} />}</>}
      {detailProject && (
        <Suspense fallback={null}>
          <DayDetail key={detailProject} projectId={detailProject} open={opened} step={step} />
        </Suspense>
      )}
    </div>
  );
}

/** Projektnamen aus den Projektkarten aller Workspaces (auch für Projekte ohne Treffer, z. B. beim Anlegen) */
function useProjectNames() {
  const me = useMe().data;
  const cards = useQueries({
    queries: (me?.workspaces ?? []).map((w) => ({
      queryKey: keys.projectCards(w.id),
      queryFn: () => api.get<{ items: ProjectCardDto[] }>(`/api/workspaces/${w.id}/projects`),
    })),
  });
  const day = useMyDay().data;
  return useMemo(() => {
    const m = new Map<string, { name: string; color: string | null }>();
    for (const c of cards) for (const p of c.data?.items ?? []) m.set(p.id, { name: p.name, color: p.color });
    for (const p of day?.projects ?? []) m.set(p.id, { name: p.name, color: p.color });
    return m;
  }, [cards.map((c) => c.dataUpdatedAt).join(','), day]); // eslint-disable-line react-hooks/exhaustive-deps
}

function useAllProjects(): ProjectCardDto[] {
  const me = useMe().data;
  const cards = useQueries({
    queries: (me?.workspaces ?? []).map((w) => ({
      queryKey: keys.projectCards(w.id),
      queryFn: () => api.get<{ items: ProjectCardDto[] }>(`/api/workspaces/${w.id}/projects`),
    })),
  });
  return cards.flatMap((c) => c.data?.items ?? []);
}

/**
 * Anzeige = Serverstand + offene Änderungen aus dem Ausgangskorb, projektübergreifend. Neu aus Mein Tag Angelegtes
 * (vorgemerkt) erscheint sofort; Erledigtes wandert nach „heute erledigt“.
 */
function withPending(items: MyTaskDto[], doneToday: MyTaskDto[], pending: OutboxEntry[]) {
  if (!pending.length) return { open: items, done: doneToday };
  const created = pending
    .filter((e) => e.kind === 'task.create' && e.overlay?.type === 'create' && (e.overlay.tasks[0] as Partial<MyTaskDto>)?.pinned)
    .flatMap((e) => (e.overlay as { tasks: TaskDto[] }).tasks as MyTaskDto[]);
  const all = applyOverlays([...items, ...doneToday], pending.filter((e) => e.overlay?.type !== 'create')) as MyTaskDto[];
  const merged = [...all, ...created.map((c) => ({ ...c, listName: null }))];
  return {
    open: merged.filter((x) => !x.completedAt && (x.pinned || x.assigneeIds.length > 0)),
    done: merged.filter((x) => x.completedAt),
  };
}

function ProjectChip({ name, color, list, wide }: { name: string; color: string | null; list?: string | null; wide?: boolean }) {
  return (
    <span className={`flex ${wide ? 'max-w-full px-0' : 'max-w-full px-1'} min-w-0 shrink-0 items-center gap-1 truncate text-xs text-zinc-500`}>
      <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: color ?? 'var(--color-accent)' }} />
      <span className="truncate">
        {name}
        {list ? ` · ${list}` : ''}
      </span>
    </span>
  );
}

/** Neue Aufgabe für heute – Projekt wählen (zuletzt genutztes vorausgewählt), wird mir zugewiesen und vorgemerkt */
function AddForToday({ userId }: { userId: string }) {
  const projects = useAllProjects().filter((p) => !p.archived);
  const [projectId, setProjectId] = useState<string>(() => storage.get<string>('werft.myday.project') ?? '');
  const [title, setTitle] = useState('');
  const chosen = projects.find((p) => p.id === projectId) ?? projects[0];
  // Listenwahl (P9) nur, wenn das gewählte Projekt mehrere Listen hat (Regel R6)
  const snap = useProjectSnapshot(chosen?.id ?? '', !!chosen);
  const lists = (snap.data?.lists ?? []).filter((l) => !l.id.startsWith('tmp-'));
  const listKey = `werft.myday.list.${chosen?.id}`;
  const [listId, setListId] = useState<string>('');
  const remembered = listId || storage.get<string>(listKey) || '';
  const chosenList = lists.length > 1 ? (lists.find((l) => l.id === remembered) ?? lists[0]) : undefined;
  // 0.313: Datum am Titelende wie in der Projektliste
  const calendar = useWorkCalendar(chosen?.id ?? '');
  const [keepText, setKeepText] = useState<string | null>(null);
  const due = title.trim() && keepText !== title ? splitDueSuffix(title, calendar.today, calendar.isHoliday) : null;
  if (!chosen) return null;
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const v = title.trim();
        if (!v) return;
        setTitle('');
        storage.set('werft.myday.project', chosen.id);
        if (chosenList) storage.set(listKey, chosenList.id);
        setKeepText(null);
        void createTask(chosen.id, chosenList?.id ?? '', due ? due.title : v, { myDay: { userId }, ...(due ? { dueDate: due.dueDate } : {}) }).catch(() => {});
      }}
    >
      <input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder={t('myday.add')}
        aria-label={t('myday.add')}
        className="min-h-11 min-w-0 flex-1 rounded-lg border border-zinc-300 bg-white px-3 text-sm dark:border-zinc-700 dark:bg-zinc-900"
      />
      <select
        aria-label={t('myday.project')}
        value={chosen.id}
        onChange={(e) => {
          setProjectId(e.target.value);
          setListId('');
        }}
        className="min-h-11 max-w-[45%] rounded-lg border border-zinc-300 bg-white px-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
      >
        {projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      {chosenList && (
        <select
          aria-label={t('myday.list')}
          value={chosenList.id}
          onChange={(e) => setListId(e.target.value)}
          className="min-h-11 max-w-[45%] rounded-lg border border-zinc-300 bg-white px-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
        >
          {lists.map((l) => (
            <option key={l.id} value={l.id}>
              {listName(l)}
            </option>
          ))}
        </select>
      )}
      {due && (
        <p className="flex w-full flex-wrap items-center gap-x-2 px-1 text-xs text-zinc-500" aria-live="polite" data-quick-due="">
          <span>{t('task.addDue', { day: formatDue(due.dueDate), phrase: due.phrase })}</span>
          <button type="button" onClick={() => setKeepText(title)} className="min-h-8 rounded-md px-1 font-medium text-[var(--color-accent-text)] hover:underline">
            {t('task.addDueKeep')}
          </button>
        </p>
      )}
    </form>
  );
}

function Mentions({ items, me }: { items: NotificationDto[]; me: string }) {
  const navigate = useNavigate();
  const [replying, setReplying] = useState<string | null>(null);
  return (
    <section aria-label={t('myday.mentions')} className="space-y-1" data-day-mentions="">
      <h2 className="flex items-center gap-1 text-sm font-semibold text-zinc-600 dark:text-zinc-400">
        <AtSign className="size-4" aria-hidden /> {t('myday.mentions')} <span className="font-normal text-zinc-500">{items.length}</span>
      </h2>
      <ul>
        {items.map((n) => (
          <li key={n.id} data-mention={n.id}>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  markRead([n.id]);
                  if (n.taskId) void navigate({ to: '/heute', search: dayTaskSearch(n.projectId, n.taskId) });
                  else void navigate({ to: '/p/$projectId', params: { projectId: n.projectId }, search: {} });
                }}
                className="flex min-w-0 flex-1 items-baseline gap-2 rounded-lg px-2 py-2 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-900"
              >
                <span className="min-w-0 flex-1 truncate">
                  <span className="font-medium">{n.actorName}</span> · „{n.title}“ <span className="text-zinc-500">{n.excerpt}</span>
                </span>
                <span className="shrink-0 text-xs text-zinc-500">{formatWhen(n.createdAt)}</span>
              </button>
              {/* 0.205.0 (ADR 0212): direkt antworten – als Kommentar an der Aufgabe */}
              {n.taskId && replying !== n.id && (
                <Button variant="ghost" onClick={() => setReplying(n.id)} data-mention-reply="">
                  {t('myday.reply')}
                </Button>
              )}
            </div>
            {n.taskId && replying === n.id && <ReplyForm n={n} me={me} onDone={() => setReplying(null)} />}
          </li>
        ))}
      </ul>
    </section>
  );
}

function ReplyForm({ n, me, onDone }: { n: NotificationDto; me: string; onDone: () => void }) {
  const [text, setText] = useState('');
  const send = () => {
    const body = text.trim();
    if (!body || !n.taskId) return;
    void import('../project/commentActions.js').then((m) => {
      // die erwähnende Person zurück erwähnen – sie erfährt so von der Antwort
      m.addComment(n.projectId, n.taskId!, me, n.actorId && n.actorId !== me ? `<@${n.actorId}> ${body}` : body);
      markRead([n.id]);
      toast(t('myday.replySent'));
      onDone();
    });
  };
  return (
    <form
      className="mb-2 ml-2 space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <textarea
        autoFocus
        rows={2}
        value={text}
        maxLength={10000}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) (e.preventDefault(), send());
          if (e.key === 'Escape') (e.preventDefault(), onDone());
        }}
        aria-label={t('myday.replyLabel', { name: n.actorName ?? '' })}
        className="w-full rounded-lg border border-zinc-300 bg-white p-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
      />
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={!text.trim()}>
          {t('myday.replySend')}
        </Button>
        <Button variant="ghost" onClick={onDone}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  );
}

/** 0.205.0 (ADR 0212): „Jetzt dran“ – die eine Aufgabe, an der ich gerade sitze; mit Timer, wenn das Projekt Zeit erfasst */
function NowCard({ x, onOpen, onClear }: { x: Row; onOpen: () => void; onClear: () => void }) {
  const snap = useProjectSnapshot(x.projectId);
  const withTime = !!snap.data?.project.tools.includes('time');
  return (
    <section aria-label={t('myday.current')} data-day-now="" className="space-y-2 rounded-xl border-2 border-[var(--color-accent)] bg-white p-3 dark:bg-zinc-950">
      <p className="text-xs font-semibold tracking-wide text-[var(--color-accent-text)] uppercase">{t('myday.current')}</p>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex size-11 shrink-0 cursor-pointer items-center justify-center">
          <input type="checkbox" checked={false} onChange={() => void setCompleted(x, true).catch(() => {})} aria-label={t('task.toggle', { title: x.title })} className="size-5 accent-[var(--color-accent)]" />
        </label>
        <button type="button" onClick={onOpen} className="min-h-11 min-w-0 flex-1 text-left font-medium hover:underline">
          <span className="block truncate">{x.title}</span>
          <ProjectChip name={x.projectName} color={x.projectColor} list={x.listName} wide />
        </button>
        <Button variant="ghost" onClick={onClear} data-now-clear="">
          {t('myday.currentClear')}
        </Button>
      </div>
      {withTime && (
        <Suspense fallback={null}>
          <TaskTime task={x} />
        </Suspense>
      )}
    </section>
  );
}

/** 0.205.0 (ADR 0212): Tagesabschluss – ab dem Nachmittag, solange noch etwas im Fokus steht */
function CloseDay({ n, onAll, onLater }: { n: number; onAll: () => void; onLater: () => void }) {
  return (
    <section role="status" data-day-close="" className="rounded-xl border border-zinc-200 bg-zinc-50 p-4 dark:border-zinc-800 dark:bg-zinc-900">
      <p className="font-medium">{t('myday.closeTitle')}</p>
      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{n === 1 ? t('myday.closeText1') : t('myday.closeText', { n })}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="secondary" onClick={onAll}>
          {t('myday.closeAll')}
        </Button>
        <Button variant="ghost" onClick={onLater}>
          {t('myday.closeLater')}
        </Button>
      </div>
    </section>
  );
}

/** Ist es (Ortszeit) schon nach `hour` Uhr? Schaltet von selbst um. */
function useAfterHour(hour: number): boolean {
  const [after, setAfter] = useState(() => new Date().getHours() >= hour);
  useEffect(() => {
    if (after) return;
    const at = new Date();
    at.setHours(hour, 0, 0, 0);
    const id = setTimeout(() => setAfter(true), Math.max(0, at.getTime() - Date.now()));
    return () => clearTimeout(id);
  }, [after, hour]);
  // nach Mitternacht wieder „vor“ der Stunde
  useEffect(() => {
    const on = () => setAfter(new Date().getHours() >= hour);
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, [hour]);
  return after;
}

type Section = { key: string; title: string; tone: 'focus' | 'overdue' | 'plain'; rows: Row[]; color?: string };

/**
 * Gruppen mit Tastatur wie in der Liste: ↑/↓, Leertaste erledigt, Enter öffnet, f Termin, h vormerken; 0.205.0: m/w/o
 * verschieben, n „Jetzt dran“. Ist eine Aufgabe angedockt offen (`following`), öffnet das Blättern in der Liste die
 * jeweils gewählte Aufgabe gleich mit.
 */
function DayRows({
  sections,
  flat,
  onOpen,
  openId,
  following,
  currentId,
  onCurrent,
  hideProject,
  now,
  pick,
  onReorder,
  compact,
}: {
  sections: Section[];
  flat: Row[];
  onOpen: (t: Row, replace?: boolean) => void;
  openId: string | null;
  following: boolean;
  currentId: string | null;
  onCurrent: (x: Row) => void;
  hideProject: boolean;
  now: string;
  pick: string | null;
  onReorder: (ids: string[]) => void;
  compact?: boolean;
}) {
  const focusIds = (sections.find((x) => x.key === 'focus')?.rows ?? []).map((x) => x.id);
  const moveFocus = (id: string, to: number) => {
    const from = focusIds.indexOf(id);
    if (from < 0 || to < 0 || to >= focusIds.length || from === to) return;
    const ids = [...focusIds];
    ids.splice(to, 0, ...ids.splice(from, 1));
    onReorder(ids);
    focus(id);
  };
  const sensors = useDragSensors();
  const [active, setActive] = useState<string | null>(null);
  const [picker, setPicker] = useState<{ id: string; kind: PickerKind } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const tabbable = openId && flat.some((x) => x.id === openId) ? openId : active && flat.some((x) => x.id === active) ? active : flat[0]?.id;
  const focus = (id: string | undefined, follow = false) => {
    if (!id) return;
    setActive(id);
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(id)}"]`)?.focus());
    const row = follow && following ? flat.find((r) => r.id === id) : undefined;
    if (row && !row.id.startsWith('tmp-')) onOpen(row, true);
  };
  function onKeyDown(e: KeyboardEvent<HTMLLIElement>, x: Row) {
    if (e.target !== e.currentTarget) return;
    const i = flat.findIndex((r) => r.id === x.id);
    const pendingRow = x.id.startsWith('tmp-');
    let handled = true;
    // AF16: Fokus per Tastatur ordnen (Alt+Pfeil) – gleiches Ergebnis wie Ziehen
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && focusIds.includes(x.id)) moveFocus(x.id, focusIds.indexOf(x.id) + (e.key === 'ArrowUp' ? -1 : 1));
    else if (e.key === 'ArrowDown' || e.key === 'j') focus(flat[Math.min(flat.length - 1, i + 1)]?.id, true);
    else if (e.key === 'ArrowUp' || e.key === 'k') focus(flat[Math.max(0, i - 1)]?.id, true);
    else if (pendingRow) handled = false;
    else if (e.key === ' ' || e.key === 'x') {
      focus(flat[i + 1]?.id ?? flat[i - 1]?.id);
      void setCompleted(x, true).catch(() => {});
    } else if (e.key === 'Enter') onOpen(x);
    else if (e.key === 'f') setPicker({ id: x.id, kind: 'due' });
    else if (e.key === 'h') setPinned(x, !x.pinned);
    else if (e.key === 'm' || e.key === 'w' || e.key === 'o') {
      focus(flat[i + 1]?.id ?? flat[i - 1]?.id);
      reschedule(x, e.key === 'm' ? 'tomorrow' : e.key === 'w' ? 'monday' : 'none', now);
    } else if (e.key === 'n') onCurrent(x);
    else handled = false;
    if (handled) e.preventDefault();
  }
  return (
    <div ref={root} className={compact ? 'space-y-3' : 'space-y-6'} data-day-list="">
      <p id="myday-keys" className="sr-only">
        {t('myday.keys')}
      </p>
      {sections.map((sec) => {
        const k = sec.key;
        const list = sec.rows;
        const rowsOf = list.map((x, idx) => (
          <DayRow
            key={x.id}
            x={x}
            tabbable={x.id === tabbable}
            open={x.id === openId}
            current={x.id === currentId}
            onCurrent={() => onCurrent(x)}
            hideProject={hideProject && k !== 'focus'}
            picker={picker?.id === x.id ? picker.kind : null}
            onPicker={(kind) => {
              setPicker(kind ? { id: x.id, kind } : null);
              if (!kind) focus(x.id);
            }}
            onFocus={() => setActive(x.id)}
            onKeyDown={(e) => onKeyDown(e, x)}
            onOpen={() => onOpen(x)}
            overdueDays={x.dueDate && x.dueDate < now ? daysBetween(x.dueDate, now) : 0}
            focus={k === 'focus' ? { index: idx, count: list.length, move: (to) => moveFocus(x.id, to) } : undefined}
            pick={k !== 'focus' ? pick : null}
            now={now}
            compact={compact}
          />
        ));
        return (
          <section key={k} aria-label={sec.title} data-group={k.startsWith('p:') ? 'project' : k}>
            <h2 className={`mb-1 flex items-center text-sm font-semibold ${sec.tone === 'overdue' ? 'text-red-700 dark:text-red-400' : sec.tone === 'focus' ? 'text-[var(--color-accent-text)]' : 'text-zinc-600 dark:text-zinc-400'}`}>
              {sec.tone === 'focus' && <Sun className="mr-1 inline size-4" aria-hidden />}
              {sec.color && <span aria-hidden className="mr-2 size-2 shrink-0 rounded-full" style={{ background: sec.color }} />}
              <span className="truncate">{sec.title}</span>&nbsp;<span className="font-normal text-zinc-500">{list.length}</span>
            </h2>
            {k === 'focus' ? (
              <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                onDragEnd={(e) => {
                  if (!e.over || e.active.id === e.over.id) return;
                  moveFocus(String(e.active.id), focusIds.indexOf(String(e.over.id)));
                }}
              >
                <SortableContext items={focusIds} strategy={verticalListSortingStrategy}>
                  <ul aria-describedby="myday-keys" className="divide-y divide-zinc-100 dark:divide-zinc-800">
                    {rowsOf}
                  </ul>
                </SortableContext>
              </DndContext>
            ) : (
              <ul aria-describedby="myday-keys" className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {rowsOf}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}

const DayRow = memo(function DayRow(p: {
  x: Row;
  tabbable: boolean;
  /** 0.205.0: gerade in der Seitenleiste offen */
  open: boolean;
  /** 0.205.0: „Jetzt dran“ */
  current: boolean;
  onCurrent: () => void;
  /** 0.205.0: nach Projekt gruppiert – das Projekt steht schon in der Überschrift */
  hideProject: boolean;
  picker: PickerKind | null;
  onPicker: (k: PickerKind | null) => void;
  onFocus: () => void;
  onKeyDown: (e: KeyboardEvent<HTMLLIElement>) => void;
  onOpen: () => void;
  overdueDays: number;
  /** im Tagesfokus: Stelle und Verschieben (AF16) */
  focus?: { index: number; count: number; move: (to: number) => void };
  /** bewusst weitere wählen: Tag, für den vorgemerkt wird */
  pick: string | null;
  now: string;
  /** 0.156: kompakte Darstellung – ohne Zusatzzeilen (Übergeordnete Aufgabe, Projekt unter dem Titel) */
  compact?: boolean;
}) {
  const { x } = p;
  const pending = x.id.startsWith('tmp-');
  const sortable = useSortable({ id: x.id, disabled: !p.focus || pending });
  const style = p.focus ? { transform: DndCSS.Transform.toString(sortable.transform), transition: sortable.transition } : undefined;
  const tomorrow = addDays(p.now, 1);
  const navigate = useNavigate();
  // AF03: Angaben öffnen die Aufgabe im passenden Bereich (Kommentare) bzw. kleine Arbeitsräume
  const openIn = (id: string, tab?: TaskDetailTab) => void navigate({ to: '/heute', search: dayTaskSearch(x.projectId, id, tab) });
  return (
    <li
      ref={p.focus ? sortable.setNodeRef : undefined}
      style={style}
      {...(p.focus ? sortable.listeners : {})}
      data-task-id={x.id}
      tabIndex={p.tabbable ? 0 : -1}
      onFocus={(e) => e.target === e.currentTarget && p.onFocus()}
      onKeyDown={p.onKeyDown}
      aria-label={x.title}
      aria-current={p.open ? 'true' : undefined}
      data-open={p.open ? '' : undefined}
      className={`flex items-center gap-1 rounded-lg py-0.5 outline-none transition-colors duration-150 ${p.open ? 'bg-[color-mix(in_srgb,var(--color-accent)_10%,transparent)] ring-1 ring-[color-mix(in_srgb,var(--color-accent)_35%,transparent)]' : ''} hover:bg-zinc-50 focus-visible:bg-zinc-100 focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] motion-reduce:transition-none dark:hover:bg-zinc-900/60 dark:focus-visible:bg-zinc-900`}
    >
      <label className="flex size-11 shrink-0 cursor-pointer items-center justify-center">
        <input
          type="checkbox"
          tabIndex={-1}
          checked={false}
          disabled={pending}
          onChange={() => void setCompleted(x, true).catch(() => {})}
          aria-label={t('task.toggle', { title: x.title })}
          className="size-5 cursor-pointer accent-[var(--color-accent)]"
        />
      </label>
      <button type="button" tabIndex={-1} disabled={pending} onClick={p.onOpen} className={`min-h-11 min-w-0 flex-1 text-left ${pending ? 'opacity-60' : ''}`}>
        <span className="block truncate">
          {p.current && <span className="mr-1 rounded bg-[var(--color-accent)] px-1 text-xs font-medium text-white" data-current-mark="">{t('myday.currentMark')}</span>}
          {x.pinned && x.pinnedFor && x.pinnedFor > p.now && <span className="mr-1 rounded bg-zinc-100 px-1 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">{t('myday.tomorrowMark')}</span>}
          {x.title}
          {/* Unteraufgabe: wozu sie gehört (Paket P8) */}
          {x.parentTitle && !p.compact && <span className="ml-2 text-xs text-zinc-500">↳ {x.parentTitle}</span>}
        </span>
        {/* Etappe D: am schmalen Handy steht das Projekt unter dem Titel – sonst bleibt vom Titel nur „A…“ */}
        <span className={p.compact || p.hideProject ? 'hidden' : 'block sm:hidden'}>
          <ProjectChip name={x.projectName} color={x.projectColor} list={x.listName} wide />
        </span>
      </button>
      <span className={p.hideProject ? 'hidden' : 'hidden max-w-[40%] shrink-0 sm:flex'}>
        <ProjectChip name={x.projectName} color={x.projectColor} list={x.listName} />
      </span>
      {p.pick && !pending && !(x.pinned && (x.pinnedFor ?? p.now) === p.pick) && (
        <Button variant="secondary" onClick={() => setPinned(x, true, p.pick === p.now ? null : p.pick)} aria-label={t(p.pick === p.now ? 'myday.pinNamed' : 'myday.pinTomorrowNamed', { title: x.title })}>
          {p.pick === p.now ? t('myday.pinShort') : t('myday.pinTomorrowShort')}
        </Button>
      )}
      {!pending && <TaskMeta task={x} members={NO_MEMBERS} picker={p.picker} onPicker={p.onPicker} onOpen={openIn} compact hidePeople />}
      {!pending && (
        <Menu label={t('task.menu', { title: x.title })} trigger={<MoreHorizontal className="size-5" aria-hidden />}>
          {() => (
            <>
              <MenuItem onSelect={p.onOpen}>{t('task.open')}</MenuItem>
              <MenuItem onSelect={p.onCurrent}>{p.current ? t('myday.currentClear') : t('myday.currentSet')}</MenuItem>
              <MenuItem onSelect={() => setTimeout(() => p.onPicker('due'), 0)}>{t('due.set')}</MenuItem>
              <MenuItem onSelect={() => reschedule(x, 'tomorrow', p.now)}>{t('myday.toTomorrow')}</MenuItem>
              <MenuItem onSelect={() => reschedule(x, 'monday', p.now)}>{t('myday.toMonday')}</MenuItem>
              {x.dueDate && <MenuItem onSelect={() => reschedule(x, 'none', p.now)}>{t('myday.clearDue')}</MenuItem>}
              {(!x.pinned || (x.pinnedFor && x.pinnedFor > p.now)) && <MenuItem onSelect={() => setPinned(x, true)}>{t('myday.pin')}</MenuItem>}
              {(!x.pinned || !x.pinnedFor || x.pinnedFor <= p.now) && <MenuItem onSelect={() => setPinned(x, true, tomorrow)}>{t('myday.pinTomorrow')}</MenuItem>}
              {x.pinned && <MenuItem onSelect={() => setPinned(x, false)}>{t('myday.unpin')}</MenuItem>}
              {p.focus && (
                <>
                  <MenuItem disabled={p.focus.index === 0} onSelect={() => p.focus!.move(p.focus!.index - 1)}>
                    {t('myday.up')}
                  </MenuItem>
                  <MenuItem disabled={p.focus.index >= p.focus.count - 1} onSelect={() => p.focus!.move(p.focus!.index + 1)}>
                    {t('myday.down')}
                  </MenuItem>
                </>
              )}
            </>
          )}
        </Menu>
      )}
    </li>
  );
});

const NO_MEMBERS: never[] = [];

/** Fokus-Reihenfolge: eigene Ordnung (lokal sofort, sonst vom Server), danach Zeitpunkt des Vormerkens */
function focusOrder(a: MyTaskDto, b: MyTaskDto, order: string[] | null): number {
  if (order) {
    const ia = order.indexOf(a.id);
    const ib = order.indexOf(b.id);
    if (ia >= 0 || ib >= 0) return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib);
  }
  return (a.pinRank ?? 1e9) - (b.pinRank ?? 1e9) || (a.pinnedAt ?? '').localeCompare(b.pinnedAt ?? '');
}

function saveOrder(ids: string[]) {
  void api.put('/api/me/day/order', { opId: newOpId(), taskIds: ids.filter((x) => !x.startsWith('tmp-')) }).catch(() => toast(t('sync.failed', { message: t('error.generic') }), { kind: 'error' }));
}

/** Kleiner Einstieg in der Lobby und im Kopf */
export function MyDayLink() {
  return (
    <Link to="/heute" className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800" activeProps={{ className: 'bg-zinc-100 dark:bg-zinc-800' }}>
      <Sun className="size-4" aria-hidden />
      <span className="hidden sm:inline">{t('myday.title')}</span>
    </Link>
  );
}
