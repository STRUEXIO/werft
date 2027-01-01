import { textFileFormat } from '@werft/domain';
import { lazy, Suspense, useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AttachmentDto, FilePreviewDto } from '@werft/contracts';
import { api } from '../../platform/api.js';
import { preview } from '../../platform/preview.js';
import { t } from '../../i18n/index.js';
import { MediaViewer, mediaKind } from '../files/MediaViewer.js';

const MarkdownPreview = lazy(() => import('../files/MarkdownPreview.js'));
const OFFICE = /\.(docx|xlsx|pptx|odt|ods|odp)$/i;
const TEXT = /^(text\/|application\/(json|xml|csv)(?:$|[;+]))/;
const TEXT_MAX = 512 * 1024;

/** Shared media window over the open task; original download always remains accessible. */
export function AttachmentPreview({ attachment: a, onClose, baseUrl, position }: { attachment: Pick<AttachmentDto, 'id' | 'projectId' | 'mime' | 'name' | 'size'>; onClose: () => void; baseUrl?: string; position?: string | undefined }) {
  const markdown = textFileFormat(a.name, a.mime) === 'md';
  const kind = mediaKind(a.mime, a.name);
  const url = baseUrl ?? `/api/attachments/${a.id}`;
  const office = !kind && OFFICE.test(a.name);
  const q = useQuery({
    queryKey: ['p', a.projectId, 'attachment-preview', a.id, preview()?.userId ?? null],
    queryFn: ({ signal }) => api.get<Omit<FilePreviewDto, 'versionId'>>(`${url}/preview`, { signal }),
    enabled: office,
    staleTime: 0,
    gcTime: 0,
    refetchInterval: query => query.state.data?.state === 'pending' ? 1500 : false,
  });
  const pdf = office && q.data?.state === 'ready';
  return <MediaViewer position={position} file={a} kind={kind ?? (pdf ? 'pdf' : 'document')} src={pdf ? `${url}/preview.pdf` : kind === 'image' ? `${url}?inline=1` : url} downloadHref={url} onClose={onClose}>
    {!kind && !pdf && (office ? <div className="p-6 text-sm" role="status">
      {q.isError ? t('files.previewError') : !q.data || q.data.state === 'pending' ? t('office.pending') : t(`office.reason.${q.data.reason ?? 'damaged'}`)}
    </div> : (TEXT.test(a.mime) || markdown || /\.csv$/i.test(a.name)) && a.size <= TEXT_MAX ? <TextPreview url={url} markdown={markdown} /> : <p className="p-6 text-sm">{t('files.noPreview')}</p>)}
  </MediaViewer>;
}

function TextPreview({ url, markdown }: { url: string; markdown: boolean }) {
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void fetch(url, { signal: controller.signal }).then(r => r.ok ? r.text() : Promise.reject(new Error())).then(setText).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [url]);
  if (markdown && text !== null) return <Suspense fallback={<p role="status">{t('common.loading')}</p>}><MarkdownPreview content={text} /></Suspense>;
  return <pre className="p-6 text-sm whitespace-pre-wrap break-words" data-attachment-text="">{failed ? t('files.previewError') : text ?? t('common.loading')}</pre>;
}
