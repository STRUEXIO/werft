import { FileDrop } from '../../ui/FileDrop.js';
import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Download, FileDown, FileUp, Package } from 'lucide-react';
import type { AreaDto, PageDto } from '@werft/contracts';
import { areaChain, pathText } from '../areas/areaPath.js';
import { t, type MessageKey, locale } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { keys, queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Notice } from '../../ui/ui.js';

/**
 * ADR 0137/0138: Wiki portabel. Export klar getrennt: „Paket zum Bearbeiten/Wiederherstellen“ (ZIP mit Markdown, Bildern
 * und verlustfreiem Inhalt) und „Zum Lesen“ (Sammel-PDF bzw. Word mit Inhaltsverzeichnis). Import mit Vorschau vor dem
 * Anlegen: Struktur, Bilder, bereits Importiertes und Nicht-Übernommenes.
 */
type Preview = { pages: number; images: number; bytes: number; embeds: number; excluded: string[] };
type ImportPreview = { format: 'werft' | 'markdown' | 'html' | 'docx'; pages: { key: string; title: string; depth: number; existing: boolean }[]; images: number; existing: number; warnings: string[]; unsupported: string[] };
const mb = (b: number) => (b / 1024 / 1024).toLocaleString(locale, { maximumFractionDigits: 1 });

export function ExportSheet({ projectId, page, onClose }: { projectId: string; page: PageDto | null; onClose: () => void }) {
  const [scope, setScope] = useState<'page' | 'all'>(page ? 'page' : 'all');
  const root = scope === 'page' && page ? page.id : 'all';
  const pv = useQuery({ queryKey: ['p', projectId, 'pages', 'package', root], queryFn: () => api.get<Preview>(`/api/projects/${projectId}/pages/package/preview?root=${root}`) });
  const href = (kind: 'package' | 'collection', format?: string) => `/api/projects/${projectId}/pages/${kind}?root=${root}${format ? `&format=${format}` : ''}`;
  return (
    <Sheet open onClose={onClose} title={t('wiki.exportTitle')}>
      <div className="space-y-6" data-wiki-export="">
        {page && (
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t('wiki.scope')}</legend>
            {(['page', 'all'] as const).map((s) => (
              <label key={s} className="flex min-h-10 items-center gap-2 text-sm">
                <input type="radio" checked={scope === s} onChange={() => setScope(s)} data-export-scope={s} /> {s === 'page' ? t('wiki.scopePage', { title: page.title }) : t('wiki.scopeAll')}
              </label>
            ))}
          </fieldset>
        )}
        {pv.data && (
          <p className="text-sm" data-export-preview="">
            {t('wiki.previewLine', { pages: pv.data.pages, images: pv.data.images, mb: mb(pv.data.bytes) })}
            {pv.data.embeds > 0 && <span className="block text-zinc-600 dark:text-zinc-400">{t('wiki.previewEmbeds', { n: pv.data.embeds })}</span>}
            <span className="block text-zinc-600 dark:text-zinc-400">{t('wiki.excluded')}</span>
          </p>
        )}
        <section className="space-y-2">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <Package className="size-4" aria-hidden /> {t('wiki.packageTitle')}
          </h3>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('wiki.packageHint')}</p>
          <a href={href('package')} download className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[var(--color-accent)] px-4 text-sm font-medium text-on-accent" data-export-package="">
            <Download className="size-4" aria-hidden /> {t('wiki.packageDownload')}
          </a>
        </section>
        <section className="space-y-2 border-t border-zinc-200 pt-4 dark:border-zinc-800">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <FileDown className="size-4" aria-hidden /> {t('wiki.readTitle')}
          </h3>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('wiki.readHint')}</p>
          <div className="flex flex-wrap gap-2">
            <a href={href('collection', 'pdf')} download className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-zinc-300 px-4 text-sm dark:border-zinc-700" data-export-pdf="">
              PDF
            </a>
            <a href={href('collection', 'docx')} download className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-zinc-300 px-4 text-sm dark:border-zinc-700" data-export-docx="">
              Word
            </a>
          </div>
        </section>
      </div>
    </Sheet>
  );
}

export function ImportSheet({ projectId, pages, areas, areaId, onClose }: { projectId: string; pages: PageDto[]; areas: AreaDto[]; areaId: string | null; onClose: () => void }) {
  const navigate = useNavigate();
  const [file, setFile] = useState<File | null>(null);
  const [parent, setParent] = useState('');
  // Freeze the opening context; an unavailable destination must never fall back to General.
  const [rootAreaId] = useState(areaId);
  const byId = new Map(pages.map(p => [p.id, p]));
  const parentPage = byId.get(parent);
  const targetAreaId = parent ? parentPage?.areaId ?? null : rootAreaId;
  const targetAvailable = (!parent || !!parentPage) && (!targetAreaId || areas.some(a => a.id === targetAreaId));
  const areaName = (id: string | null) => id ? pathText(areaChain(areas, id)) : t('areas.general');
  const pageName = (page: PageDto) => {
    const chain = [page];
    for (let id = page.parentId; id && chain.length <= pages.length;) {
      const p = byId.get(id);
      if (!p || chain.includes(p)) break;
      chain.unshift(p); id = p.parentId;
    }
    return `${areaName(page.areaId)} · ${chain.map(p => p.title).join(' › ')}`;
  };
  const destination = parentPage ? pageName(parentPage) : areaName(rootAreaId);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [existing, setExisting] = useState<'skip' | 'copy'>('skip');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (qs: string, f: File) => {
    const r = await fetch(`/api/projects/${projectId}/pages/import?${qs}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-werft-upload': '1', 'x-file-name': encodeURIComponent(f.name) }, body: f });
    const data = await r.json();
    if (!r.ok) throw new ApiError(r.status, data);
    return data;
  };
  async function pick(f: File | null) {
    setFile(f);
    setPreview(null);
    setError(null);
    if (!f) return;
    setBusy(true);
    try {
      setPreview(await send('preview=1', f));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('error.generic'));
    } finally {
      setBusy(false);
    }
  }
  async function run() {
    if (!file || !targetAvailable) return;
    setBusy(true);
    try {
      const r = (await send(`opId=${newOpId()}&existing=${existing}${parent ? `&parent=${parent}` : rootAreaId ? `&area=${rootAreaId}` : ''}`, file)) as { created: number; skipped: number; rootIds: string[] };
      void queryClient.invalidateQueries({ queryKey: keys.pages(projectId) });
      toast(t('wiki.imported', { n: r.created, skipped: r.skipped }));
      onClose();
      if (r.rootIds[0]) void navigate({ to: '/p/$projectId/notizen', params: { projectId }, search: { seite: r.rootIds[0] } });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('error.generic'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet open onClose={onClose} title={t('wiki.importTitle')}>
      <div className="space-y-4" data-wiki-import="">
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('wiki.importHint')}</p>
        <FileDrop label={t('wiki.file')} accept=".zip,.md,.markdown,.txt,.html,.htm,.docx" disabled={busy} onFiles={files => void pick(files[0] ?? null)} inputProps={{ 'data-import-file': '' }} />
        <label className="block space-y-1 text-sm">
          <span className="font-medium">{t('wiki.target')}</span>
          <select value={parent} disabled={busy} onChange={(e) => setParent(e.target.value)} className="min-h-11 w-full rounded-lg border border-zinc-300 bg-white px-3 dark:border-zinc-700 dark:bg-zinc-900" data-import-target="">
            <option value="">{t('wiki.targetTop')} · {areaName(rootAreaId)}</option>
            {pages.map((p) => (
              <option key={p.id} value={p.id}>
                {pageName(p)}
              </option>
            ))}
          </select>
        </label>
        <p className="break-words text-sm" data-import-destination="">{targetAvailable ? t('wiki.destination', { name: destination }) : t('wiki.targetUnavailable')}</p>
        {error && <Notice kind="error">{error}</Notice>}
        {preview && (
          <section className="space-y-2" data-import-preview="">
            <h3 className="text-sm font-semibold">{t('wiki.previewTitle', { n: preview.pages.length, images: preview.images })}</h3>
            <ul className="max-h-60 overflow-auto rounded-lg border border-zinc-200 p-2 text-sm dark:border-zinc-800">
              {preview.pages.map((p) => (
                <li key={p.key} style={{ paddingLeft: p.depth * 16 }} className="flex min-h-8 items-center gap-2" data-import-page={p.title}>
                  <span className="min-w-0 truncate">{p.title}</span>
                  {p.existing && <span className="shrink-0 rounded-full bg-amber-100 px-2 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-200">{t('wiki.already')}</span>}
                </li>
              ))}
            </ul>
            {preview.unsupported.length > 0 && (
              <Notice>
                {t('wiki.unsupported')} {preview.unsupported.map((u) => t(`wiki.unsupported.${u}` as MessageKey)).join(', ')}
              </Notice>
            )}
            {/* N08 (0.142): Verweise, deren Ziel nicht im Paket liegt – bleiben lesbar, werden aber einzeln genannt */}
            {preview.warnings.some((w) => w.startsWith('link:')) && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-2 text-sm dark:border-amber-800 dark:bg-amber-950/40" data-import-links="">
                <p className="font-medium">{t('wiki.linksUnresolved')}</p>
                <ul className="mt-1 list-disc pl-4 text-xs">
                  {preview.warnings
                    .filter((w) => w.startsWith('link:'))
                    .slice(0, 20)
                    .map((w, i) => {
                      const [, page, ...href] = w.split(':');
                      return <li key={i}>{t('wiki.linkUnresolved', { page: page ?? '', href: href.join(':') })}</li>;
                    })}
                </ul>
              </div>
            )}
            {preview.warnings.some((w) => w.startsWith('edited:')) && (
              <Notice>
                {t('wiki.editedMd', { pages: preview.warnings.filter((w) => w.startsWith('edited:')).map((w) => w.slice(7)).join(', ') })}
              </Notice>
            )}
            {preview.existing > 0 && (
              <fieldset className="space-y-1 text-sm" data-import-existing="">
                <legend className="font-medium">{t('wiki.existingTitle', { n: preview.existing })}</legend>
                {(['skip', 'copy'] as const).map((x) => (
                  <label key={x} className="flex min-h-10 items-center gap-2">
                    <input type="radio" checked={existing === x} onChange={() => setExisting(x)} /> {t(`wiki.existing.${x}` as MessageKey)}
                  </label>
                ))}
              </fieldset>
            )}
            <p className="text-xs text-zinc-500">{t('wiki.importSafe')}</p>
          </section>
        )}
        <Button variant="primary" busy={busy} disabled={!preview || !file || !targetAvailable} onClick={() => void run()} data-import-run="">
          <FileUp className="size-4" aria-hidden /> {t('wiki.importRun')}
        </Button>
      </div>
    </Sheet>
  );
}
