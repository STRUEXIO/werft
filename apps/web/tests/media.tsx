import { initLanguage } from '../src/i18n/index.js';
/** Isolated browser test of real note nodes and upload handlers (replaced API in the test). */
import React from 'react';
import { createRoot } from 'react-dom/client';
import { EditorContent, ReactNodeViewRenderer, useEditor } from '@tiptap/react';
import Collaboration from '@tiptap/extension-collaboration';
import * as Y from 'yjs';
import { docExtensions } from '../src/features/docs/extensions.js';
import { MediaView } from '../src/features/docs/MediaView.js';
import { mediaUploadProps, MediaUploads } from '../src/features/docs/mediaUpload.js';
import '../src/index.css';

const collaborativeDocument = new Y.Doc();
function Fixture() {
  const editor = useEditor({
    extensions: [...docExtensions().map((x) => x.name === 'image' || x.name === 'video' ? x.extend({ addNodeView: () => ReactNodeViewRenderer(MediaView) }) : x), MediaUploads, Collaboration.configure({ document: collaborativeDocument })],
    content: '<p>Besprechungsnotiz</p>',
    editorProps: { ...mediaUploadProps('11111111-1111-4111-8111-111111111111'), attributes: { class: 'werft-doc min-h-96' } },
  });
  return <main className="mx-auto max-w-6xl p-4">
    <h1 className="mb-4 text-2xl">Medien in Besprechungsnotizen</h1>
    <button onClick={() => editor?.setEditable(!editor.isEditable)}>Lesemodus wechseln</button>
    <button onClick={() => editor && localStorage.setItem('media-test', JSON.stringify(editor.getJSON()))}>Stand sichern</button>
    <button onClick={() => editor?.commands.setContent(JSON.parse(localStorage.getItem('media-test') || '{}'))}>Stand laden</button>
    <EditorContent editor={editor} />
  </main>;
}
await initLanguage();
createRoot(document.getElementById('root')!).render(<Fixture />);
