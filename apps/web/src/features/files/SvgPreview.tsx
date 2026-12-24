import { useEffect, useState, type ReactNode } from 'react';
import { t } from '../../i18n/index.js';
import { loadSvgImage } from './svg.js';

/** Gemeinsame, nicht interaktive Bildvorschau für Ablage und Anhänge. */
export function SvgPreview({ url, children }: { url: string; children: (src: string, onError: () => void) => ReactNode }) {
  const [state, setState] = useState<{ url: string; src?: string; failed?: boolean } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
    void loadSvgImage(url, signal).then(src => {
      if (!controller.signal.aborted) setState({ url, src });
    }).catch(() => {
      if (!controller.signal.aborted) setState({ url, failed: true });
    });
    return () => controller.abort();
  }, [url]);
  if (state?.url === url && state.failed) return <p role="status" className="p-4 text-sm">{t('files.previewError')}</p>;
  if (state?.url !== url || !state.src) return <p role="status" className="p-4 text-sm">{t('common.loading')}</p>;
  return children(state.src, () => setState({ url, failed: true }));
}
