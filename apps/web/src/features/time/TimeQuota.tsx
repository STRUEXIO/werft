import '../../i18n/deLazy.js';
import { useQuery } from '@tanstack/react-query';
import { FileDown } from 'lucide-react';
import type { QuotaLevel, TimeQuotaDto, TimeQuotasDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api } from '../../platform/api.js';
import { Section } from '../../ui/Tool.js';
import { formatMinutes, timeKey } from './timeShared.js';

/**
 * ADR 0344: Stundenkontingent eines Projekts je Monat – Ampel (unter der Warnschwelle grün, ab der Schwelle gelb, ab
 * 100 % rot), Verteilung nach Person und Tätigkeit, Monatsbericht als PDF. Nur für die Projektleitung.
 */
const TONE: Record<QuotaLevel, string> = { ok: 'bg-emerald-600', alert: 'bg-amber-500', over: 'bg-red-600' };

export const monthLabel = (m: string) => new Intl.DateTimeFormat(document.documentElement.lang || 'de', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${m}-15T12:00:00Z`));

export function QuotaBar({ used, quota, level, alert }: { used: number; quota: number; level: QuotaLevel; alert?: number }) {
  const pct = Math.min(100, (used / quota) * 100);
  return (
    <div className="relative h-3 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-700" role="meter" aria-valuemin={0} aria-valuemax={quota} aria-valuenow={used} aria-label={t('quota.meter', { used: formatMinutes(used), quota: formatMinutes(quota) })} data-quota-level={level}>
      <span className={`absolute inset-y-0 left-0 rounded-full ${TONE[level]}`} style={{ width: `${pct}%` }} />
      {alert !== undefined && alert < 100 && <span aria-hidden className="absolute inset-y-0 w-0.5 bg-zinc-500/60" style={{ left: `${alert}%` }} />}
    </div>
  );
}

/** Month comes from the view's month switch (above) */
export function TimeQuota({ pid, month }: { pid: string; month: string }) {
  const q = useQuery({ queryKey: timeKey(pid, 'quota', month), queryFn: () => api.get<TimeQuotaDto>(`/api/projects/${pid}/time-quota?month=${month}`) });
  const d = q.data;
  if (!d || d.quotaMinutes === null) return null;
  const m = d.month;
  return (
    <Section title={t('quota.titleMonth', { month: monthLabel(m) })} data-time-quota={d.level ?? ''}>
      <div className="space-y-3">
        <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="text-2xl font-semibold tabular-nums" data-quota-used="">{formatMinutes(d.usedMinutes)}</span>
          <span className="text-sm text-zinc-600 dark:text-zinc-400">{t('quota.of', { quota: formatMinutes(d.quotaMinutes), pct: d.percent ?? 0 })}</span>
          <span className={`rounded-full px-2 py-0.5 text-xs font-semibold text-white ${TONE[d.level!]}`}>{t(`quota.level.${d.level!}`)}</span>
        </p>
        <QuotaBar used={d.usedMinutes} quota={d.quotaMinutes} level={d.level!} alert={d.alert} />
        <p className="text-xs text-zinc-500">
          {d.usedMinutes <= d.quotaMinutes ? t('quota.left', { n: formatMinutes(d.quotaMinutes - d.usedMinutes) }) : t('quota.above', { n: formatMinutes(d.usedMinutes - d.quotaMinutes) })}
          {d.byState.draft > 0 && ` · ${t('quota.drafts', { n: formatMinutes(d.byState.draft) })}`}
          {` · ${t('quota.alertAt', { n: d.alert })}`}
        </p>
        {d.byPerson.length > 0 && (
          <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 text-sm dark:divide-zinc-800 dark:border-zinc-800">
            {d.byPerson.map((x) => (
              <li key={x.name} className="flex justify-between px-3 py-2">
                <span>{x.name}</span>
                <span className="tabular-nums">{formatMinutes(x.minutes)}</span>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap gap-2">
          <a href={`/api/projects/${pid}/time-quota.pdf?month=${m}`} download className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-zinc-300 px-3 text-sm font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800" data-quota-pdf="">
            <FileDown className="size-4" aria-hidden /> {t('quota.pdf')}
          </a>
          <a href={`/api/projects/${pid}/time-quota.pdf?month=${m}&notes=1`} download className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800">
            {t('quota.pdfNotes')}
          </a>
        </div>
      </div>
    </Section>
  );
}

/** Kontingente aller Projekte im Auswertungsumfang */
export function QuotaList({ ws, month }: { ws: string; month: string }) {
  const q = useQuery({ queryKey: ['time-quotas', ws, month], queryFn: () => api.get<TimeQuotasDto>(`/api/workspaces/${ws}/time-quotas?month=${month}`), enabled: !!ws });
  const items = q.data?.items ?? [];
  if (!items.length) return null;
  return (
    <Section title={t('quota.listTitle', { month: monthLabel(month) })} data-time-quotas="">
      <ul className="space-y-3">
        {items.map((x) => (
          <li key={x.projectId} className="space-y-1" data-quota-row={x.level}>
            <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
              <span className="font-medium">{x.projectName}</span>
              {x.customer && <span className="text-zinc-500">{x.customer}</span>}
              <span className="ml-auto tabular-nums">{t('quota.rowOf', { used: formatMinutes(x.usedMinutes), quota: formatMinutes(x.quotaMinutes), pct: x.percent })}</span>
            </p>
            <QuotaBar used={x.usedMinutes} quota={x.quotaMinutes} level={x.level} />
          </li>
        ))}
      </ul>
    </Section>
  );
}
