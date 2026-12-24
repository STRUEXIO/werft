import { ContentDragItem } from '../areas/ContentAreaDrag.js';
import { FileFolderMenu, FolderDropFrame } from './FileFolderMove.js';
import '../../i18n/deLazy.js';
import { Check, CheckCircle2, Download, Eye, Folder, History, Link2, MessageSquare, RotateCcw, Clock } from 'lucide-react';
import { formatBytes } from '@werft/domain';
import type { FileDto, FileTagDto, FolderDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { toast } from '../../platform/toast.js';
import { copyText } from '../../platform/clipboard.js';
import { storage } from '../../platform/storage.js';
import { useState } from 'react';
import { hueOf } from '../../ui/ViewSwitch.js';
import { downloadUrl } from './FilePreview.js';
import { FileThumbnail } from './FileThumbnail.js';
import { TagChips } from './FileTags.js';

/**
 * Raster – dieselbe Sammlung, Reihenfolge und dieselben Rechte wie die Liste. Kleine Inhaltsvorschauen laden
 * begrenzt und erst in Sichtnähe; Öffnen, Menü und Auswahl laufen weiterhin über die vorhandenen Wege.
 * ADR 0250: Ordner als farbige Kacheln zuerst, Vorschauen im festen Format (zugeschnitten), Typ und Größe als
 * Plakette, Status-Symbole (Fassung, Abnahme, Rückmeldungen) und Schnellaktionen beim Überfahren. Kartengröße
 * klein/mittel/groß per Regler, gemerkt je Gerät.
 */
export type GridSize = 1 | 2 | 3;
const COLS: Record<GridSize, string> = {
  1: 'grid-cols-3 sm:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8',
  2: 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5',
  3: 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3',
};
const SIZE_KEY = 'werft.files.gridSize';

export function useGridSize(): [GridSize, (s: GridSize) => void] {
  const [size, setSize] = useState<GridSize>(() => {
    const v = storage.get<number>(SIZE_KEY);
    return v === 1 || v === 3 ? v : 2;
  });
  return [size, (s) => (storage.set(SIZE_KEY, s), setSize(s))];
}

export function GridSizeSlider({ size, onChange }: { size: GridSize; onChange: (s: GridSize) => void }) {
  return (
    <label className="hidden items-center gap-2 text-xs text-zinc-500 sm:flex" data-grid-size={size}>
      <span className="sr-only">{t('files.cardSize')}</span>
      <span aria-hidden className="size-2 rounded-sm bg-zinc-400" />
      <input type="range" min={1} max={3} step={1} value={size} onChange={(e) => onChange(Number(e.target.value) as GridSize)} aria-label={t('files.cardSize')} aria-valuetext={t(`files.cardSize${size}` as 'files.cardSize1')} className="w-20 accent-[var(--color-accent)]" />
      <span aria-hidden className="size-3 rounded-sm bg-zinc-400" />
    </label>
  );
}

const ext = (f: FileDto) => (/\.([a-z0-9]{1,5})$/i.exec(f.name)?.[1] ?? f.mime.split('/')[1] ?? '').toUpperCase().slice(0, 5);

async function copyLink(f: FileDto) {
  const url = `${location.origin}/p/${f.projectId}/dateien?${new URLSearchParams({ ...(f.folderId ? { ordner: f.folderId } : {}), datei: f.id })}`;
  if (await copyText(url)) toast(t('share.copied'), { kind: 'success' });
  else toast(url);
}

export function FileGrid({ folders, files, tags, onOpenFolder, onOpenFile, selected, size = 2, projectId, allFolders = folders }: { folders: FolderDto[]; files: FileDto[]; tags: FileTagDto[] | undefined; onOpenFolder: (id: string) => void; onOpenFile: (f: FileDto) => void; /** 0.153: im Auswahlmodus wählt Antippen aus */ selected?: Set<string>; size?: GridSize; projectId: string; allFolders?: FolderDto[] }) {
  const small = size === 1;
  return (
    <div className="space-y-3" data-files-grid-wrap="">
      {folders.length > 0 && (
        <ul className={`grid gap-3 ${small ? 'grid-cols-2 sm:grid-cols-4 lg:grid-cols-6' : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5'}`} aria-label={t('files.folders')} data-files-folders="">
          {folders.map((f) => {
            const h = hueOf(f.name);
            return (
              <ContentDragItem key={f.id} enabled={!selected} content={{ kind: 'folder', projectId, item: f }} className="relative"><FolderDropFrame folder={f}><div data-folder-id={f.id}>
                <button type="button" onClick={() => onOpenFolder(f.id)} className="group flex min-h-12 w-full items-center gap-3 rounded-xl border px-3 py-3 pr-8 text-left text-sm font-medium transition hover:-translate-y-0.5 hover:shadow-sm motion-reduce:transform-none" style={{ background: `hsl(${h} 70% 50% / 0.08)`, borderColor: `hsl(${h} 50% 50% / 0.25)` }}>
                  <span className="grid size-8 shrink-0 place-items-center rounded-lg" style={{ background: `hsl(${h} 70% 50% / 0.18)`, color: `hsl(${h} 55% 38%)` }}>
                    <Folder className="size-4" aria-hidden fill="currentColor" fillOpacity={0.25} />
                  </span>
                  <span className="truncate">{f.name}</span>
                </button>
              <FileFolderMenu content={{ kind: 'folder', projectId, item: f }} /></div></FolderDropFrame></ContentDragItem>
            );
          })}
        </ul>
      )}
      <ul className={`grid gap-3 ${COLS[size]}`} aria-label={t('layout.grid')} data-files-grid="" data-size={size}>
        {files.map((f) => {
          const sel = selected?.has(f.id);
          const approval = f.approval?.state;
          return (
            <ContentDragItem key={f.id} enabled={!selected} content={{ kind: 'file', projectId, item: f, areaId: allFolders.find(x => x.id === f.folderId)?.areaId ?? null }} className="group relative"><div className="h-full" data-file-id={f.id} aria-label={f.name} data-selected={sel || undefined}>
              <button type="button" onClick={() => onOpenFile(f)} aria-pressed={selected ? sel : undefined} className={`relative flex h-full w-full flex-col overflow-hidden rounded-xl border bg-white text-left shadow-sm dark:bg-zinc-950 ${sel ? 'border-[var(--color-accent)] ring-2 ring-[var(--color-accent)]' : 'border-zinc-200 dark:border-zinc-800'} transition hover:shadow-md focus-visible:border-[var(--color-accent)] dark:hover:border-zinc-700`}>
                {selected && (
                  <span className={`absolute top-2 left-2 z-10 grid size-6 place-items-center rounded-md border-2 ${sel ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-white' : 'border-white bg-black/30'}`} aria-hidden>
                    {sel && <Check className="size-4" strokeWidth={3} />}
                  </span>
                )}
                <span className={`relative block w-full overflow-hidden bg-zinc-50 dark:bg-zinc-900 ${size === 3 ? 'aspect-video' : 'aspect-[4/3]'}`}>
                  <FileThumbnail file={f} fit="cover" />
                  {!selected && (
                    <span className="absolute bottom-2 left-2 rounded-md bg-black/60 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-white backdrop-blur-sm" data-file-badge="">
                      {ext(f)}
                      {!small && <span className="font-normal opacity-80"> · {formatBytes(f.size)}</span>}
                    </span>
                  )}
                  {(f.unread || f.openComments > 0) && (
                    <span className="absolute top-2 right-2 flex gap-1">
                      {f.unread && <span className="rounded-full bg-[var(--color-accent)] px-2 text-[11px] font-medium text-white">{t('fileWork.new')}</span>}
                      {f.openComments > 0 && (
                        <span className="flex items-center gap-0.5 rounded-full bg-amber-100 px-2 text-[11px] text-amber-900 dark:bg-amber-900/60 dark:text-amber-100" title={t('fileWork.open', { n: f.openComments })}>
                          <MessageSquare className="size-3" aria-hidden /> {f.openComments}
                        </span>
                      )}
                    </span>
                  )}
                </span>
                <span className={`block space-y-1 ${small ? 'p-2 pr-8 mr-6' : 'p-3 pr-8 mr-6'}`}>
                  <span className={`block truncate font-medium group-hover:underline ${small ? 'text-xs' : 'text-sm'}`}>{f.name}</span>
                  {!small && (
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-zinc-500">
                      {f.versionCount > 1 && (
                        <span className="inline-flex items-center gap-0.5" title={t('files.versionOf', { n: f.versionNumber })}>
                          <History className="size-3" aria-hidden /> {t('files.versionOf', { n: f.versionNumber })}
                        </span>
                      )}
                      {approval === 'approved' && (
                        <span className="inline-flex items-center gap-0.5 text-emerald-700 dark:text-emerald-400" data-file-approval="approved">
                          <CheckCircle2 className="size-3" aria-hidden /> {t('files.approvedShort')}
                        </span>
                      )}
                      {approval === 'pending' && (
                        <span className="inline-flex items-center gap-0.5 text-amber-700 dark:text-amber-400" data-file-approval="pending">
                          <Clock className="size-3" aria-hidden /> {t('files.pendingShort')}
                        </span>
                      )}
                      {approval === 'changes' && (
                        <span className="inline-flex items-center gap-0.5 text-red-700 dark:text-red-400" data-file-approval="changes">
                          <RotateCcw className="size-3" aria-hidden /> {t('files.changesShort')}
                        </span>
                      )}
                      {f.path && <span className="truncate">{f.path.join(' › ') || t('fileOrder.inRoot')}</span>}
                    </span>
                  )}
                  {!small && <TagChips ids={f.tagIds} tags={tags} max={size === 3 ? 4 : 2} />}
                </span>
              </button>
              {!selected && !f.id.startsWith('tmp-') && (
                <span className="pointer-events-none absolute top-2 left-2 flex gap-1 opacity-0 transition-opacity group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100" data-file-quick="">
                  <button type="button" onClick={() => onOpenFile(f)} title={t('files.quickPreview')} aria-label={t('files.quickPreview')} className="grid size-8 place-items-center rounded-lg bg-white/95 text-zinc-700 shadow-sm hover:text-[var(--color-accent-text)] dark:bg-zinc-900/95 dark:text-zinc-200">
                    <Eye className="size-4" aria-hidden />
                  </button>
                  <a href={downloadUrl(f)} download={f.name} title={t('files.quickDownload')} aria-label={t('files.quickDownload')} className="grid size-8 place-items-center rounded-lg bg-white/95 text-zinc-700 shadow-sm hover:text-[var(--color-accent-text)] dark:bg-zinc-900/95 dark:text-zinc-200">
                    <Download className="size-4" aria-hidden />
                  </a>
                  <button type="button" onClick={() => void copyLink(f)} title={t('files.quickLink')} aria-label={t('files.quickLink')} className="grid size-8 place-items-center rounded-lg bg-white/95 text-zinc-700 shadow-sm hover:text-[var(--color-accent-text)] dark:bg-zinc-900/95 dark:text-zinc-200">
                    <Link2 className="size-4" aria-hidden />
                  </button>
                </span>
              )}
              <FileFolderMenu content={{ kind: 'file', projectId, item: f, areaId: allFolders.find(x => x.id === f.folderId)?.areaId ?? null }} /></div></ContentDragItem>
          );
        })}
      </ul>
    </div>
  );
}
