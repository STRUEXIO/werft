import '../../i18n/deLazy.js';
import type { PageDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { ColorPicker } from '../../ui/ColorPicker.js';
import { Sheet } from '../../ui/Sheet.js';
import { SymbolIcon } from '../../ui/SymbolIcon.js';
import { SymbolPicker } from '../../ui/SymbolPicker.js';
import { AREA_COLORS } from '../areas/AreaBar.js';
import { setPageLook } from './docActions.js';

/** 0.291 (ADR 0297): mark of a page in the tree – symbol in its colour, else a coloured dot, else nothing */
export function PageMark({ page }: { page: Pick<PageDto, 'icon' | 'color'> }) {
  if (page.icon) return <span className="grid size-4 shrink-0 place-items-center" style={{ color: page.color ?? undefined }} aria-hidden data-page-icon={page.icon}><SymbolIcon name={page.icon} /></span>;
  if (page.color) return <span className="size-2.5 shrink-0 rounded-full" style={{ background: page.color }} aria-hidden data-page-dot="" />;
  return null;
}

/** Symbol and colour of a page (optional, like areas) */
export function PageLookSheet({ page, onClose }: { page: PageDto; onClose: () => void }) {
  return (
    <Sheet open onClose={onClose} title={t('pageLook.title', { title: page.title })} tinted>
      <div className="sheet-surface space-y-4" data-page-look="">
        <p className="text-sm text-zinc-500">{t('pageLook.intro')}</p>
        <ColorPicker
          label={t('pageLook.color')}
          value={page.color}
          none={t('pageLook.noColor')}
          onChange={(c) => setPageLook(page, { color: c })}
          palette={AREA_COLORS.map((c, i) => ({ value: c, name: t('areas.colorN', { n: i + 1 }), css: c }))}
          preview={(c) => (
            <span className="inline-flex min-h-10 items-center gap-2 rounded-lg px-2 text-sm">
              <PageMark page={{ icon: page.icon, color: c }} />
              {page.title}
            </span>
          )}
          data-page-color=""
        />
        <SymbolPicker value={page.icon} onChange={(icon) => setPageLook(page, { icon })} />
      </div>
    </Sheet>
  );
}
