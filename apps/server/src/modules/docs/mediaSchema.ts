/** In Browser und Server identisch halten; Darstellung bleibt Teil des Yjs-Dokuments. */
import { Node } from '@tiptap/core';
import type { DOMOutputSpec, TagParseRule } from '@tiptap/pm/model';
import Image from '@tiptap/extension-image';

export const mediaDisplay = (value: unknown): 'full' | 'wide' | 'card' => value === 'wide' || value === 'card' ? value : 'full';
export const isDocAssetSrc = (src: unknown): src is string => typeof src === 'string' && /^\/api\/doc-assets\/[0-9a-f-]{36}$/.test(src);
const displayAttribute = {
  display: {
    default: 'full',
    parseHTML: (el: HTMLElement) => mediaDisplay(el.closest('[data-doc-media]')?.getAttribute('data-display') ?? el.getAttribute('data-display')),
    rendered: false,
  },
};

export function mediaParseRules(kind: 'image' | 'video', internalOnly = false): TagParseRule[] {
  const tag = kind === 'image' ? 'img' : 'video';
  return [
    {
      tag: `figure[data-doc-media="${kind}"]`,
      getAttrs: (el) => {
        const media = el.querySelector(tag);
        const src = media?.getAttribute('src');
        if (!media || !src || (internalOnly && !isDocAssetSrc(src))) return false;
        return { src, alt: media.getAttribute(kind === 'image' ? 'alt' : 'title'), title: media.getAttribute('title'), display: mediaDisplay(el.getAttribute('data-display')) };
      },
    },
    { tag: `${tag}[src]`, getAttrs: (el) => internalOnly && !isDocAssetSrc(el.getAttribute('src')) ? false : null },
  ];
}

function renderMedia(kind: 'image' | 'video', attrs: Record<string, unknown>): DOMOutputSpec {
  const display = mediaDisplay(attrs.display);
  const src = String(attrs.src ?? '');
  const name = String(attrs.alt || attrs.title || (kind === 'image' ? 'Bild' : 'Video'));
  const media: DOMOutputSpec = kind === 'image'
    ? ['img', { src, alt: name, ...(attrs.title ? { title: String(attrs.title) } : {}) }]
    : ['video', { src, title: name, controls: '', playsinline: '', preload: 'metadata' }];
  return ['figure', { 'data-doc-media': kind, 'data-display': display },
    ...(display === 'card'
      ? [['a', { href: src, 'data-media-open': kind }, ...(kind === 'image' ? [media] : []), ['span', {}, name]] as DOMOutputSpec]
      : [media]),
    // Der Videoknoten muss auch in der Kartenansicht in HTML rekonstruierbar bleiben.
    ...(display === 'card' && kind === 'video' ? [['video', { src, title: name, hidden: '', preload: 'none' }] as DOMOutputSpec] : []),
  ];
}

export const DocImage = Image.configure({ inline: false, allowBase64: false }).extend({
  parseHTML: () => mediaParseRules('image'),
  addAttributes() { return { ...this.parent?.(), ...displayAttribute }; },
  renderHTML({ node }) { return renderMedia('image', node.attrs); },
});

export const DocVideo = Node.create({
  name: 'video',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,
  addAttributes() {
    return {
      src: { default: null },
      alt: { default: null, parseHTML: (el) => el.getAttribute('title') },
      title: { default: null },
      ...displayAttribute,
    };
  },
  parseHTML: () => mediaParseRules('video'),
  renderHTML({ node }) { return renderMedia('video', node.attrs); },
});
