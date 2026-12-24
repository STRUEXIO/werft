import React, { useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { EditorContent, useEditor } from '@tiptap/react';
import { ListTree, MessageSquare } from 'lucide-react';
import { docExtensions } from '../src/features/docs/extensions.js';
import { NoteSidebar, useNoteOutline, useNotePanel, useWidePage } from '../src/features/docs/NoteOutline.js';
import { Button } from '../src/ui/ui.js';
import '../src/index.css';

function Fixture() {
  const params = new URLSearchParams(location.search);
  const pageId = params.get('seite') || 'briefing';
  const [panel, setPanel] = useNotePanel(params.get('user') || 'mara', params.get('project') || 'museum');
  const [ref, wide] = useWidePage();
  const outlineButton = useRef<HTMLButtonElement>(null);
  const editor = useEditor({ extensions: docExtensions().map(e => e.name === 'starterKit' ? e.configure({ undoRedo: {} }) : e),
    content: '<h2>Ziel des Auftritts</h2><p>Wen wollen wir erreichen? Was soll danach passieren?</p><h2></h2><h2>Standkonzept</h2><ul><li>Fläche und Lage</li><li>Kernbotschaft</li><li>Exponate</li></ul><h3>Zuständigkeiten</h3><p>Messeleitung · Agentur · Standteam</p><h2>Offene Punkte</h2>' + '<p>Abstimmung und nächste Schritte für den gemeinsamen Auftritt.</p>'.repeat(25) + '<h2>Standkonzept</h2><p>Ergebnisse aus der Nachbesprechung</p>' + '<p>Weitere Notizen</p>'.repeat(15),
    editorProps: { attributes: { class: 'werft-doc outline-none py-4' } } });
  const outline = useNoteOutline(editor, pageId);
  const close = () => { if (wide) outlineButton.current?.focus({ preventScroll: true }); setPanel(null); };
  return <><header className="sticky top-0 z-20 border-b border-zinc-200 bg-white px-6 py-5 dark:bg-zinc-950">Messeauftritt · Notizen</header>
    <main className="p-3 lg:p-6"><div className="project-workspace rounded-xl border border-zinc-200 bg-white p-4 dark:bg-zinc-950"><div className="docs-layout" data-page-open="true">
      <aside className="docs-tree"><input className="mb-5 h-11 w-full rounded-lg border border-zinc-200 px-3" placeholder="Seiten durchsuchen …" /><p className="rounded-lg bg-zinc-100 p-3 text-sm dark:bg-zinc-800">Briefing und Standkonzept</p></aside>
      <section className="min-w-0"><div ref={ref} className={panel && wide ? 'grid grid-cols-[minmax(0,1fr)_18rem] gap-6' : ''}>
        <article className="min-w-0"><div className="flex items-start gap-2"><h1 className="min-w-0 flex-1 py-2 text-xl font-semibold">Briefing und Standkonzept</h1>
          <Button ref={outlineButton} variant="ghost" data-outline-toggle="" aria-label="Inhaltsübersicht" aria-expanded={panel === 'outline'} onClick={() => setPanel(panel === 'outline' ? null : 'outline')}><ListTree className="size-4" /></Button>
          <Button variant="ghost" aria-label="Kommentare" onClick={() => setPanel(panel === 'comments' ? null : 'comments')}><MessageSquare className="size-4" /></Button>
        </div><div className="my-3 border-b border-zinc-200 pb-3 text-sm text-zinc-500">Zuletzt geändert von Mara Becker · Gespeichert</div>
        <EditorContent editor={editor} />
        <Button onClick={() => editor?.commands.setContent('<p>Notiz ohne Überschriften</p>')}>Ohne Überschriften</Button>
        <Button onClick={() => document.documentElement.dataset.theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'}>Hell/Dunkel</Button>
        </article>
        <NoteSidebar panel={panel} wide={wide} onChange={setPanel} onClose={close} outline={outline} comments={<div data-comments=""><h2>Kommentare</h2><Button onClick={close}>Schließen</Button></div>} />
      </div></section>
    </div></div></main></>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
