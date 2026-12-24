import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { EditorContent, useEditor } from '@tiptap/react';
import { docExtensions } from '../src/features/docs/extensions.js';
import { LinkPopover } from '../src/features/docs/LinkPopover.js';
import '../src/index.css';

function Fixture() {
  const [opened, setOpened] = useState('');
  const editor = useEditor({
    extensions: docExtensions().map((extension) => extension.name === 'starterKit' ? extension.configure({ undoRedo: {} }) : extension),
    content: '<p><a href="/first">Erster Link</a></p>' + '<p>Besprechungsnotiz mit viel Text.</p>'.repeat(55) + '<p><a href="/task">Verlinkte Aufgabe</a></p><p>Weiter schreiben</p>',
    editorProps: { attributes: { class: 'werft-doc' } },
  });
  return <main className="mx-auto max-w-3xl p-4">
    <button onClick={() => editor?.setEditable(!editor.isEditable)}>Lesemodus wechseln</button>
    <output aria-label="Geöffnet">{opened}</output>
    <EditorContent editor={editor} />
    {editor && <LinkPopover editor={editor} onOpen={setOpened} preview={(href) => `Vorschau ${href}`} />}
  </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
