import '../../i18n/deLazy.js';
import { useState } from 'react';
import { FileDown } from 'lucide-react';
import type { PlanElement, SharedPlanDto } from '@werft/contracts';
import { choicesText, effectiveElement, markerNumbers, planTotals } from '@werft/domain';
import { t, type MessageKey } from '../../i18n/index.js';
import { PLAN_COLORS_CSS, PlanCanvas } from '../plans/PlanCanvas.js';

/** ADR 0357: Plan per Link – Zeichnung, Legende und PDF, nur lesen. Antippen eines Elements zeigt seine Angaben. */
export default function SharedPlan({ info }: { info: SharedPlanDto }) {
  const [sel, setSel] = useState<string | null>(null);
  const numbers = markerNumbers(info.elements);
  const shown = info.elements.map((e) => effectiveElement(e, info.seating?.tables));
  const totals = planTotals(shown);
  const listed = shown.filter((e) => e.kind !== 'wall' && (e.label || e.who || e.note || e.kind === 'marker'));
  const one = sel ? shown.find((e) => e.id === sel) : undefined;
  const kind = (e: Pick<PlanElement, 'kind'>) => t(`plans.kind.${e.kind}` as MessageKey);
  return (
    <section className="space-y-4" data-shared-plan="">
      <div className="flex flex-wrap items-center gap-3">
        <p className="flex-1 text-sm text-zinc-600 dark:text-zinc-400">
          {[totals.tables ? t(totals.tables === 1 ? 'plans.tables1' : 'plans.tables', { n: totals.tables }) : '', totals.rows ? t(totals.rows === 1 ? 'plans.rows1' : 'plans.rows', { n: totals.rows }) : '', totals.seats ? t(totals.seats === 1 ? 'plans.seats1' : 'plans.seats', { n: totals.seats }) : ''].filter(Boolean).join(' · ')}
        </p>
        <a href={info.pdfUrl} download className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-zinc-900 px-4 text-sm font-medium text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900" data-shared-plan-pdf="">
          <FileDown className="size-4" aria-hidden /> PDF
        </a>
      </div>
      <div className="overflow-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
        <PlanCanvas plan={info} selected={sel ? new Set([sel]) : undefined} onElementDown={(ev, e) => (ev.stopPropagation(), setSel(e.id))} onBackgroundDown={() => setSel(null)} title={info.title} className="h-auto w-full min-w-[40rem]" />
      </div>
      {one && (
        <div className="rounded-xl bg-zinc-50 p-3 text-sm dark:bg-zinc-900" role="status" data-shared-plan-detail="">
          <p className="font-semibold">{[numbers.get(one.id) ? `${numbers.get(one.id)}.` : '', one.label || kind(one)].filter(Boolean).join(' ')}</p>
          <p className="text-zinc-600 dark:text-zinc-400">{[kind(one), one.taken !== null ? t('plans.occupancy', { taken: one.taken, seats: one.seats }) : one.seats ? t(one.seats === 1 ? 'plans.seats1' : 'plans.seats', { n: one.seats }) : '', one.table ? choicesText(one.table.choices) : '', one.who].filter(Boolean).join(' · ')}</p>
          {one.note && <p className="whitespace-pre-wrap">{one.note}</p>}
        </div>
      )}
      {info.notes && <p className="whitespace-pre-wrap rounded-xl bg-zinc-50 p-3 text-sm dark:bg-zinc-900">{info.notes}</p>}
      {listed.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold">{t('plans.legend')}</h2>
          <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 text-sm dark:divide-zinc-800 dark:border-zinc-800">
            {listed.map((e) => (
              <li key={e.id} className="flex items-center gap-3 px-3 py-2">
                <span className="grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold text-white" style={{ background: PLAN_COLORS_CSS[e.color].stroke }}>
                  {numbers.get(e.id) ?? ''}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{e.label || kind(e)}</span>
                  <span className="block text-xs text-zinc-500">{[kind(e), e.taken !== null ? t('plans.occupancy', { taken: e.taken, seats: e.seats }) : e.seats ? t(e.seats === 1 ? 'plans.seats1' : 'plans.seats', { n: e.seats }) : '', e.table ? choicesText(e.table.choices) : '', e.who, e.note].filter(Boolean).join(' · ')}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </section>
  );
}
