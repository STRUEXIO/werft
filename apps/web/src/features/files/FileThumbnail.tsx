import { imagePreviewUrl } from '../../platform/imagePreview.js';
import { memo, useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { File, FileImage, FileText, Film, Link2, Music, Play } from 'lucide-react';
import { INLINE_IMAGE_TYPES } from '@werft/domain';
import type { FileDto } from '@werft/contracts';
import { preview } from '../../platform/preview.js';
import { downloadUrl, isOffice, useOfficePreview } from './FilePreview.js';
import { thumbnail, TEXT_MAX, THUMB_MAX, type ThumbnailKind } from './thumbnail.js';
import { isSvg } from './svg.js';

export const FileThumbnail = memo(function FileThumbnail({ file, fit = 'contain' }: { file: FileDto; /** ADR 0250: Karten schneiden Bilder auf das feste Format zu */ fit?: 'contain' | 'cover' }) {
  const box = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setNear(entry!.isIntersecting), { rootMargin: '160px' });
    if (box.current) observer.observe(box.current);
    return () => observer.disconnect();
  }, []);
  const real = !file.id.startsWith('tmp-');
  const office = useOfficePreview(file, undefined, near && real);
  let kind: ThumbnailKind | undefined;
  if (isSvg(file.mime, file.name)) kind = 'svg';
  else if ((INLINE_IMAGE_TYPES as readonly string[]).includes(file.mime)) kind = 'image';
  else if (file.mime === 'application/pdf' || /\.pdf$/i.test(file.name) || isOffice(file)) kind = 'pdf';
  else if (file.mime.startsWith('video/')) kind = 'video';
  else if (/^(text\/|application\/(json|xml|csv))/.test(file.mime)) kind = 'text';
  const officeFile = isOffice(file);
  const source = officeFile ? `/api/files/${file.id}/preview.pdf?version=${office.data?.versionId}` : kind === 'image' ? imagePreviewUrl(downloadUrl(file), 320) : downloadUrl(file);
  const q = useQuery({
    queryKey: ['p', file.projectId, 'file-thumbnail', file.id, file.version, file.versionNumber, source, kind, preview()?.userId ?? null],
    queryFn: ({ signal }) => thumbnail(source, kind!, signal),
    enabled: near && real && !!kind && (officeFile ? office.data?.state === 'ready' : kind === 'image' || file.size <= (kind === 'text' ? TEXT_MAX : THUMB_MAX)),
    staleTime: Infinity,
    gcTime: 60_000,
    retry: false,
  });
  const Icon = file.link ? Link2 : file.mime.startsWith('audio/') ? Music : file.mime.startsWith('video/') ? Film : file.mime.startsWith('image/') ? FileImage : kind === 'pdf' || kind === 'text' ? FileText : File;
  return <span ref={box} className="absolute inset-0 grid overflow-hidden place-items-center" aria-hidden="true" data-file-thumbnail={q.data ? kind : 'fallback'}>
    {q.data && 'image' in q.data ? <img src={q.data.image} alt="" className={`size-full ${fit === 'cover' && kind === 'image' ? 'object-cover' : 'object-contain'}`} data-thumb="" />
      : q.data && 'text' in q.data ? <span className="absolute inset-0 overflow-hidden bg-white p-3 font-mono text-[10px] leading-relaxed whitespace-pre-wrap text-zinc-700 break-words">{q.data.text}</span>
      : <Icon className="size-10 text-zinc-400" />}
    {kind === 'video' && q.data && <Play className="absolute size-9 rounded-full bg-black/60 p-2 text-white" />}
  </span>;
});
