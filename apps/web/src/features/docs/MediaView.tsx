import { imagePreviewUrl } from '../../platform/imagePreview.js';
import '../../i18n/deLazy.js';
import { useState } from 'react';
import { NodeViewWrapper, useEditorState, type NodeViewProps } from '@tiptap/react';
import { Check, ChevronDown, Maximize2, Video } from 'lucide-react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { t } from '../../i18n/index.js';
import { MediaViewer } from '../files/MediaViewer.js';
import { isDocAssetSrc, mediaDisplay } from './mediaSchema.js';
import { Menu } from '../../ui/Menu.js';

const displays = { full: 'docs.mediaFull', wide: 'docs.mediaWide', card: 'docs.mediaCard' } as const;

/** A medium remains the same node, even when switching between preview and card. */
export function MediaView({ node, editor, selected, updateAttributes }: NodeViewProps) {
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const editable = useEditorState({ editor, selector: ({ editor: e }) => e.isEditable });
  const kind = node.type.name === 'video' ? 'video' : 'image';
  const display = mediaDisplay(node.attrs.display);
  const src = isDocAssetSrc(node.attrs.src) ? node.attrs.src : null;
  const name = String(node.attrs.alt || node.attrs.title || t(kind === 'video' ? 'docs.mediaVideo' : 'docs.mediaImage'));
  const show = () => setOpen(true);
  return (
    <NodeViewWrapper className={`doc-media ${selected && editable ? 'doc-media-selected' : ''}`} data-doc-media={kind} data-display={display} contentEditable={false}>
      {src && display === 'card' ? (
        <button type="button" className="doc-media-card" onClick={show} aria-label={t('docs.mediaOpen', { name })}>
          {kind === 'image' && !failed ? <img src={imagePreviewUrl(src, 320)} alt="" loading="lazy" onError={() => setFailed(true)} /> : <Video className="size-8 shrink-0" aria-hidden />}
          <span className="min-w-0 flex-1 truncate text-left">{name}</span>
          <Maximize2 className="size-4 shrink-0" aria-hidden />
        </button>
      ) : src ? (
        <>
          {kind === 'image' ? (
            <button type="button" className="doc-media-image" onClick={show} aria-label={t('docs.mediaOpen', { name })}>
              <img src={imagePreviewUrl(src, 1280)} alt={name} loading="lazy" onError={() => setFailed(true)} />
            </button>
          ) : <video src={src} controls playsInline preload="metadata" aria-label={name} onError={() => setFailed(true)} />}
        </>
      ) : null}
      {(!src || failed) && <p className="text-sm text-zinc-500" role="status">{t('docs.mediaUnavailable')}</p>}
      <div className="doc-media-tools">
        {editable && (
          <div className="flex min-h-11 min-w-0 items-center gap-2 text-sm">
            <span>{t('docs.mediaDisplay')}</span>
            {/* The menu that is open outside the editor separates Selection and Editor Focus. */}
            <Menu text label={t('docs.mediaDisplay')} trigger={<>{t(displays[display])}<ChevronDown className="ml-2 size-4" aria-hidden /></>}>
              <DropdownMenu.RadioGroup value={display} onValueChange={(value) => updateAttributes({ display: mediaDisplay(value) })}>
                {Object.entries(displays).map(([value, label]) => (
                  <DropdownMenu.RadioItem key={value} value={value} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-3 outline-none data-[highlighted]:bg-zinc-100 dark:data-[highlighted]:bg-zinc-800">
                    <span className="size-4"><DropdownMenu.ItemIndicator><Check className="size-4" aria-hidden /></DropdownMenu.ItemIndicator></span>
                    {t(label)}
                  </DropdownMenu.RadioItem>
                ))}
              </DropdownMenu.RadioGroup>
            </Menu>
          </div>
        )}
        {src && display !== 'card' && <button type="button" className="min-h-11 rounded px-2 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800" onClick={show}>{t('docs.mediaLarge')}</button>}
      </div>
      {open && src && <MediaViewer file={{ name }} kind={kind} src={src} downloadHref={src} onClose={() => setOpen(false)} />}
    </NodeViewWrapper>
  );
}
