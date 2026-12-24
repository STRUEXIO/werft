import { Check } from 'lucide-react';
import { todayIn } from '@werft/domain';
import type { PollDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { InsightStrip, Insight } from '../../ui/Insights.js';
import { Meter, Num } from '../../ui/charts.js';
import { leading, optionText } from './pollText.js';

const days = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 864e5);
const byDeadline = (a: PollDto, b: PollDto) => (a.deadline ?? '9999').localeCompare(b.deadline ?? '9999') || a.createdAt.localeCompare(b.createdAt);

/** Zahlen der Leiste – nur aus der Liste des Werkzeugs (Rechte, Bereich und Verbergen gelten schon) */
export function pollStats(items: PollDto[], today: string) {
  const open = items.filter((p) => p.state === 'open');
  const expired = open.filter((p) => p.deadline && p.deadline < today);
  const running = open.filter((p) => !p.deadline || p.deadline >= today);
  const waiting = running.filter((p) => p.canVote && !p.mine).sort(byDeadline);
  const next = running.filter((p) => p.deadline).sort(byDeadline)[0] ?? null;
  const front = next && next.options.some((o) => o.yes !== null && (o.yes > 0 || (o.maybe ?? 0) > 0)) ? next.options.find((o) => o.id === leading(next)) ?? null : null;
  return {
    waiting,
    next,
    inDays: next?.deadline ? Math.max(0, days(today, next.deadline)) : null,
    front,
    running: running.length,
    expired: expired.length,
    /** Frist vorbei, noch offen, darf ich abschließen */
    toClose: expired.filter((p) => p.manage).sort(byDeadline),
    closed: items.length - open.length,
    answers: items.reduce((n, p) => n + p.voters, 0),
  };
}

/**
 * ADR 0246/0321: Abstimmungen auf einen Blick – was auf meine Antwort wartet, die nächste Frist mit dem Vorschlag, der
 * gerade vorn liegt (nur wenn die Antworten sichtbar sind), und der Stand: laufend / Frist vorbei ohne Ergebnis /
 * abgeschlossen. Zahlen nur aus der Liste des Werkzeugs.
 */
export function PollInsights({ items, onOpen }: { items: PollDto[]; onOpen: (id: string) => void }) {
  if (!items.length) return null;
  const today = todayIn(Intl.DateTimeFormat().resolvedOptions().timeZone);
  const s = pollStats(items, today);
  const first = s.waiting[0];
  const close = s.toClose[0];
  return (
    <InsightStrip tool="polls">
      <Insight label={t('insights.polls.waiting')} onClick={first ? () => onOpen(first.id) : undefined} className="max-w-64" data="waiting">
        {first ? (
          <>
            <Num value={s.waiting.length} className="block text-2xl font-semibold" />
            <span className="block truncate text-sm">{first.title}</span>
          </>
        ) : (
          <span className="flex items-center gap-1 text-sm text-zinc-600 dark:text-zinc-400">
            <Check className="size-4 text-emerald-600" aria-hidden /> {t('insights.polls.allAnswered')}
          </span>
        )}
      </Insight>
      {s.next && (
        <Insight label={t('insights.polls.next')} onClick={() => onOpen(s.next!.id)} className="max-w-72" data="next">
          <span className="flex items-baseline gap-2">
            {s.inDays! <= 1 ? <span className="text-lg font-semibold text-[var(--color-accent-text)]">{t(s.inDays ? 'insights.polls.tomorrow' : 'insights.polls.today')}</span> : <><Num value={s.inDays!} className="text-2xl font-semibold" /><span className="text-sm text-zinc-500">{t('insights.polls.days', { n: s.inDays! })}</span></>}
          </span>
          <span className="block truncate text-sm">{s.next.title}</span>
          {s.front && <span className="block truncate text-xs text-zinc-500" data-insight-front="">{t('insights.polls.front', { text: optionText(s.front) })}</span>}
        </Insight>
      )}
      <Insight label={t('insights.polls.state')} className="min-w-48 flex-1" data="state">
        <Meter
          height="h-3"
          label={t('insights.polls.stateAlt', { running: s.running, expired: s.expired, closed: s.closed })}
          parts={[
            { key: 'running', value: s.running, color: '#10b981', label: `${t('insights.polls.running')}: ${s.running}` },
            { key: 'expired', value: s.expired, color: '#f59e0b', label: `${t('insights.polls.expired')}: ${s.expired}` },
            { key: 'closed', value: s.closed, color: '#a1a1aa', label: `${t('insights.polls.closed')}: ${s.closed}` },
          ]}
        />
        <span className="mt-2 flex flex-wrap gap-x-3 text-xs text-zinc-600 dark:text-zinc-400">
          <span>{t('insights.polls.running')}: {s.running}</span>
          {s.expired > 0 && <span>{t('insights.polls.expired')}: {s.expired}</span>}
          <span>{t('insights.polls.closed')}: {s.closed}</span>
          <span>{t(s.answers === 1 ? 'insights.polls.answersOne' : 'insights.polls.answers', { n: s.answers })}</span>
        </span>
        {close && (
          <button type="button" onClick={() => onOpen(close.id)} className="mt-1 -ml-1 min-h-8 rounded-md px-1 text-left text-xs text-amber-800 hover:bg-zinc-50 dark:text-amber-300 dark:hover:bg-zinc-800" data-insight-close="">
            {t(s.toClose.length === 1 ? 'insights.polls.toCloseOne' : 'insights.polls.toClose', { n: s.toClose.length })}
          </button>
        )}
      </Insight>
    </InsightStrip>
  );
}
