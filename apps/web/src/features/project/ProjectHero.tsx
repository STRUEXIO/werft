import { useQuery } from '@tanstack/react-query';
import type { BrandingDto, ProjectDto } from '@werft/contracts';
import { formatDue, t, today } from '../../i18n/index.js';
import { api } from '../../platform/api.js';
import { useLively } from '../../platform/display.js';
import { Num, Ring, TimeProgress } from '../../ui/charts.js';

/**
 * ADR 0248: head of the project overview in the lively style – cover picture (or the project colour with the Werft bars),
 * name, phase and period, progress ring and „time against progress“. The calm style keeps the plain overview.
 */
export function ProjectHero({ project, done, total }: { project: ProjectDto; done: number; total: number }) {
  const lively = useLively();
  const url = `/api/appearance/project/${project.id}`;
  const appearance = useQuery({ queryKey: ['appearance', url], queryFn: () => api.get<BrandingDto>(url), enabled: lively });
  if (!lively) return null;
  const cover = appearance.data?.cover?.url ?? null;
  const pct = total ? Math.round((done / total) * 100) : 0;
  const day = today();
  const period = project.startDate && project.endDate ? `${formatDue(project.startDate)} – ${formatDue(project.endDate)}` : null;
  return (
    <section aria-label={project.name} className="project-hero relative isolate overflow-hidden rounded-2xl text-white" data-project-hero={cover ? 'cover' : 'color'}>
      {cover ? (
        <img src={cover} alt="" className="absolute inset-0 -z-10 size-full object-cover" style={{ objectPosition: `50% ${appearance.data?.cover?.focus ?? 50}%` }} />
      ) : (
        <svg aria-hidden className="absolute inset-0 -z-10 size-full" preserveAspectRatio="xMaxYMid slice" viewBox="0 0 400 120">
          <rect width="400" height="120" fill="var(--color-accent)" />
          <rect x="250" y="22" width="120" height="18" rx="9" fill="#fff" opacity="0.12" />
          <rect x="230" y="50" width="160" height="18" rx="9" fill="#fff" opacity="0.18" />
          <rect x="265" y="78" width="90" height="18" rx="9" fill="#fff" opacity="0.1" />
        </svg>
      )}
      <div aria-hidden className="absolute inset-0 -z-10 bg-linear-to-r from-black/80 via-black/50 to-black/10" />
      <div className="flex flex-wrap items-end gap-4 p-4 sm:gap-6 sm:px-6">
        <div className="min-w-0 flex-1 basis-full sm:basis-0">
          <p className="text-xs font-medium tracking-widest uppercase opacity-80">{[t(`phase.${project.phase}` as 'phase.active'), period].filter(Boolean).join(' · ')}</p>
          <h1 className="mt-1 text-xl font-semibold leading-tight [overflow-wrap:anywhere] sm:text-3xl">{project.name}</h1>
          {period && total > 0 && (
            <div className="mt-4 max-w-md">
              <TimeProgress light start={project.startDate!} end={project.endDate!} today={day} pct={pct} label={t('hero.timeAlt', { pct })} />
              <p className="mt-1 hidden text-xs opacity-80 sm:block">{t('hero.timeHint')}</p>
            </div>
          )}
        </div>
        {total > 0 && (
          <div className="flex items-center gap-3 rounded-2xl bg-black/25 p-3 backdrop-blur-sm">
            <Ring value={done} max={total} size={64} stroke={7} label={t('glance.progressAlt', { pct, done, n: total })}>
              <span className="text-sm font-semibold">{pct}%</span>
            </Ring>
            <span>
              <span className="block text-2xl font-semibold leading-none tabular-nums">
                <Num value={done} />
                <span className="text-sm font-normal opacity-80"> / {total}</span>
              </span>
              <span className="text-xs opacity-80">{t('glance.tasksDone')}</span>
            </span>
          </div>
        )}
      </div>
    </section>
  );
}
