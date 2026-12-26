import { useState } from 'react';
import { PROJECT_PHOTOS } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { Button } from '../../ui/ui.js';
import { ImagePicker } from './forms.js';

// The distribution ships generated patterns, so they carry numbers instead of photo motifs.
const title = (id: string) => t('photos.item', { n: parseInt(id, 10) });

/** The local library and custom uploads share the same appearance preview before saving. */
export function ProjectPhotoPicker({ value, onChange, label = t('brand.cover'), hint = t('brand.coverHint'), upload = true }: { value: string | null; onChange: (value: string | null) => void; label?: string; hint?: string; /** ADR 0332: only the library (lobby widgets) */ upload?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-3" data-project-photo-picker="">
      <p className="text-sm font-medium">{label}</p>
      <Button type="button" aria-expanded={open} onClick={() => setOpen(!open)} data-open-photo-library="">{t('photos.library', { n: PROJECT_PHOTOS.length })}</Button>
      {open && (
        <div className="space-y-3 rounded-xl border border-zinc-200 p-3 dark:border-zinc-700" data-photo-library="">
          <p className="text-xs text-zinc-500" role="status">{t('photos.results', { n: PROJECT_PHOTOS.length })}</p>
          <ul className="grid max-h-96 grid-cols-1 gap-2 overflow-y-auto p-1 sm:grid-cols-2 lg:grid-cols-3" aria-label={t('photos.selection')}>
            {PROJECT_PHOTOS.map(photo => (
              <li key={photo.id}>
                <button type="button" onClick={() => onChange(photo.url)} aria-pressed={value === photo.url} data-project-photo={photo.id} className={`block min-h-11 w-full overflow-hidden rounded-lg border text-left hover:border-[var(--color-accent)] focus-visible:outline-2 focus-visible:outline-[var(--color-accent)] ${value === photo.url ? 'border-[var(--color-accent)] ring-2 ring-[var(--color-accent)]' : 'border-zinc-200 dark:border-zinc-700'}`}>
                  <img src={photo.thumbnail} alt="" loading="lazy" decoding="async" width={528} height={176} className="aspect-[3/1] w-full object-cover" />
                  <span className="block px-2 py-2 text-xs">{title(photo.id)}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {upload ? <ImagePicker wide label={t('photos.upload')} hint={hint} value={value} onChange={onChange} /> : <p className="text-xs text-zinc-500">{hint}</p>}
    </div>
  );
}
