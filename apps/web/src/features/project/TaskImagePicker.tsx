import { imagePreviewUrl } from '../../platform/imagePreview.js';
import { useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { INLINE_IMAGE_TYPES } from '@werft/domain';
import type { FileDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { useFolderContent } from '../../platform/queries.js';
import { Button, Input } from '../../ui/ui.js';

/** Nur sichtbare Projektdateien; Auswahl ist zunächst ein Entwurf, die Quelldatei bleibt unverändert. */
export function TaskImagePicker({ projectId, selected, onSelect, disabled }: { projectId: string; selected?: string; onSelect: (file: FileDto) => void; disabled: boolean }) {
  const [folderId, setFolderId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const content = useFolderContent(projectId, folderId);
  const folders = content.data?.folders ?? [];
  const current = folders.find(f => f.id === folderId);
  const images = (content.data?.files ?? []).filter(f => !f.deletedAt && (INLINE_IMAGE_TYPES as readonly string[]).includes(f.mime) && f.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())).sort((a, b) => a.name.localeCompare(b.name));
  const go = (id: string | null) => { setFolderId(id); setSearch(''); };
  return <div className="space-y-3" data-task-image-picker="" aria-label={t('design.fromStore')}>
    <p className="text-sm font-medium">{t('design.fromStore')}</p>
    <nav className="flex flex-wrap items-center gap-2 text-sm" aria-label={t('design.imageFolders')}>
      <Button variant="ghost" disabled={disabled || !folderId} onClick={() => go(null)}>{t('tools.files')}</Button>
      {folderId && <>
        <Button variant="ghost" disabled={disabled} onClick={() => go(current?.parentId ?? null)}>{t('design.parentFolder')}</Button>
        <span className="min-w-0 break-words font-medium" aria-current="page">{current?.name}</span>
      </>}
    </nav>
    {content.isError ? <div role="alert" className="space-y-2 text-sm">
      <p>{t('design.imagesFailed')}</p><Button onClick={() => void content.refetch()}>{t('common.retry')}</Button>
    </div> : content.isPending ? <p role="status" className="text-sm text-zinc-500">{t('common.loading')}</p> : <>
      <ul className="space-y-1" aria-label={t('design.imageFolders')}>
        {folders.filter(f => f.parentId === folderId).sort((a, b) => a.name.localeCompare(b.name)).map(f => <li key={f.id}>
          <button type="button" disabled={disabled} onClick={() => go(f.id)} className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800">
            <FolderOpen className="size-5 shrink-0" aria-hidden /><span className="break-words">{f.name}</span>
          </button>
        </li>)}
      </ul>
      <Input value={search} disabled={disabled} maxLength={200} onChange={e => setSearch(e.target.value)} placeholder={t('design.searchImages')} aria-label={t('design.searchImages')} />
      {images.length ? <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4" aria-label={t('design.projectImages')}>
        {images.map(f => <li key={f.id}>
          <button type="button" disabled={disabled} onClick={() => onSelect(f)} aria-pressed={selected === f.id} aria-label={f.name} title={f.name} className="block w-full overflow-hidden rounded-lg border-2 border-transparent text-left aria-pressed:border-[var(--color-accent)]">
            <img src={imagePreviewUrl(`/api/files/${f.id}/download?v=${f.version}`, 320)} alt="" loading="lazy" decoding="async" draggable={false} className="aspect-square w-full object-cover" />
            <span className="block truncate px-1 py-2 text-xs">{f.name}</span>
          </button>
        </li>)}
      </ul> : <p className="text-sm text-zinc-500">{t(search.trim() ? 'design.noImageHits' : 'design.noFolderImages')}</p>}
    </>}
  </div>;
}
