import type { MaterialShareScope } from '@werft/contracts';
import { t } from '../../i18n/index.js';

export default function MaterialShareControls({ value, folder, onChange, disabled }: { value: MaterialShareScope; folder: boolean; onChange?: (s: MaterialShareScope) => void; disabled?: boolean }) {
  const drop = !value.view;
  return <fieldset disabled={disabled || !onChange} className="space-y-2 rounded-xl border border-zinc-200 p-3 dark:border-zinc-700" data-material-scope="">
    <legend className="px-1 text-sm font-medium">{t('material.rights')}</legend>
    {folder && <p className="text-xs text-zinc-500">{t('material.folderHint')}</p>}
    {folder && <label className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" checked={drop} onChange={e=>onChange?.(e.target.checked ? {view:false,download:false,upload:true}:{view:true,download:false,upload:true})} />{t('material.dropOnly')}</label>}
    {!drop && <>
      <p className="text-sm">{t('material.view')}</p>
      <label className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" checked={value.download} onChange={e=>onChange?.({...value,download:e.target.checked})} />{t('material.download')}</label>
      {folder && <label className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" checked={value.upload} onChange={e=>onChange?.({...value,upload:e.target.checked})} />{t('material.upload')}</label>}
    </>}
    <p className="text-xs text-zinc-500">{t(drop?'material.dropHint':'material.uploadHint')}</p>
    {!drop && !value.download && <p className="text-xs text-zinc-500">{t('material.previewHint')}</p>}
    <p className="text-xs text-zinc-500">{t('material.manageHint')}</p>
  </fieldset>;
}
