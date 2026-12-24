import { PlaceLinks } from '../places/PlaceLinks.js';
import '../../i18n/deLazy.js';
import { useEffect, useMemo, useState } from 'react';
import { FileDown, MapPin, Radio } from 'lucide-react';
import type { PublicRunSheetDto } from '@werft/contracts';
import { formatDate, t } from '../../i18n/index.js';
import { clockOf, GuestNumbers, LiveBanner, RunTable, useNow, usePlan } from '../schedule/runSheetView.js';

/**
 * ADR 0342: Schedule by link – for service providers without an account. Live stand comes every 15 s (without
 * counting as retrieval); “My lines” highlights a trade and also applies to the PDF. Selected in the browser,
 * noted per link.
 */
export default function SharedRunSheet({ info, token }: { info: PublicRunSheetDto; token: string }) {
  const [sheet, setSheet] = useState(info);
  const memo = `werft:rs-who:${token}`;
  const [mine, setMine] = useState(() => {
    try {
      return localStorage.getItem(memo) ?? '';
    } catch {
      return '';
    }
  });
  useEffect(() => {
    let stop = false;
    const id = window.setInterval(async () => {
      if (document.hidden) return;
      try {
        const r = await fetch(info.dataUrl);
        if (r.ok && !stop) setSheet((await r.json()) as PublicRunSheetDto);
      } catch {
        /* offline – keep the last state */
      }
    }, 15_000);
    return () => ((stop = true), window.clearInterval(id));
  }, [info.dataUrl]);
  const now = useNow(!!sheet.live);
  const plan = usePlan(sheet, now);
  const whos = useMemo(() => [...new Set(sheet.rows.map((r) => r.who.trim()).filter(Boolean))].sort(), [sheet.rows]);
  const pick = (w: string) => {
    setMine(w);
    try {
      if (w) localStorage.setItem(memo, w);
      else localStorage.removeItem(memo);
    } catch {
      /* Private mode */
    }
  };
  const pdf = `${sheet.pdfUrl}${mine ? `${sheet.pdfUrl.includes('?') ? '&' : '?'}who=${encodeURIComponent(mine)}` : ''}`;
  return (
    <section className="space-y-4" data-shared-runsheet="">
      <p className="text-sm text-zinc-600 dark:text-zinc-400">
        {t('rs.shareMeta', { day: formatDate(sheet.day), from: clockOf(plan.start), to: clockOf(plan.end) })}
        {sheet.live && !sheet.live.finishedAt && (
          <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-red-600 px-2 py-0.5 text-xs font-semibold text-white">
            <Radio className="size-3" aria-hidden /> {t('rs.liveBadge')}
          </span>
        )}
      </p>
      {sheet.guests && sheet.guests.persons > 0 && <GuestNumbers guests={sheet.guests} />}
      {sheet.site && (
        <div className="rounded-xl border border-zinc-200 p-3 text-sm dark:border-zinc-800" data-shared-site="">
          <p className="flex items-start gap-2">
            <MapPin className="mt-0.5 size-4 shrink-0 text-zinc-500" aria-hidden />
            <span>
              <span className="font-medium">{sheet.site.label}:</span> {sheet.site.address}
            </span>
          </p>
          {sheet.site.note && <p className="mt-1 text-zinc-600 dark:text-zinc-400">{sheet.site.note}</p>}
          <PlaceLinks address={sheet.site.address} />
        </div>
      )}
      {sheet.notes && <p className="rounded-xl bg-zinc-50 p-3 text-sm whitespace-pre-wrap dark:bg-zinc-900">{sheet.notes}</p>}
      <LiveBanner sheet={sheet} plan={plan} />
      <div className="flex flex-wrap items-end gap-3">
        {whos.length > 0 && (
          <label className="text-sm">
            <span className="mb-1 block">{t('rs.mine')}</span>
            <select value={mine} onChange={(e) => pick(e.target.value)} className="min-h-11 rounded-lg border border-zinc-300 bg-white px-3 dark:border-zinc-700 dark:bg-zinc-900" data-rs-mine-select="">
              <option value="">{t('rs.mineAll')}</option>
              {whos.map((w) => (
                <option key={w} value={w}>{w}</option>
              ))}
            </select>
          </label>
        )}
        <a href={pdf} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900" data-rs-share-pdf="">
          <FileDown className="size-4" aria-hidden /> {t('rs.pdf')}
        </a>
        <a href={sheet.xlsxUrl} className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800" data-rs-share-xlsx="">
          {t('rs.excel')}
        </a>
      </div>
      <RunTable sheet={sheet} plan={plan} mine={mine} />
    </section>
  );
}
