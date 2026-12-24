import '../../i18n/deLazy.js';
import { useEditorState, type Editor } from '@tiptap/react';
import { Highlighter } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { Menu, MenuItem, MenuSeparator } from '../../ui/Menu.js';
import { TEXT_HIGHLIGHTS, type TextHighlightColor } from './textHighlightSchema.js';

export function TextHighlightMenu({ editor }: { editor: Editor }) {
  const active = useEditorState({ editor, selector: ({ editor: e }) => e.isActive('textHighlight') });
  return <Menu onCloseAutoFocus={() => editor.view.focus()} label={t('docs.textHighlight')} trigger={<Highlighter className={`size-4 ${active ? 'text-[var(--color-accent-text)]' : ''}`} aria-hidden />}>
    {() => <>
      {(Object.keys(TEXT_HIGHLIGHTS) as TextHighlightColor[]).map((color) => <MenuItem key={color} onSelect={() => {
        if (editor.isEditable) { editor.chain().setMark('textHighlight', { color }).run(); }
      }}><span className="mr-2 inline-block size-4 rounded border border-black/20" style={{ backgroundColor: TEXT_HIGHLIGHTS[color] }} aria-hidden />{t(`docs.marker.${color}`)}</MenuItem>)}
      <MenuSeparator />
      <MenuItem onSelect={() => { if (editor.isEditable) { editor.chain().unsetMark('textHighlight').run(); } }}>{t('docs.textHighlightRemove')}</MenuItem>
    </>}
  </Menu>;
}
