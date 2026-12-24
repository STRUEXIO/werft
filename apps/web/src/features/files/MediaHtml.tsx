import { useEffect, useRef, useState } from 'react';
import { copyWithFeedback, enhanceCodeBlocks } from '../docs/codeCopyDom.js';
import { MediaViewer } from './MediaViewer.js';

/** Servergerenderte Notizen (Freigabelinks) öffnen Medienkarten im selben Betrachter wie der Editor. */
export function MediaHtml({ html, className }: { html: string; className: string }) {
  const [media, setMedia] = useState<{ src: string; kind: 'image' | 'video'; name: string } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  // ADR 0251: Kopierknopf an Codeblöcken
  useEffect(() => {
    if (box.current) enhanceCodeBlocks(box.current);
  }, [html]);
  return <>
    <div ref={box} className={className} dangerouslySetInnerHTML={{ __html: html }} onClick={(event) => {
      const target = event.target as HTMLElement;
      // ADR 0251: Klick auf Inline-Code kopiert ihn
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
