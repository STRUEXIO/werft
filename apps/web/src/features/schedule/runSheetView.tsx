import { useEffect, useMemo, useState } from 'react';
import { Clock, Megaphone, MapPin, Users } from 'lucide-react';
import type { GuestNumbersDto, RunSheetDto, RunSheetRow } from '@werft/contracts';
import { fromMinutes, planRunSheet, type RunPlan } from '@werft/domain';
import { t } from '../../i18n/index.js';

/**
 * ADR 0342: what a run sheet looks like when read – shared by the editor's live mode and the share page. The plan
 * (planned times) and, when live, the forecast (actual and expected times, delay) come from `planRunSheet`.
 */
export type SheetLike = Pick<RunSheetDto, 'day' | 'start' | 'timeZone' | 'rows' | 'live'> & { columns?: RunSheetDto['columns'] };

export const clockOf = (m: number) => `${fromMinutes(m)}${m >= 1440 ? ' +1' : ''}`;

/** “now” in minute intervals (live does not need seconds) */
export function useNow(active: boolean, every = 15_000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => setNow(new Date()), every);
    return () => window.clearInterval(id);
  }, [active, every]);
  return now;
}

export function usePlan(sheet: SheetLike, now: Date): RunPlan {
  return useMemo(() => planRunSheet(sheet.start, sheet.rows, sheet.live ? { state: sheet.live, day: sheet.day, zone: sheet.timeZone, now } : undefined), [sheet.start, sheet.rows, sheet.live, sheet.day, sheet.timeZone, now]);
}

export function delayText(d: number) {
  return d === 0 ? t('rs.onTime') : d > 0 ? t('rs.late', { n: d }) : t('rs.early', { n: -d });
}

/** Banner on the day: what runs now, how long it still runs, delay, what comes next (with cue) */
export function LiveBanner({ sheet, plan }: { sheet: SheetLike; plan: RunPlan }) {
  if (!sheet.live) return null;
  const byId = new Map(sheet.rows.map((r) => [r.id, r]));
  const cur = plan.currentId ? byId.get(plan.currentId) : undefined;
  const next = plan.nextId ? byId.get(plan.nextId) : undefined;
  const nextPlan = plan.nextId ? plan.rows.find((r) => r.id === plan.nextId) : undefined;
  if (sheet.live.finishedAt || !cur) return <div className="rounded-xl bg-emerald-50 p-4 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100" data-rs-banner="done">{t('rs.finished')}</div>;
  const late = (plan.delay ?? 0) > 0;
  return (
    <div className="space-y-3 rounded-2xl bg-zinc-900 p-4 text-white dark:bg-zinc-100 dark:text-zinc-900" data-rs-banner="live" aria-live="polite">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-xs font-semibold tracking-wide uppercase opacity-70">{t('rs.now')}</span>
        <span className="min-w-0 flex-1 text-xl font-semibold break-words" data-rs-current={cur.id}>{cur.title || '–'}</span>
        <span className={`rounded-full px-3 py-1 text-sm font-semibold tabular-nums ${late ? 'bg-red-600 text-white' : 'bg-emerald-600 text-white'}`} data-rs-delay={plan.delay ?? 0}>
          {delayText(plan.delay ?? 0)}
        </span>
      </div>
      <p className="text-sm tabular-nums opacity-80" data-rs-remaining={plan.remaining ?? 0}>
        {(plan.remaining ?? 0) >= 0 ? t('rs.remaining', { n: plan.remaining ?? 0 }) : t('rs.overrun', { n: -(plan.remaining ?? 0) })}
        {cur.who ? ` · ${cur.who}` : ''}
      </p>
      {next && nextPlan && (
        <div className="rounded-xl bg-white/10 p-3 dark:bg-black/5" data-rs-next={next.id}>
          <p className="text-xs font-semibold tracking-wide uppercase opacity-70">{t('rs.next', { time: clockOf(nextPlan.expected ?? nextPlan.start!) })}</p>
          <p className="font-medium break-words">{next.title || '–'}{next.who ? ` · ${next.who}` : ''}</p>
          {next.cue && (
            <p className="mt-1 flex gap-2 text-sm"><Megaphone className="mt-0.5 size-4 shrink-0" aria-hidden /> <span className="break-words">{next.cue}</span></p>
          )}
        </div>
      )}
    </div>
  );
}

/** Read-only table (cards on narrow screens); `mine` highlights one trade */
export function RunTable({ sheet, plan, mine = '' }: { sheet: SheetLike; plan: RunPlan; mine?: string }) {
  const byId = new Map(plan.rows.map((r) => [r.id, r]));
  const hl = mine.trim().toLowerCase();
  return (
    <ol className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800" data-rs-table="">
      {sheet.rows.map((r) => {
        const p = byId.get(r.id)!;
        if (r.kind === 'section') return <li key={r.id} className="bg-zinc-50 px-3 py-2 text-sm font-semibold dark:bg-zinc-900" data-rs-row={r.id}>{r.title || t('rs.section')}</li>;
        return <Row key={r.id} r={r} p={p} live={!!sheet.live} highlight={!!hl && r.who.trim().toLowerCase() === hl} columns={sheet.columns ?? []} />;
      })}
    </ol>
  );
}

function Row({ r, p, live, highlight, columns }: { r: RunSheetRow; p: RunPlan['rows'][number]; live: boolean; highlight: boolean; columns: RunSheetDto['columns'] }) {
  const shifted = live && p.expected !== null && p.state === 'later' && Math.round(p.expected) !== p.start;
  const tone = p.state === 'live' ? 'bg-amber-50 ring-2 ring-amber-400 ring-inset dark:bg-amber-950' : p.state === 'done' ? 'opacity-60' : highlight ? 'bg-amber-50/60 dark:bg-amber-950/40' : '';
  return (
    <li className={`grid grid-cols-[4.5rem_1fr] gap-x-3 gap-y-1 px-3 py-2 text-sm sm:grid-cols-[4.5rem_1fr_9rem] ${tone}`} data-rs-row={r.id} data-rs-state={p.state ?? undefined} data-rs-mine={highlight || undefined}>
      <div className="tabular-nums">
        <span className={`block font-semibold ${p.overlap ? 'text-red-700 dark:text-red-400' : ''}`}>{clockOf(p.start!)}</span>
        {shifted && <span className="block text-xs text-red-700 dark:text-red-400" data-rs-expected="">→ {clockOf(p.expected!)}</span>}
        {p.state === 'done' && p.expected !== null && <span className="block text-xs text-zinc-500">{t('rs.was', { time: clockOf(p.expected) })}</span>}
        <span className="block text-xs text-zinc-500">{t('rs.minutes', { n: r.minutes })}</span>
      </div>
      <div className="min-w-0">
        <p className="font-medium break-words">{r.title || '–'}</p>
        {r.cue && <p className="mt-0.5 flex gap-1 text-zinc-600 dark:text-zinc-400"><Megaphone className="mt-0.5 size-3.5 shrink-0" aria-hidden /><span className="break-words">{r.cue}</span></p>}
        {columns.filter((c) => r.extra?.[c.id]).map((c) => (
          <p key={c.id} className="mt-0.5 text-xs text-zinc-600 dark:text-zinc-400" data-rs-extra-view={c.name}>
            <span className="font-medium">{c.name}:</span> {r.extra[c.id]}
          </p>
        ))}
        {r.place && <p className="mt-0.5 flex gap-1 text-xs text-zinc-500 sm:hidden"><MapPin className="size-3.5 shrink-0" aria-hidden />{r.place}</p>}
        {r.who && <p className="mt-0.5 text-xs font-medium text-zinc-700 sm:hidden dark:text-zinc-300">{r.who}</p>}
      </div>
      <div className="hidden min-w-0 text-xs sm:block">
        {r.who && <p className="font-medium break-words">{r.who}</p>}
        {r.place && <p className="flex gap-1 text-zinc-500"><MapPin className="size-3.5 shrink-0" aria-hidden />{r.place}</p>}
        {r.fixed && <p className="flex gap-1 text-zinc-500"><Clock className="size-3.5 shrink-0" aria-hidden />{t('rs.fixedShort')}</p>}
      </div>
    </li>
  );
}

/** ADR 0352: numbers from the guest list of the linked event – for catering and service, never names */
export function GuestNumbers({ guests }: { guests: GuestNumbersDto }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-950 dark:bg-emerald-950/40 dark:text-emerald-100" data-runsheet-guests="">
      <span className="flex items-center gap-2 font-semibold">
        <Users className="size-4" aria-hidden />
        {t(guests.persons === 1 ? 'rs.guest1' : guests.children === 1 ? 'rs.guestsKid1' : guests.children ? 'rs.guestsKids' : 'rs.guests', { n: guests.persons, k: guests.children })}
      </span>
      {guests.choices.length > 0 && (
        <span data-runsheet-choices="">
          {guests.choiceLabel}: {guests.choices.map((c) => `${c.label} ${c.n}`).join(' · ')}
        </span>
      )}
      {guests.checks.map((c) => (
        <span key={c.name}>
          {c.name}: {c.n}
        </span>
      ))}
      {guests.withNotes > 0 && <span className="text-emerald-800 dark:text-emerald-300">{t('rs.guestsNotes', { n: guests.withNotes })}</span>}
    </div>
  );
}
