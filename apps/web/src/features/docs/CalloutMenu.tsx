import '../../i18n/deLazy.js';
import { useEditorState, type Editor } from '@tiptap/react';
import { Info } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { Menu, MenuItem, MenuSeparator } from '../../ui/Menu.js';
import { CALLOUTS, type CalloutKind } from './calloutSchema.js';

export function CalloutMenu({ editor }: { editor: Editor }) {
  const active = useEditorState({ editor, selector: ({ editor: e }) => e.isActive('werftCallout') });
  return <Menu onCloseAutoFocus={() => editor.view.focus()} label={t('docs.callout')} trigger={<Info className={`size-4 ${active ? 'text-[var(--color-accent-text)]' : ''}`} aria-hidden />}>
    {() => <>
      {(Object.keys(CALLOUTS) as CalloutKind[]).map((kind) => <MenuItem key={kind} onSelect={() => {
        if (!editor.isEditable) return;
        const chain = editor.chain();
        if (editor.isActive('werftCallout')) chain.updateAttributes('werftCallout', { kind }).run();
        else chain.wrapIn('werftCallout', { kind }).run();

      }}><span className="inline-block w-6" aria-hidden>{CALLOUTS[kind].icon}</span>{t(`docs.callout.${kind}`)}</MenuItem>)}
      {active && <><MenuSeparator /><MenuItem onSelect={() => {
        if (!editor.isEditable) return;
        editor.chain().command(({ tr }) => {
          const { $from } = tr.selection;
          for (let depth = $from.depth; depth > 0; depth--) {
            if ($from.node(depth).type.name !== 'werftCallout') continue;
            tr.replaceWith($from.before(depth), $from.after(depth), $from.node(depth).content);
            return true;
          }
          return false;
        }).run();

      }}>{t('docs.calloutRemove')}</MenuItem></>}
    </>}
  </Menu>;
}
