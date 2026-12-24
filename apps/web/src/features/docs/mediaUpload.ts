import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorProps, type EditorView } from '@tiptap/pm/view';
import { t } from '../../i18n/index.js';
import { toast } from '../../platform/toast.js';
import { uploadPageImage } from './docActions.js';

const uploads = new PluginKey<DecorationSet>('doc-media-uploads');
/** Platzhalter wandern bei eigenen und gemeinsamen Textänderungen mit der Einfügestelle mit. */
export const MediaUploads = Extension.create({
  name: 'mediaUploads',
  addProseMirrorPlugins: () => [new Plugin<DecorationSet>({
    key: uploads,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, value) {
        let next = value.map(tr.mapping, tr.doc);
        const action = tr.getMeta(uploads) as { add?: { id: object; pos: number }; remove?: object } | undefined;
        if (action?.add) {
          const el = document.createElement('span');
          el.className = 'text-sm text-zinc-500';
          el.textContent = t('docs.mediaUploading');
          el.setAttribute('role', 'status');
          next = next.add(tr.doc, [Decoration.widget(action.add.pos, el, { id: action.add.id, side: 1 })]);
        }
        if (action?.remove) next = next.remove(next.find(undefined, undefined, (s) => s.id === action.remove));
        return next;
      },
    },
    props: { decorations: (state) => uploads.getState(state) },
  })],
});

export function mediaFiles(files: FileList | File[]): File[] {
  return Array.from(files).filter((f) => /^image\/(png|jpeg|gif|webp)$/.test(f.type) || /^video\/(mp4|webm)$/.test(f.type) || /\.(png|jpe?g|gif|webp|mp4|webm)$/i.test(f.name));
}

export function mediaUploadProps(pageId: string, limited = false): Pick<EditorProps, 'handlePaste' | 'handleDrop'> {
  return {
    handlePaste: (view, event) => {
      if (limited || !view.editable) return false;
      const files = mediaFiles(event.clipboardData?.files ?? []);
      if (!files.length) return false;
      event.preventDefault();
      void insertPageMedia(view, pageId, files);
      return true;
    },
    handleDrop: (view, event) => {
      if (limited || !view.editable) return false;
      const files = mediaFiles(event.dataTransfer?.files ?? []);
      if (!files.length) return false;
      event.preventDefault();
      event.stopPropagation();
      const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
      void insertPageMedia(view, pageId, files, pos);
      return true;
    },
  };
}

export async function insertPageMedia(view: EditorView, pageId: string, files: File[], pos = view.state.selection.from): Promise<void> {
  const id = {};
  view.dispatch(view.state.tr.setMeta(uploads, { add: { id, pos } }));
  try {
    for (const file of files) {
      const src = await uploadPageImage(pageId, file);
      if (view.isDestroyed) return;
      const point = uploads.getState(view.state)?.find(undefined, undefined, (s) => s.id === id)[0];
      // Die Einfügestelle wurde während des Hochladens gelöscht: keinen Inhalt anderswo einsetzen.
      if (!point) return;
      const kind = file.type.startsWith('video/') || /\.(mp4|webm)$/i.test(file.name) ? 'video' : 'image';
      const node = view.state.schema.nodes[kind]!.create({ src, alt: file.name, display: 'full' });
      view.dispatch(view.state.tr.replaceWith(point.from, point.from, node));
    }
  } catch (err) {
    toast(err instanceof Error ? err.message : t('docs.mediaFailed'), { kind: 'error' });
  } finally {
    if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(uploads, { remove: id }));
  }
}
