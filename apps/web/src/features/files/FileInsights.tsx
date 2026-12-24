import type { FileDto } from '@werft/contracts';
import { locale, t } from '../../i18n/index.js';
import { InsightStrip, Insight } from '../../ui/Insights.js';
import { Meter, Num } from '../../ui/charts.js';

const size = (b: number) => {
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (b >= 1024 && i < units.length - 1) (b /= 1024), i++;
  return `${b.toLocaleString(locale, { maximumFractionDigits: i ? 1 : 0 })} ${units[i]}`;
};

/**
 * ADR 0246: the shown folder (or search hits) at a glance – kept small on purpose: number and size of files, open
 * feedback and the approval state of the files that were sent for approval.
 */
export function FileInsights({ files }: { files: FileDto[] }) {
  if (!files.length) return null;
  const feedback = files.reduce((n, f) => n + f.openComments, 0), withFeedback = files.filter((f) => f.openComments > 0).length;
  const a = (s: 'pending' | 'approved' | 'changes') => files.filter((f) => f.approval?.state === s).length;
  const asked = a('pending') + a('approved') + a('changes');
  const parts = [
    { key: 'approved', value: a('approved'), color: '#10b981', label: `${t('insights.files.approved')}: ${a('approved')}` },
    { key: 'pending', value: a('pending'), color: '#d4d4d8', label: `${t('insights.files.pending')}: ${a('pending')}` },
    { key: 'changes', value: a('changes'), color: '#f59e0b', label: `${t('insights.files.changes')}: ${a('changes')}` },
  ].filter((p) => p.value > 0);
  return (
    <InsightStrip tool="files">
      <Insight label={t('insights.files.here')} data="here">
        <span className="text-lg font-semibold tabular-nums">
          <Num value={files.length} />
        </span>
        <span className="ml-2 text-sm text-zinc-500">{size(files.reduce((n, f) => n + f.size, 0))}</span>
      </Insight>
      <Insight label={t('insights.files.feedback')} data="feedback">
        <span className={`text-lg font-semibold tabular-nums ${feedback ? 'text-[var(--color-accent-text)]' : ''}`}>
          <Num value={feedback} />
        </span>
        {withFeedback > 0 && <span className="ml-2 text-sm text-zinc-500">{t('insights.files.inFiles', { n: withFeedback })}</span>}
      </Insight>
      {asked > 0 && (
        <Insight label={t('insights.files.approvals', { n: asked })} className="min-w-48 flex-1" data="approvals">
          <Meter parts={parts} height="h-3" label={parts.map((p) => p.label).join(', ')} />
          <span className="mt-2 flex flex-wrap gap-x-3 text-xs text-zinc-600 dark:text-zinc-400">
            {parts.map((p) => (
              <span key={p.key} className="flex items-center gap-1">
                <span className="size-2 rounded-full" style={{ background: p.color }} />
                {p.label}
              </span>
            ))}
          </span>
        </Insight>
      )}
    </InsightStrip>
  );
}
