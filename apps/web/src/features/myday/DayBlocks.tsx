import '../../i18n/deLazy.js';
import { onlineShort } from '../schedule/OnlineJoin.js';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, BadgeCheck, CalendarClock, CheckSquare, EyeOff, FileText, Gavel, History, MessagesSquare, NotebookText, SlidersHorizontal, UserCheck } from 'lucide-react';
import { normalizeMyDayPrefs, type MyDayAgendaItemDto, type MyDayBlock, type MyDayBlocksDto, type MyDayPrefs, type MyDayWaitingDto, type RecentItemDto } from '@werft/contracts';
import { formatDue, t, today, type MessageKey } from '../../i18n/index.js';
import { api, newOpId } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button } from '../../ui/ui.js';
import { msToLocalMidnight } from '../project/stepSnooze.js';
import type { TaskDetailTab } from '../project/detailTabs.js';
import { dayDecisionSearch, dayFileSearch, dayTaskSearch } from './dayTaskLink.js';

/**
 * 0.156 (ADR 0158): Bausteine von Mein Tag – Heute eingeplant, Wartet auf mich, Weiterarbeiten – und „Mein Tag
 * anpassen“ (Ein/Aus, Reihenfolge, kompakt, Projektfilter; je Konto). Nur gefüllte Bausteine erscheinen. Termine haben
 * keinen Aufgaben-Haken: „Für heute ausblenden“ erledigt nichts fachlich.
 */
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
export const blocksKey = (day: string) => ['inbox', 'day', 'blocks', day] as const;

export const useDayBlocks = (day: string) =>
  useQuery({
    queryKey: blocksKey(day),
    queryFn: ({ signal }) => api.get<MyDayBlocksDto>(`/api/me/day/blocks?today=${day}&tz=${encodeURIComponent(zone())}`, { signal }),
    staleTime: 15_000,
    // Rückkehr in die App aktualisiert den Tag
    refetchOnWindowFocus: true,
    // nach kurzer Netzunterbrechung wieder auf aktuellen Stand
    refetchOnReconnect: true,
  });

/** Kalendertag, der um Mitternacht und bei Rückkehr in die App neu gelesen wird (Tageswechsel ohne Neuladen) */
export function useToday(): string {
  const [, setTick] = useState(0);
  useEffect(() => {
    let timer = 0;
    const arm = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => (setTick((x) => x + 1), arm()), msToLocalMidnight() + 31_000);
    };
    const wake = () => document.visibilityState === 'visible' && (setTick((x) => x + 1), arm());
    arm();
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('focus', wake);
    };
  }, []);
  return today();
}

/* ---------- „Für heute ausblenden“ (nur dieses Gerät, nur heute, ändert nichts im Projekt) ---------- */

const listeners = new Set<() => void>();
let version = 0;
const hideKey = (me: string) => `werft.dayhide.${me}`;
function readHidden(me: string): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(hideKey(me)) ?? '{}') as Record<string, string>;
  } catch {
    return {};
  }
}
export function hideToday(me: string, key: string) {
  const day = today();
  const all = Object.fromEntries(Object.entries(readHidden(me)).filter(([, d]) => d === day));
  all[key] = day;
  try {
    localStorage.setItem(hideKey(me), JSON.stringify(all));
  } catch {
    /* ohne Speicher: nur für diese Sitzung */
  }
  version++;
  for (const l of listeners) l();
}
export function useHiddenToday(me: string, day: string): Set<string> {
  useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => version,
  );
  return new Set(Object.entries(readHidden(me)).filter(([, d]) => d === day).map(([k]) => k));
}

/* ---------- Einstellungen ---------- */

export async function saveDayPrefs(prefs: MyDayPrefs, day: string) {
  queryClient.setQueryData<MyDayBlocksDto>(blocksKey(day), (old) => (old ? { ...old, prefs } : old));
  try {
    await api.put('/api/me/day/prefs', { opId: newOpId(), prefs });
  } catch (e) {
    toast(e instanceof Error ? e.message : t('error.generic'), { kind: 'error' });
  }
  void queryClient.invalidateQueries({ queryKey: ['inbox', 'day', 'blocks'] });
}

export function CustomizeDay({ prefs, projects, day, onClose }: { prefs: MyDayPrefs; projects: { id: string; name: string }[]; day: string; onClose: () => void }) {
  const [p, setP] = useState<MyDayPrefs>(() => normalizeMyDayPrefs(prefs));
  const move = (i: number, d: -1 | 1) =>
    setP((x) => {
      const b = [...x.blocks];
      [b[i], b[i + d]] = [b[i + d]!, b[i]!];
      return { ...x, blocks: b };
    });
  const name = (k: MyDayBlock) => t(`dayb.block.${k}` as MessageKey);
  return (
    <Sheet open onClose={onClose} title={t('dayb.customize')}>
      <div className="space-y-4 text-sm" data-day-customize="">
        <p className="text-zinc-600 dark:text-zinc-400">{t('dayb.customizeHint')}</p>
        <fieldset className="space-y-1">
          <legend className="mb-1 font-semibold">{t('dayb.blocks')}</legend>
          {p.blocks.map((b, i) => (
            <div key={b.key} className="flex items-center gap-2 rounded-lg border border-zinc-200 px-2 dark:border-zinc-800" data-day-choice={b.key}>
              <label className="flex min-h-11 flex-1 items-center gap-2">
                <input type="checkbox" className="size-5" checked={b.on} onChange={(e) => setP((x) => ({ ...x, blocks: x.blocks.map((y) => (y.key === b.key ? { ...y, on: e.target.checked } : y)) }))} />
                {name(b.key)}
              </label>
              <button type="button" disabled={i === 0} onClick={() => move(i, -1)} aria-label={t('signals.up', { name: name(b.key) })} className="grid size-11 place-items-center rounded-lg hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800">
                <ArrowUp className="size-4" aria-hidden />
              </button>
              <button type="button" disabled={i === p.blocks.length - 1} onClick={() => move(i, 1)} aria-label={t('signals.down', { name: name(b.key) })} className="grid size-11 place-items-center rounded-lg hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800">
                <ArrowDown className="size-4" aria-hidden />
              </button>
            </div>
          ))}
        </fieldset>
        <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" className="size-5" checked={p.compact} onChange={(e) => setP((x) => ({ ...x, compact: e.target.checked }))} data-day-compact="" />
          {t('dayb.compact')}
        </label>
        {projects.length > 1 && (
          <fieldset className="space-y-1">
            <legend className="mb-1 font-semibold">{t('dayb.projects')}</legend>
            <p className="text-xs text-zinc-500">{t('dayb.projectsHint')}</p>
            {projects.map((pr) => (
              <label key={pr.id} className="flex min-h-11 items-center gap-2" data-day-project={pr.name}>
                <input
                  type="checkbox"
                  className="size-5"
                  checked={!p.hiddenProjects.includes(pr.id)}
                  onChange={(e) => setP((x) => ({ ...x, hiddenProjects: e.target.checked ? x.hiddenProjects.filter((y) => y !== pr.id) : [...x.hiddenProjects, pr.id] }))}
                />
                {pr.name}
              </label>
            ))}
          </fieldset>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            variant="primary"
            data-day-save=""
            onClick={() => {
              void saveDayPrefs(p, day);
              onClose();
            }}
          >
            {t('common.save')}
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              void saveDayPrefs(normalizeMyDayPrefs(null), day);
              onClose();
            }}
          >
            {t('dayb.reset')}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}

/** Ausgefilterte Projekte klar nennen – fehlende Arbeit darf nicht wie „alles erledigt“ aussehen */
export function FilterNotice({ names, hiddenCount, onClear }: { names: string[]; hiddenCount: number; onClear: () => void }) {
  if (!names.length) return null;
  return (
    <p role="status" data-day-filter="" className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100">
      <EyeOff className="size-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">{hiddenCount ? t(hiddenCount === 1 ? 'dayb.filtered1' : 'dayb.filtered', { names: names.join(', '), n: hiddenCount }) : t('dayb.filteredNone', { names: names.join(', ') })}</span>
      <Button variant="ghost" onClick={onClear} data-day-filter-clear="">
        {t('dayb.showAll')}
      </Button>
    </p>
  );
}

const Heading = ({ icon: Icon, text, n }: { icon: typeof History; text: string; n: number }) => (
  <h2 className="mb-1 flex items-center gap-1 text-sm font-semibold text-zinc-600 dark:text-zinc-400">
    <Icon className="size-4" aria-hidden /> {text} <span className="font-normal text-zinc-500">{n}</span>
  </h2>
);

const HideButton = ({ title, onHide }: { title: string; onHide: () => void }) => (
  <button type="button" onClick={onHide} aria-label={t('dayb.hide', { title })} title={t('dayb.hideHint')} className="grid size-11 shrink-0 place-items-center rounded-lg text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800">
    <EyeOff className="size-4" aria-hidden />
  </button>
);

const Chip = ({ name }: { name: string }) => <span className="max-w-[40%] shrink-0 truncate rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">{name}</span>;

/** Heute eingeplant: Ganztägiges getrennt, dann nach Uhrzeit. Kein Haken – Termine erledigt man nicht hier. */
export function AgendaBlock({ items, compact, onHide }: { items: MyDayAgendaItemDto[]; compact: boolean; onHide: (x: MyDayAgendaItemDto) => void }) {
  const allDay = items.filter((x) => x.allDay), timed = items.filter((x) => !x.allDay);
  const row = (x: MyDayAgendaItemDto) => (
    <li key={`${x.kind}:${x.id}`} data-agenda-item={x.kind} className="flex items-center gap-1">
      <span className="w-24 shrink-0 text-sm text-zinc-500 tabular-nums">{x.allDay ? t('dayb.allDay') : `${x.startTime}${x.endTime ? `–${x.endTime}` : ''}`}</span>
      <Link
        to={x.kind === 'event' ? '/p/$projectId/termine' : '/p/$projectId/einsaetze'}
        params={{ projectId: x.projectId }}
        search={(x.kind === 'event' ? { termin: x.id } : { einsatz: x.id }) as never}
        className={`min-w-0 flex-1 truncate ${compact ? 'min-h-11 py-2' : 'min-h-12 py-2'} hover:underline`}
      >
        {x.title}
        {!compact && (x.role || x.location || x.onlineUrl || x.kind === 'shift') && <span className="ml-2 text-xs text-zinc-500">{[x.kind === 'shift' ? t('dayb.shift') : x.role, x.location, onlineShort(x.onlineUrl)].filter(Boolean).join(' · ')}</span>}
      </Link>
      <Chip name={x.projectName} />
      <HideButton title={x.title} onHide={() => onHide(x)} />
    </li>
  );
  return (
    <section aria-label={t('dayb.block.agenda')} data-day-block="agenda">
      <Heading icon={CalendarClock} text={t('dayb.block.agenda')} n={items.length} />
      {allDay.length > 0 && <ul className="divide-y divide-zinc-100 dark:divide-zinc-800" data-agenda-allday="">{allDay.map(row)}</ul>}
      {timed.length > 0 && <ul className={`divide-y divide-zinc-100 dark:divide-zinc-800 ${allDay.length ? 'mt-2 border-t border-zinc-200 pt-2 dark:border-zinc-800' : ''}`}>{timed.map(row)}</ul>}
    </section>
  );
}

/**
 * Wartet auf mich: eigene Abnahmen und Entscheidungen. 0.205.0 (ADR 0212): Aufgaben, Dateien und Entscheidungen öffnen
 * sich in Mein Tag; Abnahmen lassen sich gleich hier erteilen oder mit Änderungswunsch zurückgeben.
 */
export function WaitingBlock({ items, onHide }: { items: MyDayWaitingDto[]; onHide: (x: MyDayWaitingDto) => void }) {
  const navigate = useNavigate();
  const [decided, setDecided] = useState<Set<string>>(() => new Set());
  const [changes, setChanges] = useState<string | null>(null);
  const [comment, setComment] = useState('');
  const open = (x: MyDayWaitingDto) => {
    const params = { projectId: x.projectId };
    if (x.kind === 'decision') return void navigate({ to: '/heute', search: dayDecisionSearch(x.projectId, x.id) });
    const tg = x.target!;
    if (tg.kind === 'task') void navigate({ to: '/heute', search: dayTaskSearch(x.projectId, tg.id) });
    else if (tg.kind === 'file') void navigate({ to: '/heute', search: dayFileSearch(x.projectId, tg.id) });
    else if (tg.kind === 'page') void navigate({ to: '/p/$projectId/notizen', params, search: { seite: tg.id } });
    else void navigate({ to: '/p/$projectId/freigaben', params, search: {} as never });
  };
  const decide = (x: MyDayWaitingDto, decision: 'approved' | 'changes', text?: string) => {
    void import('../approvals/approvalActions.js').then((m) => {
      m.decideApproval({ id: x.id, projectId: x.projectId, kind: (x.target?.kind ?? 'task') as never, targetId: x.target?.id ?? '' } as never, decision, text);
      setDecided((d) => new Set(d).add(x.id));
      setChanges(null);
      setComment('');
      // „Wartet auf mich“ neu laden, sobald der Ausgangskorb die Entscheidung abgegeben hat
      setTimeout(() => void queryClient.invalidateQueries({ queryKey: ['inbox', 'day', 'blocks'] }), 1500);
    });
  };
  const shown = items.filter((x) => !decided.has(x.id));
  if (!shown.length) return null;
  return (
    <section aria-label={t('dayb.block.waiting')} data-day-block="waiting">
      <Heading icon={UserCheck} text={t('dayb.block.waiting')} n={shown.length} />
      <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
        {shown.map((x) => {
          const Icon = x.kind === 'decision' ? Gavel : BadgeCheck;
          return (
            <li key={`${x.kind}:${x.id}`} data-waiting-item={x.kind}>
              <div className="flex flex-wrap items-center gap-1">
                <Icon className="mx-3 size-4 shrink-0 text-[var(--color-accent-text)]" aria-hidden />
                <button type="button" onClick={() => open(x)} className="min-h-12 min-w-0 flex-1 py-1 text-left hover:underline">
                  <span className="block truncate">{x.title}</span>
                  <span className="block text-xs text-zinc-500">{[t(x.kind === 'decision' ? 'dayb.decide' : 'dayb.approve'), x.due ? formatDue(x.due) : ''].filter(Boolean).join(' · ')}</span>
                </button>
                <Chip name={x.projectName} />
                {x.kind === 'approval' && changes !== x.id && (
                  <>
                    <Button variant="secondary" onClick={() => decide(x, 'approved')} data-waiting-approve="">
                      {t('myday.approveNow')}
                    </Button>
                    <Button variant="ghost" onClick={() => setChanges(x.id)} data-waiting-changes="">
                      {t('myday.changesNow')}
                    </Button>
                  </>
                )}
                <HideButton title={x.title} onHide={() => onHide(x)} />
              </div>
              {changes === x.id && (
                <form
                  className="mb-2 ml-8 space-y-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (comment.trim()) decide(x, 'changes', comment.trim());
                  }}
                >
                  <label className="block space-y-1">
                    <span className="text-xs font-medium">{t('approval.changesWhat')}</span>
                    <textarea autoFocus rows={2} maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} className="w-full rounded-lg border border-zinc-300 bg-white p-2 text-sm dark:border-zinc-700 dark:bg-zinc-900" />
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <Button type="submit" variant="primary" disabled={!comment.trim()}>
                      {t('approval.sendChanges')}
                    </Button>
                    <Button variant="ghost" onClick={() => (setChanges(null), setComment(''))}>
                      {t('common.cancel')}
                    </Button>
                  </div>
                </form>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const RECENT_ICON = { task: CheckSquare, page: NotebookText, file: FileText, topic: MessagesSquare } as const;

/** Weiterarbeiten: zuletzt geöffnete Inhalte (Rechte prüft der Server bei jedem Lesen) */
export function RecentBlock({ items }: { items: RecentItemDto[] }) {
  const target = (x: RecentItemDto) =>
    x.kind === 'task'
      ? { to: '/heute' as const, search: dayTaskSearch(x.projectId, x.id, x.context as TaskDetailTab | null) }
      : x.kind === 'page'
        ? { to: '/p/$projectId/notizen' as const, search: { seite: x.id } }
        : x.kind === 'file'
          ? { to: '/heute' as const, search: dayFileSearch(x.projectId, x.id) }
          : { to: '/p/$projectId/gespraeche' as const, search: { thema: x.id } };
  return (
    <section aria-label={t('dayb.block.recent')} data-day-block="recent">
      <Heading icon={History} text={t('dayb.block.recent')} n={items.length} />
      <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
        {items.map((x) => {
          const Icon = RECENT_ICON[x.kind];
          const to = target(x);
          return (
            <li key={`${x.kind}:${x.id}`} className="flex items-center gap-1">
              <Icon className="mx-3 size-4 shrink-0 text-zinc-500" aria-hidden />
              <Link to={to.to} params={{ projectId: x.projectId }} search={to.search as never} className="min-h-12 min-w-0 flex-1 truncate py-3 hover:underline">
                {x.title}
              </Link>
              <Chip name={x.projectName} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Freiwilliger Einstieg: „Du hast zwei Termine. Was möchtest du dazwischen schaffen?“ – nie automatisch vormerken */
export function PlanPrompt({ events, onPick, onDismiss }: { events: number; onPick: () => void; onDismiss: () => void }) {
  return (
    <section role="status" data-day-plan="" className="rounded-xl border border-zinc-200 p-3 text-sm dark:border-zinc-800">
      <p>{events === 1 ? t('dayb.plan1') : t('dayb.plan', { n: events })}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button variant="secondary" onClick={onPick}>
          {t('dayb.planPick')}
        </Button>
        <Button variant="ghost" onClick={onDismiss}>
          {t('dayb.planLater')}
        </Button>
      </div>
    </section>
  );
}

export const CustomizeButton = ({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) => (
  <button type="button" onClick={onClick} disabled={disabled} className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-sm font-medium text-[var(--color-accent-text)] hover:bg-zinc-100 disabled:opacity-50 dark:hover:bg-zinc-800" data-day-customize-open="">
    <SlidersHorizontal className="size-4" aria-hidden /> {t('dayb.customize')}
  </button>
);
