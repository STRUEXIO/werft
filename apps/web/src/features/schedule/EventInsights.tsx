import { addDays } from '@werft/domain';
import type { ProjectEventDto } from '@werft/contracts';
import { locale, t } from '../../i18n/index.js';
import { InsightStrip, Insight } from '../../ui/Insights.js';
import { ACCENT_FROM, Meter, Num } from '../../ui/charts.js';

const days = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 864e5);

/**
 * ADR 0246: events at a glance – countdown to the next event, a 5-week strip with a dot per event day and the answers
 * of the people involved in upcoming events (accepted / declined / open).
 */
export function EventInsights({ upcoming, today, onOpen }: { upcoming: ProjectEventDto[]; today: string; onOpen: (id: string) => void }) {
  const live = upcoming.filter((e) => e.state !== 'cancelled' && e.startDay);
  if (!live.length) return null;
  const next = [...live].sort((a, b) => (a.startAt ?? a.startDay!).localeCompare(b.startAt ?? b.startDay!))[0]!;
  const inDays = Math.max(0, days(today, next.startDay!));
  const monday = addDays(today, -((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7));
  const strip = Array.from({ length: 35 }, (_, i) => addDays(monday, i));
  const on = (d: string) => live.filter((e) => e.startDay! <= d && e.endDay! >= d);
  const answers = live.flatMap((e) => e.attendees);
  const yes = answers.filter((a) => a.response === 'yes').length, maybe = answers.filter((a) => a.response === 'maybe').length, no = answers.filter((a) => a.response === 'no').length, open = answers.length - yes - maybe - no;
  const short = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(locale, { day: 'numeric', month: 'short' });
  return (
    <InsightStrip tool="events">
      <Insight label={t('insights.events.next')} onClick={() => onOpen(next.id)} className="max-w-64" data="next">
        <span className="flex items-baseline gap-2">
          {inDays <= 1 ? <span className="text-lg font-semibold text-[var(--color-accent-text)]">{t(inDays ? 'insights.events.tomorrow' : 'insights.events.today')}</span> : <><Num value={inDays} className="text-2xl font-semibold" /><span className="text-sm text-zinc-500">{t('insights.events.days', { n: inDays })}</span></>}
        </span>
        <span className="block truncate text-sm">{next.title}</span>
      </Insight>
      <Insight label={t('insights.events.strip')} data="strip">
        <div className="grid grid-cols-7 gap-1" role="img" aria-label={t('insights.events.stripAlt', { n: live.filter((e) => e.startDay! <= strip[34]!).length })}>
          {strip.map((d) => {
            const list = on(d);
            return (
              <span key={d} title={list.length ? `${short(d)}: ${list.map((e) => e.title).join(', ')}` : short(d)} className={`chart-seg grid size-5 place-items-center rounded ${d === today ? 'ring-1 ring-zinc-400' : ''} ${d < today ? 'opacity-40' : ''} bg-zinc-100 dark:bg-zinc-800`}>
                {list.length > 0 && <span className="size-2 rounded-full" style={{ background: ACCENT_FROM }} />}
              </span>
            );
          })}
        </div>
      </Insight>
      {answers.length > 0 && (
        <Insight label={t('insights.events.answers', { n: live.filter((e) => e.attendees.length).length })} className="min-w-48 flex-1" data="answers">
          <Meter height="h-3" label={t('insights.events.answersAlt', { yes, maybe, no, open })} parts={[{ key: 'yes', value: yes, color: '#10b981', label: `${t('insights.events.yes')}: ${yes}` }, { key: 'maybe', value: maybe, color: '#f59e0b', label: `${t('insights.events.maybe')}: ${maybe}` }, { key: 'no', value: no, color: '#ef4444', label: `${t('insights.events.no')}: ${no}` }, { key: 'open', value: open, color: '#d4d4d8', label: `${t('insights.events.open')}: ${open}` }]} />
          <span className="mt-2 flex flex-wrap gap-x-3 text-xs text-zinc-600 dark:text-zinc-400">
            <span>{t('insights.events.yes')}: {yes}</span>
            {maybe > 0 && <span>{t('insights.events.maybe')}: {maybe}</span>}
            <span>{t('insights.events.no')}: {no}</span>
            <span>{t('insights.events.open')}: {open}</span>
          </span>
        </Insight>
      )}
    </InsightStrip>
  );
}
