import { TextColorMenu } from './TextColorMenu.js';
import { TextHighlightMenu } from './TextHighlightMenu.js';
import { CalloutMenu } from './CalloutMenu.js';
import { useOpen } from '../project/Linked.js';
import '../../i18n/deLazy.js';
import { CodeCopy } from './codeCopy.js';
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { useAiStatus } from '../ai/useAi.js';
import { writeSel, type WriteSel } from '../ai/writeSel.js';
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react';
import Collaboration from '@tiptap/extension-collaboration';
import CollaborationCaret from '@tiptap/extension-collaboration-caret';
import { useNavigate } from '@tanstack/react-router';
import {
  Bold,
  Code,
  CodeSquare,
  Heading1,
  Heading2,
  Heading3,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  ListTodo,
  MessageSquarePlus,
  Sparkles,
  Quote,
  Strikethrough,
  Table as TableIcon,
} from 'lucide-react';
import type { TaskDto } from '@werft/contracts';
import { useRights } from '../../platform/rights.js';
import { t } from '../../i18n/index.js';
import { toast } from '../../platform/toast.js';
import { copyText } from '../../platform/clipboard.js';
import { Menu, MenuItem, MenuSeparator } from '../../ui/Menu.js';
import { Popover } from '../../ui/Popover.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input } from '../../ui/ui.js';
import type { Awareness } from 'y-protocols/awareness';
import type { EditorView } from '@tiptap/pm/view';
import type { CollabSession } from './collab.js';
import { insertPageMedia, mediaFiles, mediaUploadProps, MediaUploads } from './mediaUpload.js';
import { docExtensions, EmbedNode, FRAGMENT, PageLinkNode } from './extensions.js';
import { PageLinkButton, PageLinkView } from './PageLinks.js';
import { EmbedMenu, EmbedView } from './Embeds.js';
import { MediaView } from './MediaView.js';
import { ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react';
import { LinkPopover } from './LinkPopover.js';
import { resetWidths, resizeColumn, setAlign, toggleHighlight } from './tableTools.js';
import { internalTarget, LinkPreview, SelectionBar, TaskFromText, type TextSel } from './TextActions.js';
import { useNoteSide } from './noteSide.js';

/** Cursor einer anderen Person: wie der Standard, aber für Screenreader ausgeblendet (Namen stehen im Kopf) */
function caret(user: Record<string, unknown>): HTMLElement {
  const color = typeof user.color === 'string' ? user.color : '#666';
  const el = document.createElement('span');
  el.className = 'collaboration-carets__caret';
  el.setAttribute('aria-hidden', 'true');
  el.style.borderColor = color;
  const label = document.createElement('div');
  label.className = 'collaboration-carets__label';
  label.style.backgroundColor = color;
  label.textContent = typeof user.name === 'string' ? user.name : '';
  el.append(document.createTextNode('⁠'), label, document.createTextNode('⁠'));
  return el;
}

/**
 * Die Cursor-Erweiterung zeichnet bei JEDER Awareness-Änderung neu – auch bei der eigenen, die sie selbst beim
 * Bewegen des Cursors auslöst. Das Neuzeichnen kommt dann vor dem Einlesen der Browser-Auswahl und setzt sie
 * zurück (schnelles Shift+Pfeil markiert zu wenig, Enter wirkt an der alten Stelle). Darum hört sie hier nur auf
 * Änderungen der anderen und liest vorher die Auswahl des Browsers ein.
 */
export function remoteOnly(aw: Awareness, view: () => EditorView | null, self: string): Awareness {
  const wrapped = new Map<(...a: unknown[]) => void, (...a: unknown[]) => void>();
  return new Proxy(aw, {
    get(target, prop) {
      if (prop === 'on' || prop === 'off') {
        return (name: string, fn: (...a: unknown[]) => void) => {
          if (name !== 'change') return prop === 'on' ? target.on(name as 'change', fn) : target.off(name as 'change', fn);
          if (prop === 'on') {
            let timer: ReturnType<typeof setTimeout> | undefined;
            const w = (...a: unknown[]) => {
              if (a[1] === 'local') return;
              // Fremder Cursor bewegt: erst nach dem Einlesen der eigenen Browser-Auswahl neu zeichnen (gebündelt)
              clearTimeout(timer);
              timer = setTimeout(() => {
                try {
                  (view() as unknown as { domObserver?: { flush: () => void } } | null)?.domObserver?.flush();
                } catch {
                  /* Ansicht schon abgebaut */
                }
                fn(...a);
              }, 0);
            };
            wrapped.set(fn, w);
            target.on('change', w);
          } else {
            const w = wrapped.get(fn);
            if (w) target.off('change', w);
            wrapped.delete(fn);
          }
        };
      }
      // Eigene andere Tabs/Geräte nicht als fremden Cursor zeigen (nur andere Personen)
      if (prop === 'getStates') return () => new Map([...target.getStates()].filter(([id, st]) => id === target.clientID || (st as { user?: { self?: unknown } }).user?.self !== self));
      // Die Cursor-Erweiterung setzt den Namen selbst – das Kennzeichen dabei mitgeben
      if (prop === 'setLocalStateField') return (field: string, value: unknown) => target.setLocalStateField(field, field === 'user' && value && typeof value === 'object' ? { ...value, self } : value);
      const v = Reflect.get(target, prop, target) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}

/** Kommentar-Markierungen eines Threads entfernen (Thread gelöscht) */
export function removeThreadMark(editor: Editor, threadId: string) {
  const type = editor.schema.marks.comment;
  if (!type) return;
  const { tr } = editor.state;
  editor.state.doc.descendants((node, pos) => {
    for (const m of node.marks) if (m.type === type && m.attrs.threadId === threadId) tr.removeMark(pos, pos + node.nodeSize, m);
  });
  if (tr.docChanged) editor.view.dispatch(tr);
}

/** Thread-IDs in der Reihenfolge, in der sie im Text stehen (Kommentarleiste folgt dem Text) */
export function threadOrder(editor: Editor): string[] {
  const seen: string[] = [];
  editor.state.doc.descendants((node) => {
    for (const m of node.marks) if (m.type.name === 'comment' && m.attrs.threadId && !seen.includes(m.attrs.threadId)) seen.push(m.attrs.threadId);
  });
  return seen;
}

export function PageEditor({
  session,
  generation,
  user,
  pageId,
  projectId,
  tasks,
  onEditor,
  onComment,
  onThread,
  limited,
  readOnly,
  reading,
}: {
  session: CollabSession;
  generation: number;
  user: { name: string; color: string };
  pageId: string;
  projectId: string;
  tasks: TaskDto[];
  onEditor: (e: Editor | null) => void;
  /** Auswahl kommentieren: Text der Stelle */
  onComment: (quote: string) => void;
  onThread: (threadId: string) => void;
  /** P22: über einen Freigabelink – ohne Bilder hochladen, Aufgaben-Links und Kommentare (die gibt es dort nicht) */
  limited?: boolean;
  /** Audit F11: Zugriff endgültig verloren (z. B. Link zurückgezogen) – nichts mehr eingeben, nur lesen und kopieren */
  readOnly?: boolean;
  /** ADR 0132: Lesemodus – nicht bearbeitbar, keine Bearbeitungsleiste; Kommentieren an der Auswahl bleibt */
  reading?: boolean;
}) {
  const cb = useRef({ onThread });
  cb.current = { onThread };
  const rights = useRights();
  const viewRef = useRef<EditorView | null>(null);
  const editor = useEditor(
    {
      immediatelyRender: true,
      // Gäste ohne „Bearbeiten“ (P15) lesen nur – der Raum nimmt ihre Änderungen ohnehin nicht an
      editable: rights.edit && !readOnly && !reading,
      extensions: [
        // ADR 0129: Einbettungen zeigen ihre Daten live (mit den Rechten der betrachtenden Person)
        ...docExtensions(t('docs.placeholder')).map((x) =>
          x.name === 'werftEmbed'
            ? EmbedNode.extend({ addNodeView: () => ReactNodeViewRenderer((p: NodeViewProps) => <EmbedView {...p} projectId={projectId} />) })
            : x.name === 'werftPageLink'
              ? PageLinkNode.extend({ addNodeView: () => ReactNodeViewRenderer((p: NodeViewProps) => <PageLinkView {...p} projectId={projectId} />, { as: 'span' }) })
              : x.name === 'image' || x.name === 'video'
                ? x.extend({ addNodeView: () => ReactNodeViewRenderer(MediaView) })
                : x,
        ),
        // ADR 0251: Kopieren aus Code (nur Darstellung)
        CodeCopy,
        Collaboration.configure({ document: session.doc, field: FRAGMENT }),
        MediaUploads,
        CollaborationCaret.configure({ provider: { awareness: remoteOnly(session.awareness, () => viewRef.current, session.self) }, user, render: caret }),
      ],
      editorProps: {
        ...mediaUploadProps(pageId, limited),
        attributes: { class: 'werft-doc min-h-[50vh] py-4 outline-none', 'aria-label': t('docs.editor'), 'aria-multiline': 'true' },
        handleClick: (_view, _pos, e) => {
          const el = (e.target as HTMLElement | null)?.closest?.('[data-thread-id]');
          const id = el?.getAttribute('data-thread-id');
          if (id) cb.current.onThread(id);
          return false;
        },
      },
    },
    [session, generation],
  );
  useEffect(() => {
    if (editor && !editor.isDestroyed) editor.setEditable(rights.edit && !readOnly && !reading);
  }, [editor, rights.edit, readOnly, reading]);
  useEffect(() => {
    viewRef.current = editor && !editor.isDestroyed ? editor.view : null;
    onEditor(editor);
    return () => onEditor(null);
  }, [editor, onEditor]);
  const [taskOpen, setTaskOpen] = useState(false);
  const [taskFrom, setTaskFrom] = useState<TextSel | null>(null);
  // ADR 0312: writing help on the selection (only with an AI endpoint; never for guests – the status says so)
  const ai = useAiStatus(projectId, !readOnly && !reading);
  const [writeFrom, setWriteFrom] = useState<WriteSel | null>(null);
  const onWrite = ai.data?.enabled && !limited && rights.edit ? () => { const s = writeSel(editor!); if (s) setWriteFrom(s); } : undefined;
  // ADR 0369: nothing selected → AI for the whole note (summarise, tasks); also for read-only members (summary)
  const [noteAi, setNoteAi] = useState(false);
  const onNoteAi = ai.data?.enabled && !limited ? () => setNoteAi(true) : undefined;
  if (!editor) return null;
  const comment = () => {
    const { from, to } = editor.state.selection;
    onComment(editor.state.doc.textBetween(from, to, ' ').trim());
  };
  const canTask = !limited && rights.edit && !readOnly && !reading;
  // 0.292 (ADR 0298): jump mark at the selection – reused if the text already has one; the link goes to the clipboard
  const copyAnchor = async () => {
    const { from, to } = editor.state.selection;
    let id: string | null = null;
    editor.state.doc.nodesBetween(from, to, (n) => {
      const m = n.marks.find((x) => x.type.name === 'anchor');
      if (m && !id) id = String(m.attrs.id);
    });
    if (!id) {
      id = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => (b % 36).toString(36)).join('');
      editor.chain().setMark('anchor', { id }).run();
    }
    const url = new URL(`/p/${projectId}/notizen`, location.origin);
    url.searchParams.set('seite', pageId);
    url.hash = `m-${id}`;
    if (await copyText(url.toString())) toast(t('docs.anchorCopied'));
    else toast(t('error.generic'), { kind: 'error' });
  };
  return (
    <div
      onDragOver={(e) => { if (!limited && editor.isEditable && e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
      onDrop={(e) => {
        if (limited || !editor.isEditable) return;
        const files = mediaFiles(e.dataTransfer.files);
        if (!files.length) return;
        e.preventDefault();
        const pos = editor.view.posAtCoords({ left: e.clientX, top: e.clientY })?.pos ?? editor.state.doc.content.size;
        void insertPageMedia(editor.view, pageId, files, pos);
      }}
    >
      {!readOnly && !reading && (
        <Toolbar
          editor={editor}
          pageId={pageId}
          projectId={projectId}
          tasks={tasks}
          onComment={comment}
          limited={limited}
          taskOpen={taskOpen}
          setTaskOpen={setTaskOpen}
          onTask={canTask ? setTaskFrom : undefined}
          onWrite={onWrite}
          onNoteAi={onNoteAi}
        />
      )}
      <LinkActions editor={editor} limited={limited} />
      <EditorContent editor={editor} />
      {/* AF22: Aktionen an der Auswahl; AF23: Vorschau verlinkter Inhalte */}
      {!readOnly && !limited && <SelectionBar editor={editor} canComment canTask={canTask} onComment={comment} onLinkTask={() => setTaskOpen(true)} onTask={setTaskFrom} onAnchor={canTask ? () => void copyAnchor() : undefined} onWrite={onWrite} />}
      {writeFrom && ai.data && (
        <Suspense fallback={null}>
          <AiWrite editor={editor} sel={writeFrom} projectId={projectId} pageId={pageId} status={ai.data} onClose={() => setWriteFrom(null)} />
        </Suspense>
      )}
      {noteAi && ai.data && (
        <Suspense fallback={null}>
          <AiNote editor={editor} projectId={projectId} pageId={pageId} status={ai.data} canTasks={canTask} onClose={() => setNoteAi(false)} />
        </Suspense>
      )}
      {taskFrom && <TaskFromText editor={editor} sel={taskFrom} projectId={projectId} pageId={pageId} onClose={() => setTaskFrom(null)} />}
    </div>
  );
}

const AiWrite = lazy(() => import('../ai/AiWrite.js').then((m) => ({ default: m.AiWrite })));
const AiNote = lazy(() => import('../ai/AiNote.js').then((m) => ({ default: m.AiNote })));

function Toolbar({
  editor,
  pageId,
  projectId,
  tasks,
  onComment,
  limited,
  taskOpen,
  setTaskOpen,
  onTask,
  onWrite,
  onNoteAi,
}: {
  editor: Editor;
  pageId: string;
  projectId: string;
  tasks: TaskDto[];
  onComment: () => void;
  limited?: boolean;
  taskOpen: boolean;
  setTaskOpen: (o: boolean) => void;
  onTask?: (s: TextSel) => void;
  onWrite?: () => void;
  onNoteAi?: () => void;
}) {
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) =>
      e
        ? {
            bold: e.isActive('bold'),
            italic: e.isActive('italic'),
            strike: e.isActive('strike'),
            code: e.isActive('code'),
            h1: e.isActive('heading', { level: 1 }),
            h2: e.isActive('heading', { level: 2 }),
            h3: e.isActive('heading', { level: 3 }),
            bullet: e.isActive('bulletList'),
            ordered: e.isActive('orderedList'),
            task: e.isActive('taskList'),
            quote: e.isActive('blockquote'),
            codeBlock: e.isActive('codeBlock'),
            link: e.isActive('link'),
            table: e.isActive('table'),
            selection: !e.state.selection.empty,
          }
        : null,
  });
  const [linkOpen, setLinkOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const run = (f: (c: ReturnType<Editor['chain']>) => ReturnType<Editor['chain']>) => () => f(editor.chain().focus()).run();

  const insertImages = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true);
    try {
      await insertPageMedia(editor.view, pageId, Array.from(files));
    } catch (err) {
      toast(err instanceof Error ? err.message : t('docs.imageFailed'), { kind: 'error' });
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  return (
    <div className="sticky z-10 -mx-1 grid auto-cols-max grid-flow-col grid-rows-2 items-center gap-0.5 overflow-x-auto rounded-t-lg border-b border-zinc-200 bg-white/95 px-1 py-1 shadow-sm backdrop-blur sm:flex sm:flex-wrap sm:overflow-visible dark:border-zinc-800 dark:bg-zinc-950/95" style={{ top: 'var(--editor-sticky-top, var(--shell-header-height, 0px))' }} role="toolbar" aria-label={t('docs.toolbar')} data-editor-toolbar="">
      {/* Alle Werkzeuge direkt erreichbar; mobil zwei seitlich scrollbare Reihen. */}
      <Btn active={s?.bold} label={t('docs.bold')} onClick={run((c) => c.toggleBold())} icon={<Bold className="size-4" />} />
      <Btn active={s?.italic} label={t('docs.italic')} onClick={run((c) => c.toggleItalic())} icon={<Italic className="size-4" />} />
      <span className="contents">
        <Btn active={s?.strike} label={t('docs.strike')} onClick={run((c) => c.toggleStrike())} icon={<Strikethrough className="size-4" />} />
        <Btn active={s?.code} label={t('docs.code')} onClick={run((c) => c.toggleCode())} icon={<Code className="size-4" />} />
        <Sep />
        <Btn active={s?.h1} label={t('docs.h1')} onClick={run((c) => c.toggleHeading({ level: 1 }))} icon={<Heading1 className="size-4" />} />
      </span>
      <Btn active={s?.h2} label={t('docs.h2')} onClick={run((c) => c.toggleHeading({ level: 2 }))} icon={<Heading2 className="size-4" />} />
      <span className="contents">
        <Btn active={s?.h3} label={t('docs.h3')} onClick={run((c) => c.toggleHeading({ level: 3 }))} icon={<Heading3 className="size-4" />} />
        <Sep />
      </span>
      <Btn active={s?.bullet} label={t('docs.bullet')} onClick={run((c) => c.toggleBulletList())} icon={<List className="size-4" />} />
      <span className="contents">
        <Btn active={s?.ordered} label={t('docs.ordered')} onClick={run((c) => c.toggleOrderedList())} icon={<ListOrdered className="size-4" />} />
      </span>
      <Btn active={s?.task} label={t('docs.taskList')} onClick={run((c) => c.toggleTaskList())} icon={<ListChecks className="size-4" />} />
      <span className="contents">
        <Btn active={s?.quote} label={t('docs.quote')} onClick={run((c) => c.toggleBlockquote())} icon={<Quote className="size-4" />} />
        <Btn active={s?.codeBlock} label={t('docs.codeBlock')} onClick={run((c) => c.toggleCodeBlock())} icon={<CodeSquare className="size-4" />} />
        <Sep />
      </span>
      <Popover
        open={linkOpen}
        onOpenChange={setLinkOpen}
        label={t('docs.link')}
        anchor={<Btn active={s?.link} label={s?.link ? t('docs.linkEdit') : t('docs.link')} onClick={() => setLinkOpen(true)} icon={<Link2 className="size-4" />} />}
      >
        {linkOpen && <LinkForm editor={editor} onDone={() => setLinkOpen(false)} />}
      </Popover>
      <span className="contents">
        {!limited && <Btn label={t('docs.taskLink')} onClick={() => setTaskOpen(true)} icon={<ListTodo className="size-4" />} />}
        <CalloutMenu editor={editor} />
        <TextHighlightMenu editor={editor} />
        <TextColorMenu editor={editor} />
        <TableMenu editor={editor} active={!!s?.table} />
        {!limited && <EmbedMenu editor={editor} projectId={projectId} />}
        {!limited && <PageLinkButton editor={editor} projectId={projectId} pageId={pageId} />}
        {!limited && (
          <>
            <Btn disabled={uploading} label={uploading ? t('docs.mediaUploading') : t('docs.mediaInsert')} onClick={() => fileRef.current?.click()} icon={<ImagePlus className={`size-4 ${uploading ? 'animate-pulse' : ''}`} />} />
            <Sep />
            <Btn label={t('docs.comment')} disabled={!s?.selection} onClick={onComment} icon={<MessageSquarePlus className="size-4" />} />
            {/* AF22: derselbe Weg wie in der Auswahlleiste – per Tastatur über die Werkzeugleiste */}
            {onTask && (
              <Btn
                label={t('docs.selTask')}
                disabled={!s?.selection}
                onClick={() => {
                  const { from, to } = editor.state.selection;
                  const text = editor.state.doc.textBetween(from, to, ' ').trim();
                  if (text) onTask({ from, to, text });
                }}
                icon={<ListTodo className="size-4" />}
              />
            )}
            {/* ADR 0369: with a selection the writing help, without one the AI for the whole note */}
            {(onWrite || onNoteAi) && (
              <Btn
                label={t(s?.selection && onWrite ? 'aiWrite.short' : 'aiNote.short')}
                disabled={!(s?.selection && onWrite) && !onNoteAi}
                onClick={() => (s?.selection && onWrite ? onWrite() : onNoteAi?.())}
                icon={<Sparkles className="size-4" />}
              />
            )}
          </>
        )}
      </span>
      {!limited && <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp,video/mp4,video/webm,.mp4,.webm" multiple hidden onChange={(e) => void insertImages(e.target.files)} />}
      <TaskLinkSheet open={taskOpen} onClose={() => setTaskOpen(false)} tasks={tasks} onPick={(task) => insertTaskLink(editor, projectId, task)} />
    </div>
  );
}

function insertTaskLink(editor: Editor, projectId: string, task: TaskDto) {
  const href = `/p/${projectId}?aufgabe=${task.id}`;
  const { empty } = editor.state.selection;
  if (empty) editor.chain().focus().insertContent({ type: 'text', text: task.title, marks: [{ type: 'link', attrs: { href } }] }).insertContent(' ').run();
  else editor.chain().focus().setLink({ href }).run();
}


function TableMenu({ editor, active }: { editor: Editor; active: boolean }) {
  return (
      <Menu label={t('docs.table')} trigger={<TableIcon className={`size-4 ${active ? 'text-[var(--color-accent-text)]' : ''}`} aria-hidden />}>
        {() =>
          !editor.isActive('table') ? (
            <MenuItem onSelect={() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}>{t('docs.tableInsert')}</MenuItem>
          ) : (
            <>
              <MenuItem onSelect={() => editor.chain().focus().addRowAfter().run()}>{t('docs.rowAfter')}</MenuItem>
              <MenuItem onSelect={() => editor.chain().focus().addRowBefore().run()}>{t('docs.rowBefore')}</MenuItem>
              <MenuItem onSelect={() => editor.chain().focus().addColumnAfter().run()}>{t('docs.colAfter')}</MenuItem>
              <MenuItem onSelect={() => editor.chain().focus().addColumnBefore().run()}>{t('docs.colBefore')}</MenuItem>
              <MenuSeparator />
              <MenuItem onSelect={() => editor.chain().focus().toggleHeaderRow().run()}>{t('docs.headerRow')}</MenuItem>
              {/* ADR 0128: Breite, Ausrichtung, Hervorhebung – ohne Ziehen */}
              <MenuItem onSelect={() => resizeColumn(editor, 1)}>{t('docs.colWider')}</MenuItem>
              <MenuItem onSelect={() => resizeColumn(editor, -1)}>{t('docs.colNarrower')}</MenuItem>
              <MenuItem onSelect={() => resetWidths(editor)}>{t('docs.fullWidth')}</MenuItem>
              <MenuItem onSelect={() => setAlign(editor, null)}>{t('docs.alignLeft')}</MenuItem>
              <MenuItem onSelect={() => setAlign(editor, 'center')}>{t('docs.alignCenter')}</MenuItem>
              <MenuItem onSelect={() => setAlign(editor, 'right')}>{t('docs.alignRight')}</MenuItem>
              <MenuItem onSelect={() => toggleHighlight(editor)}>{t('docs.highlight')}</MenuItem>
              <MenuSeparator />
              <MenuItem onSelect={() => editor.chain().focus().deleteRow().run()}>{t('docs.rowDelete')}</MenuItem>
              <MenuItem onSelect={() => editor.chain().focus().deleteColumn().run()}>{t('docs.colDelete')}</MenuItem>
              <MenuItem danger onSelect={() => editor.chain().focus().deleteTable().run()}>
                {t('docs.tableDelete')}
              </MenuItem>
            </>
          )
        }
      </Menu>
  );
}

const Sep = () => <span className="mx-0.5 hidden h-6 w-px shrink-0 bg-zinc-200 sm:block dark:bg-zinc-800" aria-hidden />;

// `ref` is passed through so the button can serve as a popover anchor (link form); without it Radix cannot position the popover (0.291.1)
function Btn({ active, label, onClick, icon, disabled, ref }: { active?: boolean; label: string; onClick: () => void; icon: ReactNode; disabled?: boolean; ref?: Ref<HTMLButtonElement> }) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active === undefined ? undefined : !!active}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={`grid size-11 shrink-0 place-items-center rounded-lg text-zinc-600 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-300 dark:hover:bg-zinc-800 ${active ? 'bg-zinc-200 text-zinc-900 dark:bg-zinc-700 dark:text-white' : ''}`}
    >
      {icon}
    </button>
  );
}

function LinkForm({ editor, onDone }: { editor: Editor; onDone: () => void }) {
  const [href, setHref] = useState<string>(editor.getAttributes('link').href ?? '');
  const apply = () => {
    const v = href.trim();
    if (!v) editor.chain().focus().extendMarkRange('link').unsetLink().run();
    else {
      // 0.291 (ADR 0298): links into this Werft (e.g. a copied anchor) are kept relative – they survive a domain change
      const url = sameOrigin(/^(https?:\/\/|mailto:|tel:|\/)/i.test(v) ? v : `https://${v}`);
      if (editor.state.selection.empty && !editor.isActive('link')) editor.chain().focus().insertContent({ type: 'text', text: v, marks: [{ type: 'link', attrs: { href: url } }] }).run();
      else editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run();
    }
    onDone();
  };
  return (
    <form
      className="flex gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        apply();
      }}
    >
      <Input autoFocus value={href} onChange={(e) => setHref(e.target.value)} placeholder="https://…" aria-label={t('docs.linkTarget')} />
      <Button type="submit" variant="primary">
        {t('docs.apply')}
      </Button>
    </form>
  );
}

/** Absolute links into this Werft become paths (`/p/…`) */
export function sameOrigin(href: string): string {
  try {
    const u = new URL(href);
    return u.origin === location.origin ? `${u.pathname}${u.search}${u.hash}` : href;
  } catch {
    return href;
  }
}

/** Vorschau und Aktionen direkt am Link; Aufgaben öffnen über, Dateien und Termine neben der Notiz (ADR 0226). */
function LinkActions({ editor, limited }: { editor: Editor; limited?: boolean }) {
  const navigate = useNavigate();
  const openHere = useOpen(location.pathname.split('/')[2] ?? '', 'page');
  const side = useNoteSide();
  return <LinkPopover editor={editor}
    preview={(href) => !limited && internalTarget(href) ? <LinkPreview href={href} /> : href}
    onOpen={(raw) => {
      const href = sameOrigin(raw);
      // 0.292 (ADR 0298): a jump mark on this page – scroll there instead of reloading
      if (href.startsWith('/') && href.includes('#')) {
        const u = new URL(href, location.origin);
        const here = new URL(location.href);
        if (u.pathname === here.pathname && u.searchParams.get('seite') === here.searchParams.get('seite')) {
          history.replaceState(history.state, '', `${here.pathname}${here.search}${u.hash}`);
          window.dispatchEvent(new HashChangeEvent('hashchange'));
          return;
        }
      }
      const target = internalTarget(href);
      if (target && side.projectId === target.projectId) return side.open(target);
      if (target && location.pathname.startsWith(`/p/${target.projectId}`)) return openHere({ kind: target.kind, id: target.id });
      if (href.startsWith('/') && !href.startsWith('//')) void navigate({ href });
      else window.open(href, '_blank', 'noopener,noreferrer');
    }} />;
}

/** Aufgabe des Projekts als Link einfügen */
function TaskLinkSheet({ open, onClose, tasks, onPick }: { open: boolean; onClose: () => void; tasks: TaskDto[]; onPick: (t: TaskDto) => void }) {
  const [q, setQ] = useState('');
  const hits = tasks.filter((x) => x.title.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 50);
  return (
    <Sheet open={open} onClose={onClose} title={t('docs.taskLink')}>
      <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('docs.taskSearch')} aria-label={t('docs.taskSearch')} />
      <ul className="mt-3 space-y-1">
        {hits.map((x) => (
          <li key={x.id}>
            <button
              type="button"
              className="min-h-11 w-full rounded-lg px-2 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800"
              onClick={() => {
                onPick(x);
                onClose();
              }}
            >
              {x.title}
            </button>
          </li>
        ))}
        {!hits.length && <li className="px-2 text-sm text-zinc-500">{t('docs.taskNone')}</li>}
      </ul>
    </Sheet>
  );
}
