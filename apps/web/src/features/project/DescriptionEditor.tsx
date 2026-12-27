import { agentMatches, startsRequest } from './agentMention.js';
import '../../i18n/deLazy.js';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useAiStatus } from '../ai/useAi.js';
import { writeSel, type WriteSel } from '../ai/writeSel.js';
import { EditorContent, useEditor } from '@tiptap/react';
import { Extension, Node, mergeAttributes, type Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { codeBlockFromSelection, codeBlockToParagraph } from './codeBlockSelection.js';
import StarterKit from '@tiptap/starter-kit';
import Image from '@tiptap/extension-image';
import { TaskList, TaskItem } from '@tiptap/extension-list';
import type { ProjectMemberDto, TaskDto } from '@werft/contracts';
import { descriptionImageId, descriptionLink, serializeDescription, INLINE_IMAGE_TYPES } from '@werft/domain';
import { CodeCopy } from '../docs/codeCopy.js';
import { Bold, Italic, Strikethrough, CodeSquare, Link as LinkIcon, ImagePlus, AtSign, Hash, List, ListOrdered, ListChecks, Undo2, Redo2, Sparkles } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { useRights } from '../../platform/rights.js';
import { useSearch } from '../../platform/queries.js';
import { upload, useUploads, retry, dismiss } from '../../platform/uploads.js';
import { toast } from '../../platform/toast.js';
import { Button, Input } from '../../ui/ui.js';

const AiWrite = lazy(() => import('../ai/AiWrite.js').then((m) => ({ default: m.AiWrite })));

const ProtectedImage = Image.extend({
  parseHTML() { return [{ tag: 'img[src]', getAttrs: el => descriptionImageId((el as HTMLElement).getAttribute('src')) ? null : false }]; },
});

/** Selection, draft and conflicts remain with the higher-level SerialSaver; the editor only manages the document. */
export function DescriptionEditor(p: { agentName?: string; task: Pick<TaskDto, 'id' | 'projectId'>; /** ADR 0230: false = no images (e.g. note comments) */ images?: boolean; uploadImages?: (files: File[]) => Promise<{ src: string; name: string }[]>; editable?: boolean; label?: string; hint?: string; onSubmit?: () => void; members: ProjectMemberDto[]; value: string; onChange: (value: string) => void; onBlur: () => void; /** 0.307 (ADR 0312): writing help – only task descriptions */ aiWrite?: boolean }) {
  const rights = useRights();
  const editable = p.editable ?? rights.edit;
  const ai = useAiStatus(p.task.projectId, !!p.aiWrite && editable);
  const [writeFrom, setWriteFrom] = useState<WriteSel | null>(null);
  const current = useRef(p); current.current = p;
  const file = useRef<HTMLInputElement>(null);
  const [panel, setPanel] = useState<'link' | 'mention' | 'task' | null>(null);
  const [search, setSearch] = useState('');
  const [href, setHref] = useState('');
  const [linkText, setLinkText] = useState('');
  const [error, setError] = useState('');
  const [trigger, setTrigger] = useState<{ from: number; to: number; kind: 'mention' | 'task'; query: string } | null>(null);
  const [selected, setSelected] = useState(0);
  const [revision, redraw] = useState(0);
  const savedSelection = useRef<{ from: number; to: number } | null>(null);
  const choicesRef = useRef<{ pick: (index: number) => void; length: number; selected: number; close: () => void } | null>(null);
  const query = panel ? search : trigger?.query ?? '';
  const kind = panel ?? trigger?.kind;
  const tasks = useSearch(kind === 'task' ? query : '', p.task.projectId);
  // Attachments from the material area are not part of the image upload of this editor.
  const ownFiles = useRef(new WeakSet<File>());
  const uploads = useUploads(p.task.id).filter(item => ownFiles.current.has(item.file));
  const Mention = useRef(Node.create({
    name: 'mention', group: 'inline', inline: true, atom: true,
    addAttributes: () => ({ id: { default: null } }),
    parseHTML: () => [{ tag: 'span[data-description-mention]', getAttrs: el => ({ id: (el as HTMLElement).dataset.descriptionMention }) }],
    renderHTML: ({ node, HTMLAttributes }) => ['span', mergeAttributes(HTMLAttributes, { 'data-description-mention': node.attrs.id, class: 'rounded bg-orange-100 px-1 text-orange-900 dark:bg-orange-950 dark:text-orange-200' }), `@${current.current.members.find(m => m.userId === node.attrs.id)?.name ?? t('desc.member')}`],
    renderText: ({ node }) => `@${current.current.members.find(m => m.userId === node.attrs.id)?.name ?? t('desc.member')}`,
  })).current;
  // ADR 0367: code block only from the marked lines; in the code block, the same command switches back
  const leafText = (node: PMNode) => node.type.name === 'hardBreak' ? '\n' : node.type.name === 'mention' ? `@${current.current.members.find(m => m.userId === node.attrs.id)?.name ?? t('desc.member')}` : '';
  const toggleCode = (ed: Editor) => ed.isActive('codeBlock') ? (codeBlockToParagraph(ed.state, ed.view.dispatch) && ed.commands.focus()) : (codeBlockFromSelection(leafText)(ed.state, ed.view.dispatch) && ed.commands.focus());
  const CodeShortcut = useRef(Extension.create({ name: 'codeBlockSelection', priority: 1000, addKeyboardShortcuts() { return { 'Mod-Alt-c': () => toggleCode(this.editor) }; } })).current;
  const addImages = (files: File[]) => {
    if (p.images === false) { toast(t('desc.noImages')); return; }
    const images = files.filter(f => (INLINE_IMAGE_TYPES as readonly string[]).includes(f.type));
    if (images.length !== files.length) toast(t('desc.imageTypes'));
    if (p.uploadImages) {
      void p.uploadImages(images).then(items => {
        // A common transaction: setImage in a loop replaces the just selected image node.
        if (items.length && editor && !editor.isDestroyed && editor.isEditable) editor.chain().focus().insertContentAt(editor.state.selection.to, items.map(a => ({ type: 'image', attrs: { src: a.src, alt: a.name } }))).run();
      });
      return;
    }
    images.forEach(file => ownFiles.current.add(file));
    upload(p.task.projectId, p.task.id, images, a => {
      if (editor && !editor.isDestroyed && editor.isEditable) editor.chain().focus().insertContentAt(editor.state.selection.to, { type: 'image', attrs: { src: `/api/attachments/${a.id}?inline=1`, alt: a.name } }).run();
    });
  };
  const imagesRef = useRef(addImages); imagesRef.current = addImages;
  const editor = useEditor({
    extensions: [StarterKit.configure({ heading: { levels: [2, 3] }, codeBlock: {}, underline: false, link: { openOnClick: false, defaultProtocol: 'https', isAllowedUri: href => descriptionLink(href), HTMLAttributes: { target: '_blank', rel: 'noopener noreferrer nofollow' } } }), TaskList, TaskItem.configure({ nested: true }), ProtectedImage, Mention, CodeCopy, CodeShortcut],
    content: JSON.parse(p.value), editable: editable,
    editorProps: {
      attributes: { role: 'textbox', 'aria-multiline': 'true', 'aria-label': p.label ?? t('task.description'), class: 'description-prose min-h-28 p-3 outline-none break-words' },
      handlePaste: (_view, event) => {
        const files = [...(event.clipboardData?.files ?? [])];
        if (!files.length) return false;
        event.preventDefault(); event.stopPropagation(); imagesRef.current(files); return true;
      },
      handleDrop: (_view, event, _slice, moved) => {
        if (moved || !event.dataTransfer?.files.length) return false;
        event.preventDefault(); event.stopPropagation(); imagesRef.current([...event.dataTransfer.files]); return true;
      },
      handleKeyDown: (_view, event) => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && current.current.onSubmit) { current.current.onSubmit(); return true; }
        const c = choicesRef.current;
        if (event.key === 'Escape') { c?.close(); return false; }
        if (!c?.length) return false;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { setSelected((c.selected + (event.key === 'ArrowDown' ? 1 : c.length - 1)) % c.length); return true; }
        if (event.key === 'Enter' || event.key === 'Tab') { c.pick(c.selected); return true; }
        return false;
      },
    },
    onUpdate: ({ editor }) => { const next = serializeDescription(editor.getJSON()); if (next !== current.current.value) current.current.onChange(next); },
    onTransaction: ({ editor }) => {
      redraw(v => v + 1);
      const { $from, empty, from } = editor.state.selection;
      // In the code block are @ and # code (e.g. #include) – no selection open
      const match = empty && $from.parent.type.name !== 'codeBlock' && /(?:^|\s)([@#])([^@#\n]{0,50})$/.exec($from.parent.textBetween(0, $from.parentOffset, '\n', '\ufffc'));
      const addressed = match && match[1] === '@' && from === match[2]!.length + 2 && startsRequest(current.current.agentName, match[2]!);
      setTrigger(match && !addressed ? { from: from - match[2]!.length - 1, to: from, kind: match[1] === '@' ? 'mention' : 'task', query: match[2]! } : null);
      setSelected(0);
    },
    onBlur: () => current.current.onBlur(),
  }, [p.task.id]);
  useEffect(() => { if (editor && !editor.isDestroyed && serializeDescription(editor.getJSON()) !== p.value) editor.commands.setContent(JSON.parse(p.value), { emitUpdate: false }); }, [p.value, editor]);
  useEffect(() => { if (editor && !editor.isDestroyed) editor.setEditable(editable, false); }, [editable, editor]);
  useEffect(() => { if (editor && !editor.isDestroyed) editor.view.dom.setAttribute('aria-label', p.label ?? t('task.description')); }, [editor, p.label]);
  if (!editor) return null;
  const close = () => { setPanel(null); setTrigger(null); setSearch(''); setError(''); };
  const choices: { id: string; label: string; agent?: string }[] = kind === 'mention' ? p.members.filter(m => m.name.toLocaleLowerCase().includes(query.toLocaleLowerCase())).slice(0, 8).map(m => ({ id: m.userId, label: m.name })) : kind === 'task' ? (tasks.data?.tasks ?? []).filter(t => t.id !== p.task.id).slice(0, 8).map(t => ({ id: t.key, label: `${t.key} · ${t.title}` })) : [];
  if (kind === 'mention' && agentMatches(p.agentName, query, (panel ? savedSelection.current : trigger)?.from)) {
    choices.unshift({ id: 'assigned-agent', label: p.agentName, agent: p.agentName });
  }
  const pick = (index: number) => {
    const c = choices[index]; if (!c) return;
    const range = panel ? savedSelection.current : trigger;
    const chain = editor.chain().focus(); if (range) chain.setTextSelection({ from: range.from, to: range.to });
    chain.insertContent(c.agent ? [{ type: 'text', text: '@' + c.agent + ' ' }] : kind === 'mention' ? [{ type: 'mention', attrs: { id: c.id } }, { type: 'text', text: ' ' }] : [{ type: 'text', text: c.id, marks: [{ type: 'link', attrs: { href: `/a/${c.id}` } }] }, { type: 'text', text: ' ' }]).run(); close();
  };
  choicesRef.current = { pick, length: !panel && trigger ? choices.length : 0, selected, close };
  const open = (next: typeof panel) => {
    savedSelection.current = { from: editor.state.selection.from, to: editor.state.selection.to };
    setSearch(''); setError(''); setPanel(next); setTrigger(null);
    if (next === 'link') { setHref(editor.getAttributes('link').href ?? ''); setLinkText(editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to)); }
  };
  const tool = (label: string, icon: React.ReactNode, run: () => void, active = false) => <button type="button" title={label} aria-label={label} aria-pressed={active} onMouseDown={e => e.preventDefault()} onClick={run} className="grid size-11 shrink-0 place-items-center rounded-md hover:bg-zinc-200 aria-pressed:bg-zinc-200 dark:hover:bg-zinc-700 dark:aria-pressed:bg-zinc-700">{icon}</button>;
  return <div className="min-w-0 rounded-lg border border-zinc-300 bg-white dark:border-zinc-700 dark:bg-zinc-900" data-description-editor="" data-editor-popup={panel || trigger ? '' : undefined} onKeyDownCapture={e => { if (e.key === 'Escape' && (panel || trigger)) { e.preventDefault(); e.stopPropagation(); close(); } }} data-revision={revision}>
    {editable && <div data-description-toolbar="" className="sticky z-10 rounded-t-lg border-b border-zinc-200 bg-zinc-50 p-1 shadow-sm dark:border-zinc-700 dark:bg-zinc-900" style={{ top: 'var(--editor-sticky-top, var(--shell-header-height, 0px))' }}>
      <div role="toolbar" aria-label={p.label ? t('comment.format') : t('desc.toolbar')} className="relative grid grid-cols-[repeat(8,2.75rem)] grid-rows-2 items-center gap-0.5 overflow-x-auto sm:flex sm:flex-wrap sm:overflow-visible">
        {tool(t('desc.bold'), <Bold className="size-4" />, () => editor.chain().focus().toggleBold().run(), editor.isActive('bold'))}
        {tool(t('desc.italic'), <Italic className="size-4" />, () => editor.chain().focus().toggleItalic().run(), editor.isActive('italic'))}
        {tool(t('desc.link'), <LinkIcon className="size-4" />, () => open('link'), editor.isActive('link'))}
        {p.images !== false && tool(t('desc.image'), <ImagePlus className="size-4" />, () => file.current?.click())}
        {tool(t('desc.mention'), <AtSign className="size-4" />, () => open('mention'))}
        {tool(t('desc.task'), <Hash className="size-4" />, () => open('task'))}
        {tool(t('desc.strike'), <Strikethrough className="size-4" />, () => editor.chain().focus().toggleStrike().run(), editor.isActive('strike'))}
        {tool(t('desc.codeBlock'), <CodeSquare className="size-4" />, () => toggleCode(editor), editor.isActive('codeBlock'))}
        {tool(t('desc.heading'), <span aria-hidden data-glyph="H2" />, () => editor.chain().focus().toggleHeading({ level: 2 }).run(), editor.isActive('heading', { level: 2 }))}
        {tool(t('desc.bullet'), <List className="size-4" />, () => editor.chain().focus().toggleBulletList().run(), editor.isActive('bulletList'))}
        {tool(t('desc.ordered'), <ListOrdered className="size-4" />, () => editor.chain().focus().toggleOrderedList().run(), editor.isActive('orderedList'))}
        {tool(t('desc.check'), <ListChecks className="size-4" />, () => editor.chain().focus().toggleTaskList().run(), editor.isActive('taskList'))}
        {tool(t('desc.undo'), <Undo2 className="size-4" />, () => editor.chain().focus().undo().run())}
        {tool(t('desc.redo'), <Redo2 className="size-4" />, () => editor.chain().focus().redo().run())}
        {p.aiWrite && ai.data?.enabled && tool(t('aiWrite.short'), <Sparkles className="size-4" />, () => { const s = writeSel(editor, true); if (s) setWriteFrom(s); })}
      </div>
      <input ref={file} type="file" multiple accept="image/png,image/jpeg,image/gif,image/webp,image/avif" className="hidden" aria-label={t('desc.image')} onChange={e => { addImages([...e.target.files ?? []]); e.target.value = ''; }} />
      {panel === 'link' && <form className="space-y-2 p-2" onSubmit={e => {
        e.preventDefault(); const url = /^(https?:|mailto:|\/a\/)/i.test(href.trim()) ? href.trim() : `https://${href.trim()}`;
        if (!href.trim() || !descriptionLink(url)) return setError(t('desc.invalidLink'));
        const chain = editor.chain().focus(); if (savedSelection.current) chain.setTextSelection(savedSelection.current);
        if (editor.state.selection.empty && editor.isActive('link')) chain.extendMarkRange('link').setLink({ href: url }).run();
        else chain.insertContent({ type: 'text', text: linkText.trim() || url, marks: [{ type: 'link', attrs: { href: url } }] }).run();
        close();
      }}>
        <label className="block text-sm">{t('desc.linkText')}<Input value={linkText} onChange={e => setLinkText(e.target.value)} className="w-full" /></label>
        <label className="block text-sm">{t('desc.address')}<Input autoFocus value={href} onChange={e => setHref(e.target.value)} className="w-full" /></label>
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        <div className="flex flex-wrap gap-1"><Button type="submit">{t('desc.apply')}</Button><Button type="button" variant="ghost" onClick={() => { const chain = editor.chain().focus(); if (savedSelection.current) chain.setTextSelection(savedSelection.current); chain.extendMarkRange('link').unsetLink().run(); close(); }}>{t('desc.unlink')}</Button><Button type="button" variant="ghost" onClick={close}>{t('common.cancel')}</Button></div>
      </form>}
      {(panel === 'mention' || panel === 'task') && <div className="p-2"><Input autoFocus aria-label={t(panel === 'mention' ? 'desc.mention' : 'desc.task')} placeholder={t('desc.search')} value={search} onChange={e => setSearch(e.target.value)} className="w-full" /></div>}
      {(panel === 'mention' || panel === 'task' || trigger) && <div className="max-h-48 overflow-y-auto" role="listbox" aria-label={t(kind === 'mention' ? 'desc.mention' : 'desc.task')}>
        {choices.map((c, i) => <button type="button" role="option" aria-selected={i === selected} key={c.id} onMouseDown={e => e.preventDefault()} onClick={() => pick(i)} className="block min-h-11 w-full truncate rounded px-2 text-left text-sm hover:bg-zinc-200 dark:hover:bg-zinc-800">{c.label}{c.agent && <span className="ml-2 text-xs font-medium text-violet-700 dark:text-violet-300">{t('agents.assignedMention')}</span>}</button>)}
        {!choices.length && <p className="p-2 text-sm text-zinc-500">{t(kind === 'task' && query.length < 2 ? 'desc.searchHint' : 'desc.noMatches')}</p>}
        {panel && <Button type="button" variant="ghost" onClick={close}>{t('common.cancel')}</Button>}
      </div>}
    </div>}
    <EditorContent editor={editor} />
    {editable && <p className="border-t border-zinc-100 px-3 py-2 text-xs text-zinc-500 dark:border-zinc-800">{p.hint ?? t('desc.hint')}</p>}
    {uploads.map(u => <div key={u.key} className="flex flex-wrap items-center gap-2 px-3 py-1 text-sm" role="status"><span>{u.file.name} · {u.state === 'failed' ? u.error : `${u.percent}%`}</span>{u.state === 'failed' && <><Button type="button" variant="ghost" onClick={() => retry(u.key)}>{t('desc.retry')}</Button><Button type="button" variant="ghost" onClick={() => dismiss(u.key)}>{t('common.cancel')}</Button></>}</div>)}
    {!editable && editor.isActive('link') && <a className="block p-3 underline" href={editor.getAttributes('link').href} target="_blank" rel="noopener noreferrer">{t('desc.openLink')}</a>}
    {editable && editor.isActive('link') && <a className="block p-3 underline" href={editor.getAttributes('link').href} target="_blank" rel="noopener noreferrer">{t('desc.openLink')}</a>}
    {writeFrom && ai.data && <Suspense fallback={null}><AiWrite editor={editor} sel={writeFrom} projectId={p.task.projectId} status={ai.data} onClose={() => setWriteFrom(null)} /></Suspense>}
  </div>;
}
