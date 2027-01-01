import '../../i18n/deLazy.js';
import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Download, Maximize2, Minus, Plus, X } from 'lucide-react';
import { INLINE_IMAGE_TYPES } from '@werft/domain';
import type { FileDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { captureTrigger, returnFocus } from '../../platform/focusReturn.js';
import { isSvg } from './svg.js';
import { SvgPreview } from './SvgPreview.js';

/**
 * 0.146: Watch media large – images and PDFs with zoom, video/audio with playback – in a screen-filled window
 * above the file workstation. The sidebar remains the workspace (returns, markers); view only here. Office
 * files use their PDF preview.
 */
export type MediaKind = 'image' | 'svg' | 'pdf' | 'video' | 'audio';
export function mediaKind(mime: string, name: string): MediaKind | null {
  if (isSvg(mime, name)) return 'svg';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if ((INLINE_IMAGE_TYPES as readonly string[]).includes(mime)) return 'image';
  if (mime === 'application/pdf' || name.toLowerCase().endsWith('.pdf')) return 'pdf';
  return null;
}

const STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];

export function MediaViewer({ file, kind, src, downloadHref, onClose, children, position }: { position?: string | undefined; file: Pick<FileDto, 'name'>; kind: MediaKind | 'document'; src: string; downloadHref?: string | null; onClose: () => void; children?: ReactNode }) {
  const trigger = useRef(captureTrigger());
  // Zoom: zero = fit, otherwise factor to the natural size (image) or to the window width (PDF)
  const [zoom, setZoom] = useState<number | null>(null);
  const zoomable = kind === 'image' || kind === 'svg' || kind === 'pdf';
  const step = (dir: 1 | -1) =>
    setZoom((z) => {
      const cur = z ?? 1;
      const next = dir > 0 ? STEPS.find((s) => s > cur + 0.001) : [...STEPS].reverse().find((s) => s < cur - 0.001);
      return next ?? cur;
    });
  // Keyboard: + / − / 0 (fit)
  useEffect(() => {
    if (!zoomable) return;
    const on = (e: KeyboardEvent) => {
      if (e.key === '+' || e.key === '=') (e.preventDefault(), step(1));
      else if (e.key === '-') (e.preventDefault(), step(-1));
      else if (e.key === '0') (e.preventDefault(), setZoom(null));
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [zoomable]); // eslint-disable-line react-hooks/exhaustive-deps
  const btn = 'grid size-11 shrink-0 place-items-center rounded-lg text-zinc-100 hover:bg-white/10 disabled:opacity-40';
  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/90" />
        <Dialog.Content aria-describedby={undefined}
          onEscapeKeyDown={e => { e.preventDefault(); e.stopImmediatePropagation(); onClose(); }}
          onCloseAutoFocus={e => { if (returnFocus(trigger.current)) e.preventDefault(); }} className="fixed inset-0 z-50 flex flex-col text-zinc-100 outline-none" data-media-viewer={kind}>
          <div className="flex items-center gap-1 px-2 py-1 pt-[max(0.25rem,env(safe-area-inset-top))]">
            <Dialog.Title className="min-w-0 flex-1 truncate px-2 text-sm font-medium">{file.name}{position && <span className="block whitespace-normal text-xs">{position}</span>}</Dialog.Title>
            {zoomable && (
              <div className="flex items-center gap-1" role="group" aria-label={t('media.zoom')}>
                <button type="button" className={btn} onClick={() => step(-1)} aria-label={t('media.zoomOut')} data-media-zoom-out="">
                  <Minus className="size-5" aria-hidden />
                </button>
                <button type="button" className="min-h-11 min-w-16 rounded-lg px-2 text-sm tabular-nums hover:bg-white/10" onClick={() => setZoom(zoom === null ? 1 : null)} aria-label={zoom === null ? t('media.actual') : t('media.fit')} data-media-zoom={zoom ?? 'fit'}>
                  {zoom === null ? t('media.fitShort') : `${Math.round(zoom * 100)} %`}
                </button>
                <button type="button" className={btn} onClick={() => step(1)} aria-label={t('media.zoomIn')} data-media-zoom-in="">
                  <Plus className="size-5" aria-hidden />
                </button>
              </div>
            )}
            {downloadHref && <a href={downloadHref} download={file.name} className={btn} aria-label={position ? t('attach.download', { name: file.name + ' · ' + position }) : t('files.download')}>
              <Download className="size-5" aria-hidden />
            </a>}
            <Dialog.Close className={btn} aria-label={t('common.close')} data-dialog-close="">
              <X className="size-5" aria-hidden />
            </Dialog.Close>
          </div>
          <div className="relative min-h-0 flex-1 overflow-auto overscroll-contain" data-media-stage="">
            {children}
            {kind === 'image' && <ZoomImage src={src} alt={file.name} zoom={zoom} onDouble={() => setZoom(zoom === null ? 1 : null)} />}
            {kind === 'svg' && <SvgPreview url={src}>{(image, onError) => <ZoomImage src={image} alt={file.name} zoom={zoom} onError={onError} onDouble={() => setZoom(zoom === null ? 1 : null)} />}</SvgPreview>}
            {kind === 'pdf' && <PdfPages url={src} zoom={zoom ?? 1} />}
            {kind === 'video' && (
              <div className="flex h-full items-center justify-center p-2">
                <video controls playsInline preload="metadata" src={src} className="max-h-full max-w-full" aria-label={file.name} />
              </div>
            )}
            {kind === 'audio' && (
              <div className="flex h-full items-center justify-center p-4">
                <audio controls preload="metadata" src={src} className="w-full max-w-xl" aria-label={file.name} />
              </div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function ZoomImage({ src, alt, zoom, onDouble, onError }: { src: string; alt: string; zoom: number | null; onDouble: () => void; onError?: () => void }) {
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  if (zoom === null)
    return (
      <div className="flex h-full items-center justify-center p-2">
        <img src={src} alt={alt} onError={onError} onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} onDoubleClick={onDouble} className="max-h-full max-w-full object-contain" data-media-image="" />
      </div>
    );
  // zoomed: real size × factor, move over scrolling of the area (mouse, touch, keyboard)
  return (
    <div className="grid min-h-full min-w-full place-items-center p-2" style={{ width: natural ? natural.w * zoom + 16 : undefined }}>
      <img src={src} alt={alt} onError={onError} onDoubleClick={onDouble} style={natural ? { width: natural.w * zoom, height: natural.h * zoom, maxWidth: 'none' } : { transform: `scale(${zoom})` }} data-media-image="" />
    </div>
  );
}

function PdfPages({ url, zoom }: { url: string; zoom: number }) {
  const box = useRef<HTMLDivElement>(null);
  const doc = useRef<Awaited<ReturnType<typeof import('./pdf.js').openPdf>> | null>(null);
  const [pages, setPages] = useState(0);
  const [shown, setShown] = useState(20);
  const [error, setError] = useState(false);
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const [{ openPdf }, bytes] = await Promise.all([import('./pdf.js'), fetch(url).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))]);
        const d = await openPdf(bytes);
        if (!alive) return d.destroy();
        doc.current = d;
        setPages(d.pages);
      } catch {
        if (alive) setError(true);
      }
    })();
    return () => {
      alive = false;
      doc.current?.destroy();
    };
  }, [url]);
  // Redraw at each zoom (sharp instead of upscaled)
  useEffect(() => {
    const d = doc.current;
    const el = box.current;
    if (!d || !el) return;
    const width = Math.round(Math.min(el.parentElement!.clientWidth - 16, 1000) * zoom);
    let alive = true;
    void (async () => {
      for (const [i, c] of [...el.querySelectorAll('canvas')].entries()) {
        if (!alive) return;
        await d.render(i + 1, c, width).catch(() => {});
      }
    })();
    return () => {
      alive = false;
    };
  }, [pages, shown, zoom]);
  if (error) return <p className="p-4 text-sm">{t('files.pdfError')}</p>;
  return (
    <div ref={box} className="flex w-max min-w-full flex-col items-center gap-3 p-2" aria-label={t('files.pdfPages', { n: pages })} data-media-pdf={pages}>
      {!pages && <p className="text-sm">{t('common.loading')}</p>}
      {Array.from({ length: Math.min(pages, shown) }, (_, i) => (
        <canvas key={i} className="block bg-white shadow" aria-label={t('files.pdfPage', { n: i + 1 })} />
      ))}
      {pages > shown && (
        <button type="button" className="min-h-11 rounded-lg px-3 text-sm hover:bg-white/10" onClick={() => setShown((s) => s + 20)}>
          {t('files.pdfMore', { n: pages - shown })}
        </button>
      )}
    </div>
  );
}

/** Open large button above the preview */
export function OpenLargeButton({ onOpen }: { onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm font-medium text-[var(--color-accent-text)] hover:bg-zinc-100 dark:hover:bg-zinc-800" data-media-open="">
      <Maximize2 className="size-4" aria-hidden /> {t('media.open')}
    </button>
  );
}
