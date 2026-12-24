import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { FilePreviewDto, SharedTaskFile, SharedMaterialFile } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { MediaViewer, mediaKind } from '../files/MediaViewer.js';

export default function SharedTaskMedia({ file, onClose }: { file: SharedTaskFile | SharedMaterialFile; onClose: () => void }) {
  const kind = mediaKind(file.mime, file.name);
  const office = !kind && /\.(docx|xlsx|pptx|odt|ods|odp)$/i.test(file.name);
  const query = useQuery({ queryKey: ['shares', 'task-media', file.officeUrl], queryFn: async ({ signal }) => {
    const r = await fetch(file.officeUrl, { signal }); if (!r.ok) throw new Error(); return r.json() as Promise<FilePreviewDto>;
  }, enabled: office, gcTime: 0, staleTime: 0, refetchInterval: q => q.state.data?.state === 'pending' ? 2000 : false });
  const pdf = office && query.data?.state === 'ready';
  return <MediaViewer file={file} kind={kind ?? (pdf ? 'pdf' : 'document')} src={pdf ? file.officePdfUrl : file.previewUrl} downloadHref={file.downloadUrl} onClose={onClose}>
    {!kind && !pdf && (office ? <p className="p-6 text-sm" role="status">{query.isError ? t('files.previewError') : !query.data || query.data.state === 'pending' ? t('office.pending') : t(`office.reason.${query.data.reason ?? 'damaged'}`)}</p>
      : /^(text\/|application\/(json|xml|csv))/.test(file.mime) && file.size <= 512 * 1024 ? <SharedText url={file.previewUrl} /> : <p className="p-6 text-sm">{t('files.noPreview')}</p>)}
  </MediaViewer>;
}
function SharedText({ url }: { url: string }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => { const controller = new AbortController(); void fetch(url, { signal: controller.signal }).then(r => { if (!r.ok) throw new Error(); return r.text(); }).then(setText).catch(() => { if (!controller.signal.aborted) setText(t('files.previewError')); }); return () => controller.abort(); }, [url]);
  return <pre className="whitespace-pre-wrap break-words p-6 text-sm">{text ?? t('common.loading')}</pre>;
}
