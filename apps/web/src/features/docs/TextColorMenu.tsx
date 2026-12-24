import '../../i18n/deLazy.js';
import { useEditorState, type Editor } from '@tiptap/react';
import { Baseline } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { Menu, MenuItem, MenuSeparator } from '../../ui/Menu.js';
import { TEXT_COLORS, type TextColor } from './textColorSchema.js';

export function TextColorMenu({ editor }: { editor: Editor }) {
  const active = useEditorState({ editor, selector: ({ editor: e }) => e.isActive('textColor') });
  return <Menu onCloseAutoFocus={() => editor.view.focus()} label={t('docs.textColor')} trigger={<Baseline className={`size-4 ${active ? 'text-[var(--color-accent-text)]' : ''}`} aria-hidden />}>
    {() => <>
      <MenuItem onSelect={() => { if (editor.isEditable) { editor.chain().unsetMark('textColor').run(); } }}>{t('docs.textColorDefault')}</MenuItem>
      <MenuSeparator />
      {(Object.keys(TEXT_COLORS) as TextColor[]).map((color) => <MenuItem key={color} onSelect={() => {
        if (editor.isEditable) { editor.chain().setMark('textColor', { color }).run(); }
      }}><span className="mr-2 inline-block size-4 rounded border border-black/20" style={{ backgroundColor: TEXT_COLORS[color] }} aria-hidden />{t(`docs.marker.${color}`)}</MenuItem>)}
    </>}
  </Menu>;
}
