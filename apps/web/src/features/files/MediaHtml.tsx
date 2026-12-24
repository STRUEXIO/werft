import { useEffect, useRef, useState } from 'react';
import { copyWithFeedback, enhanceCodeBlocks } from '../docs/codeCopyDom.js';
import { MediaViewer } from './MediaViewer.js';

/** Server rendered notes (sharing links) open media cards in the same viewer as the editor. */
export function MediaHtml({ html, className }: { html: string; className: string }) {
  const [media, setMedia] = useState<{ src: string; kind: 'image' | 'video'; name: string } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  // ADR 0251: Copy button on code blocks
  useEffect(() => {
    if (box.current) enhanceCodeBlocks(box.current);
  }, [html]);
  return <>
    <div ref={box} className={className} dangerouslySetInnerHTML={{ __html: html }} onClick={(event) => {
      const target = event.target as HTMLElement;
      // ADR 0251: Click on inline code copies it
      const code = target.closest('code');
      if (code && !code.closest('pre') && event.currentTarget.contains(code)) return void copyWithFeedback(code.textContent ?? '');
      const link = target.closest<HTMLAnchorElement>('[data-media-open]');
      if (!link || !event.currentTarget.contains(link)) return;
      const url = new URL(link.href, location.href);
      if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return;
      event.preventDefault();
      setMedia({ src: url.href, kind: link.dataset.mediaOpen === 'video' ? 'video' : 'image', name: link.textContent || '' });
    }} />
    {media && <MediaViewer file={{ name: media.name }} kind={media.kind} src={media.src} downloadHref={media.src} onClose={() => setMedia(null)} />}
  </>;
}
