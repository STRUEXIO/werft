import '../../i18n/deLazy.js';
import { useId } from 'react';
import { t } from '../../i18n/index.js';
import { Button, Input, Notice } from '../../ui/ui.js';
import { emptyNoteFilters, noteFiltersActive, type NoteFilters as Filters } from './noteFilters.js';

export function NoteFilterControls({ filters, tags, onChange }: { filters: Filters; tags: string[]; onChange: (f: Filters) => void }) {
  const labelId = useId();
  const select = 'min-h-11 w-full min-w-0 rounded-lg border border-zinc-300 bg-transparent px-2 dark:border-zinc-700';
  return <>
    <details className="text-xs" data-note-filters="">
      <summary className="min-h-11 cursor-pointer py-3 text-zinc-600 dark:text-zinc-400">{t('noteMeta.filters')}</summary>
      <div className="space-y-2 pb-2">
        <div className="space-y-1"><label id={`${labelId}-tag`} className="block">{t('noteMeta.tags')}</label><select aria-labelledby={`${labelId}-tag`} className={select} value={filters.tag} onChange={e => onChange({ ...filters, tag: e.target.value })}><option value="">{t('noteMeta.allTags')}</option>{tags.map(tag => <option key={tag} value={tag}>{tag}</option>)}</select></div>
        <label className="block space-y-1"><span>{t('noteMeta.from')}</span><Input type="date" value={filters.from} onChange={e => onChange({ ...filters, from: e.target.value })} /></label>
        <label className="block space-y-1"><span>{t('noteMeta.until')}</span><Input type="date" value={filters.until} onChange={e => onChange({ ...filters, until: e.target.value })} /></label>
        <div className="space-y-1"><label id={`${labelId}-order`} className="block">{t('noteMeta.order')}</label><select aria-labelledby={`${labelId}-order`} className={select} value={filters.order} onChange={e => onChange({ ...filters, order: e.target.value as Filters['order'] })}>{(['tree', 'newest', 'oldest'] as const).map(order => <option key={order} value={order}>{t(`noteMeta.${order}`)}</option>)}</select></div>
      </div>
    </details>
    {filters.from && filters.until && filters.from > filters.until && <Notice kind="error">{t('noteMeta.invalidRange')}</Notice>}
    {noteFiltersActive(filters) && <Button variant="ghost" className="text-xs" onClick={() => onChange({ ...emptyNoteFilters })}>{t('noteMeta.reset')}</Button>}
  </>;
}
