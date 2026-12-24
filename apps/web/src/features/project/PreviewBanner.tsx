import { Eye } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { useProjectSnapshot } from '../../platform/queries.js';
import { endPreview, isPlanned, preview } from '../../platform/preview.js';
import { Button } from '../../ui/ui.js';

/** Banner im Vorschau-Tab: wessen Sicht, nur lesen, beenden */
export function PreviewBanner() {
  const p = preview();
  const snap = useProjectSnapshot(p?.projectId ?? '', !!p);
  if (!p) return null;
  const name = snap.data?.members.find((m) => m.userId === p.userId)?.name ?? t('guests.guest');
  const planned = isPlanned(p.userId);
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 bg-amber-100 px-4 py-2 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-100">
      <Eye className="size-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1" data-preview-banner={planned ? 'planned' : 'guest'}>
        {planned ? t(`preview.planned.${p.userId.split(':')[1] as 'view' | 'comment' | 'edit'}`) : t('preview.banner', { name })}
      </span>
      <Button variant="secondary" onClick={() => endPreview(p.projectId)}>
        {t('preview.end')}
      </Button>
    </div>
  );
}
