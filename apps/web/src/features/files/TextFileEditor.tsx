import '../../i18n/deLazy.js';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Markdown } from '@tiptap/markdown';
import { TaskList, TaskItem } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import Image from '@tiptap/extension-image';
import { Bold, Italic, Strikethrough, Heading1, Heading2, Heading3, List, ListOrdered, ListChecks, Quote, Code, CodeSquare, Minus, Link2, Table, Undo2, Redo2 } from 'lucide-react';
import { TEXT_FILE_MAX_BYTES, textFileFormat, type TextFileFormat } from '@werft/domain';
import type { FileDto, FileUploadResultDto, TextFileDto } from '@werft/contracts';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { outbox } from '../../platform/sync.js';
import { drafts } from '../../platform/drafts.js';
import { useOutboxEntries } from '../../platform/outbox.js';
import { t } from '../../i18n/index.js';
import { Sheet } from '../../ui/Sheet.js';
import { Menu, MenuItem } from '../../ui/Menu.js';
import { Button, Input, Notice } from '../../ui/ui.js';
import { Loading, LoadError } from '../../ui/Skeleton.js';

type Props = { projectId: string; folderId: string | null; format: TextFileFormat; file?: FileDto; onClose: () => void; onSaved?: (file: FileDto) => void };
type Draft = { name: string; content: string; baseVersion?: number; pending?: string; backup?: string };
export default function TextFileEditor(props: Props) {
  const q = useQuery({ queryKey: ['p', props.projectId, 'fileText', props.file?.id], queryFn: () => api.get<TextFileDto>(`/api/files/${props.file!.id}/text`), enabled: !!props.file, staleTime: 0, gcTime: 0 });
  return <Sheet open onClose={props.onClose} title={props.file ? t('textFile.edit') : t('textFile.new')} wide>
    {props.file && !q.data ? q.isError ? <LoadError onRetry={() => void q.refetch()} /> : <Loading><div className="min-h-64" /></Loading> : <Body {...props} initial={q.data} />}
  </Sheet>;
}

function Body({ projectId, folderId, format, file, initial, onClose, onSaved }: Props & { initial?: TextFileDto }) {
  const draftKey = `fileText:${projectId}:${file?.id ?? `${folderId ?? 'root'}:${format}`}`;
  const saved = useRef(drafts.get<Draft>(draftKey));
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [name, setName] = useState(saved.current?.name ?? file?.name ?? '');
  const [content, setContent] = useState(saved.current?.content ?? initial?.content ?? '');
  const [baseVersion, setBaseVersion] = useState(saved.current?.baseVersion ?? initial?.file.version);
  const [backup, setBackup] = useState(saved.current?.backup);
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState<string | undefined>(saved.current?.pending);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const entries = useOutboxEntries(outbox);
  const busy = !!pending;
  const state = useRef<Draft>({ name, content, baseVersion, pending });
  state.current = { name, content, baseVersion, pending, backup };
  useEffect(() => { drafts.set(draftKey, state.current); }, [draftKey, name, content, baseVersion, pending, backup]);
  // Anstehende Änderungen werden vom Ausgangskorb nach Neuladen fortgesetzt.
  useEffect(() => {
    if (saved.current?.pending && pending && !entries.some(e => e.opId === pending)) {
      if (!drafts.get(draftKey)) { onClose(); return; }
      setPending(undefined); setError(t('textFile.checkSaved'));
    }
  }, [entries, pending]);
  const loadCurrent = async () => {
    if (!file) return;
    try {
      const current = await api.get<TextFileDto>(`/api/files/${file.id}/text`);
      setBackup(content); setContent(current.content); setBaseVersion(current.file.version);
      setRevision(n => n + 1); setConflict(false); setError('');
    } catch (e) { setError(e instanceof Error ? e.message : t('error.generic')); }
  };
  const save = async () => {
    const filename = file?.name ?? (/\.(txt|md)$/i.test(name.trim()) ? name.trim() : `${name.trim()}.${format}`);
    if (!name.trim() || textFileFormat(filename, 'text/plain') !== format || /[/\\\u0000-\u001f]/.test(filename)) { setError(t('textFile.nameError', { ext: format })); return; }
    if (new TextEncoder().encode(content).length > TEXT_FILE_MAX_BYTES) { setError(t('textFile.tooLarge')); return; }
    const opId = newOpId();
    setError(''); setConflict(false); setPending(opId);
    // Vor dem Senden sichern, einschließlich der unveränderten Konfliktbasis.
    drafts.set(draftKey, { ...state.current, pending: opId });
    try {
      const r = await outbox.enqueue<FileUploadResultDto>({
        opId, kind: 'file.text', projectId, method: file ? 'PUT' : 'POST',
        url: file ? `/api/files/${file.id}/text` : `/api/projects/${projectId}/files/text`,
        body: file ? { opId, expectedVersion: baseVersion, content } : { opId, folderId, name: filename, content },
        meta: { draftKey },
      });
      drafts.clear(draftKey);
      if (mounted.current) { onSaved?.(r.file); onClose(); }
    } catch (e) {
      setPending(undefined);
      setConflict(e instanceof ApiError && e.code === 'version_conflict');
      setError(e instanceof Error ? e.message : t('error.generic'));
      drafts.set(draftKey, { ...state.current, pending: undefined });
    }
  };
  return <div className="space-y-4" data-text-file-editor={format}>
    <label className="block space-y-2"><span className="text-sm font-medium">{t('textFile.name')}</span><Input value={name} disabled={!!file || busy} onChange={e => setName(e.target.value)} placeholder={t('textFile.namePlaceholder', { ext: format })} /></label>
    <p className="text-sm text-zinc-500">{t(format === 'md' ? 'textFile.markdownHint' : 'textFile.plainHint')}</p>
    {error && <Notice kind="error">{error}</Notice>}
    {conflict && <Notice>{t('textFile.conflict')} <Button onClick={() => void loadCurrent()}>{t('textFile.loadCurrent')}</Button></Notice>}
    {backup !== undefined && <label className="block space-y-2"><span>{t('textFile.backup')}</span><textarea aria-label={t('textFile.backup')} readOnly value={backup} className="min-h-32 w-full rounded-lg border p-3 font-mono text-sm" /></label>}
    {busy && <Notice>{t('textFile.pending')}</Notice>}
    <ContentEditor key={revision} format={format} value={content} onChange={setContent} disabled={busy} />
    <div className="flex flex-wrap gap-2"><Button variant="primary" disabled={busy || conflict || !name.trim()} onClick={() => void save()}>{t('common.save')}</Button><Button onClick={onClose}>{t('textFile.closeDraft')}</Button></div>
  </div>;
}

/** Dieselbe Tiptap-Oberfläche wie Notizen und Beschreibungen; nur verlustfrei speicherbare Werkzeuge. */
export function ContentEditor({ format, value, onChange, disabled = false }: { format: TextFileFormat; value: string; onChange: (v: string) => void; disabled?: boolean }) {
  const unusual = /(^---\r?\n)|(^\[\^[^\]]+\]:)|(^\[[^\]]+\]:)|(<\/?[a-z][^>]*>)/im.test(value);
  const [source, setSource] = useState(format === 'md' && unusual);
  const [linkOpen, setLinkOpen] = useState(false);
  const [href, setHref] = useState('');
  const current = useRef({ onChange, value }); current.current = { onChange, value };
  const plainDoc = (s: string) => ({ type: 'doc', content: s.split('\n').map(line => ({ type: 'paragraph', ...(line ? { content: [{ type: 'text', text: line }] } : {}) })) });
  const editor = useEditor({
    extensions: format === 'md' ? [StarterKit.configure({ underline: false, link: { openOnClick: false, protocols: ['http', 'https', 'mailto'] } }), TaskList, TaskItem, TableKit, Image.configure({ allowBase64: false }), Markdown] : [StarterKit.configure({ blockquote: false, bold: false, bulletList: false, code: false, codeBlock: false, heading: false, horizontalRule: false, italic: false, link: false, listItem: false, listKeymap: false, orderedList: false, strike: false, underline: false, trailingNode: false })],
    content: format === 'md' ? value : plainDoc(value),
    ...(format === 'md' ? { contentType: 'markdown' as const } : { enableInputRules: false, enablePasteRules: false }),
    editable: !disabled,
    editorProps: { attributes: { 'aria-label': t('textFile.content'), 'aria-multiline': 'true', class: `${format === 'md' ? 'werft-doc' : ''} min-h-64 p-3 outline-none whitespace-pre-wrap break-words` },
      ...(format === 'txt' ? { handlePaste: (view, event) => { const text = event.clipboardData?.getData('text/plain'); if (text === undefined) return false; event.preventDefault(); const slice = view.state.schema.nodeFromJSON(plainDoc(text.replace(/\r\n?/g, '\n'))).slice(0); view.dispatch(view.state.tr.replaceSelection(slice)); return true; } } : {}),
    },
    onUpdate: ({ editor: e }) => current.current.onChange(format === 'md' ? e.getMarkdown() : e.getText({ blockSeparator: '\n' })),
  });
  const flags = useEditorState({ editor, selector: ({ editor: e }) => e ? [e.isActive('bold'), e.isActive('italic'), e.isActive('strike'), e.isActive('heading', { level: 1 }), e.isActive('heading', { level: 2 }), e.isActive('heading', { level: 3 }), e.isActive('bulletList'), e.isActive('orderedList'), e.isActive('taskList'), e.isActive('blockquote'), e.isActive('code'), e.isActive('codeBlock'), e.isActive('link')] : [] });
  useEffect(() => { editor?.setEditable(!disabled, false); }, [editor, disabled]);
  if (!editor) return null;
  const switchMode = () => {
    if (source) editor.commands.setContent(value, { contentType: 'markdown', emitUpdate: false });
    setSource(!source);
  };
  const tools = [
    [Bold, 'docs.bold', () => editor.chain().focus().toggleBold().run()], [Italic, 'docs.italic', () => editor.chain().focus().toggleItalic().run()], [Strikethrough, 'docs.strike', () => editor.chain().focus().toggleStrike().run()],
    [Heading1, 'textFile.h1', () => editor.chain().focus().toggleHeading({ level: 1 }).run()], [Heading2, 'textFile.h2', () => editor.chain().focus().toggleHeading({ level: 2 }).run()], [Heading3, 'textFile.h3', () => editor.chain().focus().toggleHeading({ level: 3 }).run()],
    [List, 'docs.bullet', () => editor.chain().focus().toggleBulletList().run()], [ListOrdered, 'docs.ordered', () => editor.chain().focus().toggleOrderedList().run()], [ListChecks, 'textFile.checklist', () => editor.chain().focus().toggleTaskList().run()],
    [Quote, 'docs.quote', () => editor.chain().focus().toggleBlockquote().run()], [Code, 'docs.code', () => editor.chain().focus().toggleCode().run()], [CodeSquare, 'docs.codeBlock', () => editor.chain().focus().toggleCodeBlock().run()],
    [Link2, 'docs.link', () => { setHref(editor.getAttributes('link').href ?? ''); setLinkOpen(true); }],
    [Minus, 'textFile.rule', () => editor.chain().focus().setHorizontalRule().run()],
  ] as const;
  return <div className="min-w-0 rounded-lg border border-zinc-300 bg-white dark:border-zinc-700 dark:bg-zinc-900">
    <div className="flex flex-wrap items-center gap-0.5 border-b border-zinc-200 bg-zinc-50 p-1 dark:border-zinc-700 dark:bg-zinc-950" role="toolbar" aria-label={t('docs.toolbar')}>
      {format === 'md' && <Button variant="ghost" onClick={switchMode} disabled={disabled} aria-pressed={source}>{t(source ? 'textFile.visual' : 'textFile.source')}</Button>}
      {!source && <>
        <button type="button" className="grid size-11 shrink-0 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800" aria-label={t('textFile.undo')} title={t('textFile.undo')} disabled={disabled} onMouseDown={e => e.preventDefault()} onClick={() => editor.chain().focus().undo().run()}><Undo2 className="size-4" /></button>
        <button type="button" className="grid size-11 shrink-0 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800" aria-label={t('textFile.redo')} title={t('textFile.redo')} disabled={disabled} onMouseDown={e => e.preventDefault()} onClick={() => editor.chain().focus().redo().run()}><Redo2 className="size-4" /></button>
        {format === 'md' && tools.map(([Icon, key, run], i) => <button type="button" key={key} className={`grid size-11 shrink-0 place-items-center rounded-lg hover:bg-zinc-100 disabled:opacity-40 dark:hover:bg-zinc-800 ${flags?.[i] ? 'bg-zinc-200 dark:bg-zinc-700' : ''}`} aria-label={t(key)} title={t(key)} aria-pressed={flags?.[i] ?? false} disabled={disabled} onMouseDown={e => e.preventDefault()} onClick={run}><Icon className="size-4" aria-hidden /></button>)}
        {format === 'md' && !disabled && <Menu label={t('docs.table')} trigger={<Table className="size-4" aria-hidden />}>
          {() => !editor.isActive('table') ? <MenuItem onSelect={() => editor.chain().focus().insertTable({ rows: 3, cols: 2, withHeaderRow: true }).run()}>{t('docs.tableInsert')}</MenuItem> : <>
            <MenuItem onSelect={() => editor.chain().focus().addRowAfter().run()}>{t('docs.rowAfter')}</MenuItem>
            <MenuItem onSelect={() => editor.chain().focus().addRowBefore().run()}>{t('docs.rowBefore')}</MenuItem>
            <MenuItem onSelect={() => editor.chain().focus().addColumnAfter().run()}>{t('docs.colAfter')}</MenuItem>
            <MenuItem onSelect={() => editor.chain().focus().addColumnBefore().run()}>{t('docs.colBefore')}</MenuItem>
            <MenuItem onSelect={() => editor.chain().focus().deleteRow().run()}>{t('docs.rowDelete')}</MenuItem>
            <MenuItem onSelect={() => editor.chain().focus().deleteColumn().run()}>{t('docs.colDelete')}</MenuItem>
            <MenuItem danger onSelect={() => editor.chain().focus().deleteTable().run()}>{t('docs.tableDelete')}</MenuItem>
          </>}
        </Menu>}
      </>}
    </div>
    {format === 'md' && unusual && <div className="p-2"><Notice>{t('textFile.specialMarkdown')}</Notice></div>}
    {source ? <textarea aria-label={t('textFile.source')} className="min-h-64 w-full resize-y p-3 font-mono text-sm outline-none" value={value} disabled={disabled} onChange={e => onChange(e.target.value)} spellCheck={false} /> : <EditorContent editor={editor} className="min-w-0 overflow-x-auto" />}
    {linkOpen && <div className="space-y-2 border-t p-3"><label className="block">{t('docs.link')}<Input type="url" value={href} onChange={e => setHref(e.target.value)} /></label><div className="flex gap-2"><Button onClick={() => { if (!href) editor.chain().focus().extendMarkRange('link').unsetLink().run(); else if (/^(https?:\/\/|mailto:)/i.test(href)) editor.chain().focus().extendMarkRange('link').setLink({ href }).run(); else return; setLinkOpen(false); }}>{t('common.save')}</Button><Button onClick={() => setLinkOpen(false)}>{t('common.cancel')}</Button></div></div>}
  </div>;
}
