import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { EditorContent, useEditor } from '@tiptap/react';
import { docExtensions } from '../src/features/docs/extensions.js';
import { CalloutMenu } from '../src/features/docs/CalloutMenu.js';
import { TextHighlightMenu } from '../src/features/docs/TextHighlightMenu.js';
import { TextColorMenu } from '../src/features/docs/TextColorMenu.js';
import { CALLOUTS } from '../src/features/docs/calloutSchema.js';
import '../src/index.css';

function Fixture() {
  const [reading, setReading] = useState(false);
  const editor = useEditor({ extensions: docExtensions().map((extension) => extension.name === 'starterKit' ? extension.configure({ undoRedo: {} }) : extension),
    content: '<p>Vorbereitung für Montag</p><p>Offene Punkte sammeln</p>', editorProps: { attributes: { class: 'werft-doc outline-none py-4' } } });
  return <main className="mx-auto max-w-3xl p-4">
    <h1 className="text-2xl font-semibold">Besprechungsnotiz</h1>
    <div className="my-4 flex flex-wrap gap-3">
      <button onClick={() => { setReading(!reading); editor?.setEditable(reading); }}>Lesemodus</button>
      <button onClick={() => { document.documentElement.dataset.theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; }}>Hell/Dunkel</button>
      <button onClick={() => editor?.commands.setContent({ type: 'doc', content: Object.entries(CALLOUTS).map(([kind]) => ({ type: 'werftCallout', attrs: { kind }, content: [{ type: 'paragraph', content: [{ type: 'text', text: { info: 'Das nächste Treffen findet am Montag um 9 Uhr statt.', tip: 'Unterlagen bitte vor dem Treffen durchsehen.', question: 'Wer übernimmt die Vorbereitung für das Sommerfest?', warning: 'Die Rückmeldung brauchen wir bis Freitag.', danger: 'Der Raum ist noch nicht bestätigt.', success: 'Die Einladungen sind verschickt.', decision: 'Wir starten mit der kleinen Veranstaltungsvariante.' }[kind] || '', marks: kind === 'warning' ? [{ type: 'textHighlight', attrs: { color: 'yellow' } }, { type: 'textColor', attrs: { color: 'red' } }] : [] }] }] })) })}>Beispiele</button>
    </div>
    {editor && !reading && <div role="toolbar" aria-label="Formatierung" className="flex border-b border-zinc-200"><CalloutMenu editor={editor} /><TextHighlightMenu editor={editor} /><TextColorMenu editor={editor} /></div>}
    <EditorContent editor={editor} />
  </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
