import { GroupAgentQuestion } from './GroupAgentQuestion.js';
import { AgentMarkdown } from '../project/AgentMarkdown.js';
import { imagePreviewUrl } from '../../platform/imagePreview.js';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { BellOff, Pin, Archive, Search, Reply, Pencil, Trash2, Send, X, UsersRound, Link, Sparkles, Check, CheckCheck, ArrowLeft, MoreHorizontal, Paperclip, Info } from 'lucide-react';
import { Menu, MenuItem } from '../../ui/Menu.js';
import { chatTyping, realtime } from '../../platform/realtime.js';
import { useNavigate } from '@tanstack/react-router';
import { useMe } from '../../platform/queries.js';
import { resultHref } from '../search/resultLinks.js';
import { AnswerBody } from '../ai/AnswerBody.js';
import type { AssistantSourceDto, ChatContactDto, ConversationDto, MessengerFileDto, MessengerMessageDto, ProjectMemberDto } from '@werft/contracts';
import { api, newOpId, newUuid } from '../../platform/api.js';
import { useDraftText } from '../../platform/drafts.js';
import { useOutboxEntries } from '../../platform/outbox.js';
import { outbox } from '../../platform/sync.js';
import { t, locale } from '../../i18n/index.js';
import { Button, Input, Notice } from '../../ui/ui.js';
import { Sheet } from '../../ui/Sheet.js';
import { AttachmentPreview } from '../project/AttachmentPreview.js';
import { MentionArea, RichText, toBody, toEditable } from '../project/Collab.js';
import { change } from './actions.js';
import { Person } from './Messenger.js';
import CaptureMessage from './CaptureMessage.js';

type Draft = { text: string; files: MessengerFileDto[]; reply: MessengerMessageDto['replyTo'] };
function parseDraft(raw: string): Draft { try { const d = JSON.parse(raw) as Draft; if (typeof d.text === 'string' && Array.isArray(d.files)) return d; } catch { /* Older plain text */ } return { text: raw, files: [], reply: null }; }
/** ADR 0323: „@KI“ as its own word (same rule as the server) */
const KI = /(^|[\s(„"'])@(KI|AI)(?![\p{L}\p{N}_])/iu;
const KI_MEMBER: ProjectMemberDto = { userId: 'ki', name: 'KI', email: '', role: 'member', version: 1, image: null };
/** A question to „@KI“ without answer yet (younger than three minutes) */
export function waitingForKi(messages: MessengerMessageDto[], now = Date.now()) {
  const asked = [...messages].reverse().find((m) => !m.bot && !m.deleted && m.version > 0 && KI.test(m.body));
  return !!asked && now - Date.parse(asked.createdAt) < 180_000 && !messages.some((m) => m.bot && m.replyTo?.id === asked.id);
}
export function PrivateChat({ conversation: c, userId, onClose, onNavigate, onBack }: { conversation: ConversationDto; userId: string; onClose: () => void; onNavigate?: () => void; onBack?: () => void }) {
  const me = useMe().data;
  const kiOn = !!me?.assistantChat;
  const navigate = useNavigate();
  const [search, setSearch] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false), [uploading, setUploading] = useState(0), [failed, setFailed] = useState<{ file: File; opId: string }[]>([]), [managing, setManaging] = useState(false), [searching, setSearching] = useState(false), [hint, setHint] = useState(false), [active, setActive] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [raw, setRaw] = useDraftText(`messenger:${c.workspaceId}:${c.id}`), draft = parseDraft(raw), latest = useRef(draft); latest.current = draft;
  const update = (patch: Partial<Draft>) => { latest.current = { ...latest.current, ...patch }; setRaw(JSON.stringify(latest.current)); };
  const pending = useOutboxEntries(outbox, c.id), pendingSend = pending.filter(e => e.overlay?.type === 'messengerMessage');
  const members: ProjectMemberDto[] = useMemo(() => c.participants.map(p => ({ userId: p.id, name: p.name, email: '', role: 'member', version: 1, image: p.image })), [c.participants]);
  const q = useInfiniteQuery({ queryKey: ['messenger', userId, c.workspaceId, c.id, 'messages', search], initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) => api.get<{ items: MessengerMessageDto[]; before: number | null }>(`/api/messenger/${c.id}/messages?${new URLSearchParams({ ...(pageParam ? { before: String(pageParam) } : {}), ...(search ? { q: search } : {}) })}`), getNextPageParam: last => last.before ?? undefined, refetchInterval: query => (query.state.data?.pages.some(p => p.items.some(m => m.agentState === 'queued' || m.agentState === 'running')) || waitingForKi((query.state.data?.pages ?? []).flatMap(p => p.items)) ? 3000 : 30_000), gcTime: 0, retry: false });
  const messages = [...q.data?.pages ?? []].reverse().flatMap(p => p.items);
  for (const e of pendingSend) if (e.overlay?.type === 'messengerMessage') {
    const m = e.overlay.message; if (!messages.some(x => x.id === m.id)) messages.push(m);
  }
  const scroller = useRef<HTMLDivElement>(null), atBottom = useRef(true), previousFirst = useRef<string | undefined>(undefined), previousHeight = useRef(0), initial = useRef(true);
  useLayoutEffect(() => { const el = scroller.current; if (!el) return; const first = messages[0]?.id; if (initial.current || atBottom.current) { el.scrollTop = el.scrollHeight; initial.current = false; } else if (first !== previousFirst.current) el.scrollTop += el.scrollHeight - previousHeight.current; previousFirst.current = first; previousHeight.current = el.scrollHeight; }, [messages.length, messages.at(-1)?.id]);
  // ADR 0364: "writes..." and read status (only if you share yourself - then the server delivers `reads`)
  const shares = c.reads !== undefined;
  useSyncExternalStore(chatTyping.subscribe, () => chatTyping.version);
  const typing = chatTyping.of(c.id).map(id => c.participants.find(p => p.id === id)?.name).filter((n): n is string => !!n);
  useEffect(() => { const last = messages.at(-1); if (last?.authorId) chatTyping.clear(c.id, last.authorId); }, [c.id, messages.at(-1)?.id]);
  const lastTyped = useRef(0);
  const typed = (text: string) => { if (!shares || !text.trim() || Date.now() - lastTyped.current < 2500) return; lastTyped.current = Date.now(); realtime.chatTyping(c.id); };
  const lastOwn = [...messages].reverse().find(m => m.authorId === userId && !m.bot && !m.deleted);
  const lastRead = useRef(0);
  useEffect(() => {
    const read = () => { const last = messages.filter(m => m.version > 0).at(-1); if (!search && !q.error && atBottom.current && document.visibilityState === 'visible' && last && last.seq > lastRead.current) { lastRead.current = last.seq; void change(`/${c.id}/read`, 'POST', { seq: last.seq }, c.id).catch(() => { lastRead.current = 0; }); } };
    read(); document.addEventListener('visibilitychange', read); scroller.current?.addEventListener('scroll', read); return () => { document.removeEventListener('visibilitychange', read); scroller.current?.removeEventListener('scroll', read); };
  }, [c.id, messages.at(-1)?.seq, search, q.error]);
  const prefs = (patch: Record<string, boolean>) => void change(`/${c.id}/preferences`, 'PUT', { patch }, c.id).catch(e => setError(e.message));
  async function send() {
    if (!c.canSend || busy || uploading || failed.length || pendingSend.length || !latest.current.text.trim() && !latest.current.files.length) return;
    setBusy(true); setError(''); const d = latest.current, id = newUuid();
    const message: MessengerMessageDto = { id, conversationId: c.id, seq: c.lastSeq + 1, authorId: userId, body: toBody(d.text, members), files: d.files, replyTo: d.reply, reactions: [], createdAt: new Date().toISOString(), editedAt: null, deleted: false, version: 0 };
    try { await change(`/${c.id}/messages`, 'POST', { id, body: message.body, attachmentIds: d.files.map(f => f.id), replyToId: d.reply?.id }, c.id, { type: 'messengerMessage', message, draftKey: `messenger:${c.workspaceId}:${c.id}`, draft: raw }); update({ text: '', files: [], reply: null }); atBottom.current = true; }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  async function upload(items: { file: File; opId: string }[]) {
    if (latest.current.files.length + items.length > 30) { setError(t('talk.fileLimit')); return; }
    setUploading(n => n + 1); setError('');
    try { for (const item of items) { try {
      const res = await fetch(`/api/messenger/${c.id}/files?opId=${item.opId}`, { method: 'POST', headers: { 'x-werft-upload': '1', 'x-file-name': encodeURIComponent(item.file.name || 'Bild.png'), 'content-type': item.file.type || 'application/octet-stream' }, body: item.file });
      const result = await res.json(); if (!res.ok) throw new Error(result.message ?? t('error.generic'));
      update({ files: [...latest.current.files, result] });
    } catch (e) { setError((e as Error).message); setFailed(old => [...old, item]); } } } finally { setUploading(n => n - 1); }
  }
  const addFiles = (files: File[]) => { if (c.canSend && !busy && !pendingSend.length) void upload(files.map(file => ({ file, opId: newOpId() }))); };
  return <>
    {/* Compact head: a line with back (mobile), name, search, participants and menu; search works up if necessary */}
    <header className="shrink-0 border-b border-zinc-200 px-2 py-1 dark:border-zinc-800" data-chat-head="">
      <div className="flex items-center gap-1">
        {onBack && <Button variant="ghost" className="px-2 md:hidden" aria-label={t('messenger.back')} title={t('messenger.back')} onClick={onBack}><ArrowLeft className="size-5" /></Button>}
        <div className="min-w-0 flex-1 px-1"><h2 className="truncate font-semibold">{c.pinned ? '★ ' : ''}{c.name}</h2><p className="truncate text-xs text-zinc-500">{c.workspaceName} · {t(c.kind === 'direct' ? 'messenger.direct' : 'messenger.group')}{c.muted ? ` · ${t('messenger.mutedShort')}` : ''}</p></div>
        <Button variant="ghost" className="px-2" aria-label={t('messenger.searchMessages')} title={t('messenger.searchMessages')} aria-pressed={searching} onClick={() => { setSearching(!searching); if (searching) { setSearch(''); initial.current = true; } }}><Search className="size-4" /></Button>
        <Button variant="ghost" className="px-2" aria-label={t('messenger.participants')} title={t('messenger.participants')} onClick={() => setManaging(true)}><UsersRound className="size-4" /></Button>
        <Menu label={t('messenger.more')} trigger={<MoreHorizontal className="size-4" aria-hidden />}>
          <MenuItem onSelect={() => prefs({ pinned: !c.pinned })}><Pin className="size-4" aria-hidden />{t(c.pinned ? 'messenger.unpin' : 'messenger.pin')}</MenuItem>
          <MenuItem onSelect={() => prefs({ muted: !c.muted })}><BellOff className="size-4" aria-hidden />{t(c.muted ? 'messenger.unmute' : 'messenger.mute')}</MenuItem>
          <MenuItem onSelect={() => { prefs({ archived: !c.archived }); onClose(); }}><Archive className="size-4" aria-hidden />{t('messenger.archive')}</MenuItem>
        </Menu>
      </div>
      {searching && <div className="pb-1"><Input autoFocus className="w-full" aria-label={t('messenger.searchMessages')} placeholder={t('messenger.searchMessages')} value={search} onChange={e => { setSearch(e.target.value); initial.current = true; }} /></div>}
    </header>
    {(error || q.error) && <div className="p-3"><Notice kind="error">{error || q.error?.message}</Notice></div>}
    <div ref={scroller} className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-zinc-50 p-2 sm:p-3 dark:bg-zinc-900" onScroll={() => { const el = scroller.current!; atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
      {q.hasNextPage && <Button className="w-full" busy={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{t('messenger.older')}</Button>}
      {!q.error && messages.map((m, i) => <div key={m.id}>{(i === 0 || m.createdAt.slice(0, 10) !== messages[i - 1]!.createdAt.slice(0, 10)) && <p className="mb-4 text-center text-xs text-zinc-500">{new Date(m.createdAt).toLocaleDateString(locale, { dateStyle: 'long' })}</p>}{m.bot ? <BotMessage message={m} members={members} askedBy={c.participants.find(p => p.id === m.askedBy)?.name} onOpen={src => { onNavigate?.(); void navigate({ href: resultHref(src.hit) }); }} /> : <Message workspaceId={c.workspaceId} message={m} members={members} person={c.participants.find(p => p.id === m.authorId)} own={m.authorId === userId} group={c.kind === 'group'} canSend={c.canSend} userId={userId} active={active === m.id} onActivate={() => setActive(active === m.id ? null : m.id)} onReply={() => { update({ reply: { id: m.id, authorId: m.authorId, body: m.body.slice(0, 280) } }); }} />}{shares && m.id === lastOwn?.id && <ReadState conversation={c} message={m} userId={userId} />}</div>)}
      {!search && waitingForKi(messages) && <p className="flex items-center gap-2 text-sm text-zinc-500" aria-live="polite" data-ki-thinking=""><Sparkles className="size-4 animate-pulse text-accent motion-reduce:animate-none" aria-hidden />{t('assistant.chatThinking')}</p>}
      {!q.isPending && !messages.length && <p className="p-6 text-center text-sm text-zinc-500">{t(search ? 'messenger.noResults' : 'messenger.start')}</p>}
    </div>
    <div className="shrink-0 border-t border-zinc-200 p-2 sm:p-3 dark:border-zinc-800">
      {typing.length > 0 && <p className="mb-1 text-xs text-zinc-500" data-chat-typing="">{t(typing.length === 1 ? 'messenger.typingOne' : 'messenger.typingMany', { names: typing.join(', ') })}</p>}
      <span className="sr-only" aria-live="polite">{typing.length ? t(typing.length === 1 ? 'messenger.typingOne' : 'messenger.typingMany', { names: typing.join(', ') }) : ''}</span>
      {!c.canSend ? <Notice>{t('messenger.readOnly')}</Notice> : <div className="space-y-1" onDragOver={e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }} onDrop={e => { if (e.dataTransfer.files.length) { e.preventDefault(); addFiles([...e.dataTransfer.files]); } }}>
        {me?.agents && c.kind === 'group' && <GroupAgentQuestion key={c.id + c.version} userId={userId} conversation={c} />}
        {draft.reply && <div className="flex items-center gap-2 rounded-lg border-l-2 border-accent bg-zinc-100 p-2 text-xs dark:bg-zinc-800"><Reply className="size-4 shrink-0" /><span className="min-w-0 flex-1 truncate">{draft.reply.body}</span><Button variant="ghost" aria-label={t('common.cancel')} onClick={() => update({ reply: null })}><X className="size-4" /></Button></div>}
        {/* Compact input: attachment button, text field, send; notes behind (i) */}
        <div className="flex items-center gap-1" data-chat-composer="">
          <Button variant="ghost" className="shrink-0 px-2" aria-label={t('messenger.hints')} title={t('messenger.hints')} aria-expanded={hint} onClick={() => setHint(!hint)}><Info className="size-4" /></Button>
          <input ref={fileInput} type="file" hidden multiple disabled={!!uploading || busy || !!pendingSend.length} aria-label={t('talk.attachFiles')} onChange={e => { const files = [...e.currentTarget.files ?? []]; e.currentTarget.value = ''; addFiles(files); }} />
          <Button variant="ghost" className="shrink-0 px-2" aria-label={t('talk.attachFiles')} title={t('talk.attachFiles')} disabled={!!uploading || busy || !!pendingSend.length} onClick={() => fileInput.current?.click()}><Paperclip className="size-5" /></Button>
          <fieldset disabled={busy || !!pendingSend.length} className="min-w-0 flex-1"><MentionArea value={draft.text} onChange={text => { update({ text }); typed(text); }} members={kiOn ? [KI_MEMBER, ...members] : members} label={t('messenger.message')} placeholder={t('messenger.placeholder')} rows={1} className="block min-h-11 max-h-40 w-full resize-none rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm field-sizing-content dark:border-zinc-700 dark:bg-zinc-900" enterSends onSubmit={() => void send()} onFiles={addFiles} /></fieldset>
          <Button variant="primary" className="shrink-0 px-3" aria-label={t('messenger.send')} title={t('messenger.send')} onClick={() => void send()} busy={busy || !!uploading} disabled={!!pendingSend.length || !!failed.length || !draft.text.trim() && !draft.files.length}><Send className="size-4" /><span className="hidden sm:inline">{t('messenger.send')}</span></Button>
        </div>
        <Files files={draft.files} cid={c.id} onRemove={id => update({ files: draft.files.filter(f => f.id !== id) })} />
        {hint && <p className="text-[11px] text-zinc-500" data-chat-hint="">{t('messenger.composerHint')}{kiOn ? ` ${t('assistant.chatHint')}` : ''}</p>}
        {!!failed.length && <Button onClick={() => { const retry = failed; setFailed([]); void upload(retry); }}>{t('desc.retry')}</Button>}
      </div>}
    </div>
    {managing && <Participants conversation={c} userId={userId} onClose={() => setManaging(false)} />}
  </>;
}
/** ADR 0364: Status of your last message – delivered, seen (direct chat) or seen by (group) */
function ReadState({ conversation: c, message: m, userId }: { conversation: ConversationDto; message: MessengerMessageDto; userId: string }) {
  if (m.version === 0) return null;
  const others = c.participants.filter(p => p.id !== userId);
  const sharing = new Set((c.reads ?? []).map(r => r.userId));
  const seen = (c.reads ?? []).filter(r => r.seq >= m.seq).map(r => c.participants.find(p => p.id === r.userId)?.name).filter((n): n is string => !!n);
  const text = !seen.length ? t('messenger.delivered') : c.kind === 'direct' ? t('messenger.seen') : seen.length === others.length ? t('messenger.seenAll') : t('messenger.seenBy', { names: seen.join(', ') });
  const Icon = seen.length ? CheckCheck : Check;
  const hidden = c.kind === 'group' && sharing.size < others.length;
  return <p className="mt-1 flex items-center justify-end gap-1 text-[11px] text-zinc-500" data-read-state={seen.length ? 'seen' : 'delivered'} title={hidden ? t('messenger.seenPartial') : undefined}><Icon className={`size-3.5 ${seen.length ? 'text-accent' : ''}`} aria-hidden />{text}</p>;
}
function Files({ files, cid, onRemove }: { files: MessengerFileDto[]; cid: string; onRemove?: (id: string) => void }) {
  const [open, setOpen] = useState<MessengerFileDto | null>(null);
  return <><div className="flex flex-wrap gap-2">{files.map(f => <div key={f.id} className="flex max-w-full items-center gap-1 rounded-lg border border-zinc-200 bg-white dark:border-zinc-700 dark:bg-zinc-950"><button className="min-h-11 min-w-0 p-2 text-left text-xs" onClick={() => setOpen(f)}>{f.mime.startsWith('image/') && <img loading="lazy" className="mb-2 max-h-40 max-w-full rounded object-contain" src={imagePreviewUrl(`/api/messenger/files/${f.id}`, 320)} alt="" />}<span className="block max-w-60 truncate">{f.name}</span></button>{onRemove && <Button className="px-2" variant="ghost" aria-label={t('talk.removeFile', { name: f.name })} onClick={() => onRemove(f.id)}><X className="size-4" /></Button>}</div>)}</div>{open && <AttachmentPreview attachment={{ ...open, projectId: `messenger:${cid}` }} baseUrl={`/api/messenger/files/${open.id}`} onClose={() => setOpen(null)} />}</>;
}
function Message({ workspaceId, message: m, members, person, own, group, canSend, userId, active, onActivate, onReply }: { workspaceId: string; message: MessengerMessageDto; members: ProjectMemberDto[]; person?: ChatContactDto; own: boolean; group: boolean; canSend: boolean; userId: string; active: boolean; onActivate: () => void; onReply: () => void }) {
  const [editing, setEditing] = useState(false), [text, setText] = useDraftText(`messenger:edit:${m.id}`), [error, setError] = useState(''), [busy, setBusy] = useState(false), [removing, setRemoving] = useState(false), [capturing, setCapturing] = useState(false);
  const action = (method: 'PATCH' | 'DELETE', body: string) => { setBusy(true); void change(`/${m.conversationId}/messages/${m.id}`, method, { expectedVersion: m.version, body: toBody(body, members) }, m.conversationId).then(() => { setEditing(false); setRemoving(false); setText(''); }, e => setError(e.message)).finally(() => setBusy(false)); };
  // Actions hover over the message: on the computer when driving over / Focus, on the mobile phone after tapping – no space in the course
  const tap = (e: React.MouseEvent) => { if (!(e.target as HTMLElement).closest('a,button,input,textarea,[role=button]')) onActivate(); };
  return <article className={`flex gap-2 ${own ? 'flex-row-reverse' : ''}`} data-message-id={m.id}>{person && !own && <span className="hidden sm:inline-flex"><Person person={person} /></span>}<div onClick={tap} className={`group relative min-w-0 max-w-[85%] rounded-xl border px-3 py-2 ${own ? 'border-teal-200 bg-teal-50 dark:border-teal-900 dark:bg-teal-950' : 'border-zinc-200 bg-white dark:border-zinc-700 dark:bg-zinc-950'}`}><div className="mb-0.5 flex flex-wrap items-baseline gap-x-2 text-xs">{/* Name only where he says something: foreign messages in groups */}<strong className={own || !group ? 'sr-only' : ''}>{person?.name ?? t('messenger.former')}</strong><time className="text-zinc-500" dateTime={m.createdAt}>{new Date(m.createdAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}{m.editedAt ? ` · ${t('messenger.edited')}` : ''}{m.version === 0 ? ` · ${t('messenger.pending')}` : ''}</time></div>
    {m.agentName && !m.deleted && <p className="mb-1 text-xs font-medium" aria-live="polite">
      {t('agents.chatTo', { name: m.agentName })}
      {m.agentState === 'queued' ? ' · ' + t('agents.queued') : m.agentState === 'running' ? ' · ' + t('agents.running') : m.agentState === 'failed' ? ' · ' + t('agents.chatFailed') : ''}
    </p>}
    {m.replyTo && <blockquote className="mb-2 border-l-2 border-zinc-300 pl-2 text-xs text-zinc-500"><RichText body={m.replyTo.body} members={members} /></blockquote>}
    {m.deleted ? <p className="text-sm italic text-zinc-500">{t('messenger.deleted')}</p> : editing ? <div className="space-y-2"><MentionArea value={text} onChange={setText} members={members} label={t('messenger.edit')} onSubmit={() => action('PATCH', text)} /><Button busy={busy} onClick={() => action('PATCH', text)}>{t('common.save')}</Button><Button variant="ghost" onClick={() => setEditing(false)}>{t('common.cancel')}</Button></div> : <><div className="text-sm"><RichText body={m.body} members={members} /></div><Files files={m.files} cid={m.conversationId} /></>}
    {error && <Notice kind="error">{error}</Notice>}
    {!m.deleted && m.version > 0 && m.reactions.length > 0 && <div className="mt-1 flex flex-wrap items-center gap-1">{m.reactions.map(r => <Button key={r.emoji} variant="ghost" className="px-2" disabled={!canSend} aria-pressed={r.userIds.includes(userId)} onClick={() => void change(`/${m.conversationId}/messages/${m.id}/reactions`, 'PUT', { emoji: r.emoji, on: !r.userIds.includes(userId) }, m.conversationId).catch(e => setError(e.message))}>{r.emoji} {r.userIds.length}</Button>)}</div>}
    {!m.deleted && m.version > 0 && <div className={`absolute bottom-full mb-1 ${own ? 'right-0' : 'left-0'} z-10 items-center gap-0.5 rounded-lg border border-zinc-200 bg-white p-0.5 shadow-sm dark:border-zinc-700 dark:bg-zinc-900 ${active ? 'flex' : 'hidden [@media(hover:hover)]:flex [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100'}`} data-message-actions=""><Button variant="ghost" className="px-2" aria-label={t('messenger.capture')} onClick={() => setCapturing(true)}><Link className="size-4" /></Button>{canSend && <><Button variant="ghost" className="px-2" aria-label={t('messenger.reply')} title={t('messenger.reply')} onClick={onReply}><Reply className="size-4" /></Button><Button variant="ghost" className="px-2" aria-label={t('messenger.like')} onClick={() => void change(`/${m.conversationId}/messages/${m.id}/reactions`, 'PUT', { emoji: '👍', on: !m.reactions.find(r => r.emoji === '👍')?.userIds.includes(userId) }, m.conversationId).catch(e => setError(e.message))}>👍</Button>{own && <><Button variant="ghost" className="px-2" aria-label={t('messenger.edit')} onClick={() => { if (!text) setText(toEditable(m.body, members)); setEditing(true); }}><Pencil className="size-4" /></Button><Button variant="ghost" className="px-2" aria-label={t('messenger.delete')} onClick={() => setRemoving(true)}><Trash2 className="size-4" /></Button></>}</>}</div>}
    {removing && <div className="space-y-2"><p className="text-sm">{t('messenger.deleteConfirm')}</p><Button variant="danger" busy={busy} onClick={() => action('DELETE', '')}>{t('messenger.delete')}</Button><Button variant="ghost" onClick={() => setRemoving(false)}>{t('common.cancel')}</Button></div>}
    {capturing && <CaptureMessage userId={userId} workspaceId={workspaceId} cid={m.conversationId} mid={m.id} text={toEditable(m.body, members)} onClose={() => setCapturing(false)} />}
  </div></article>;
}
function Participants({ conversation: c, userId, onClose }: { conversation: ConversationDto; userId: string; onClose: () => void }) {
  const owner = c.kind === 'group' && c.ownerId === userId;
  const [ids, setIds] = useState(c.participants.map(p => p.id)), [name, setName] = useState(c.name), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const q = useQuery({ queryKey: ['messenger', userId, c.workspaceId, 'contacts'], queryFn: () => api.get<{ items: ChatContactDto[] }>(`/api/messenger/workspaces/${c.workspaceId}/people`), enabled: owner, gcTime: 0 });
  const people = [...c.participants, ...q.data?.items.filter(p => !c.participants.some(x => x.id === p.id)) ?? []];
  return <Sheet open onClose={onClose} title={t('messenger.participants')}><div className="space-y-4">{owner && <><Input aria-label={t('messenger.groupName')} value={name} onChange={e => setName(e.target.value)} /><Notice>{t('messenger.historyHint')}</Notice></>}{people.map(p => <label key={p.id} className="flex min-h-14 items-center gap-3 rounded-lg bg-zinc-50 p-2 dark:bg-zinc-900">{owner && <input type="checkbox" disabled={p.id === userId} checked={ids.includes(p.id)} onChange={() => setIds(ids.includes(p.id) ? ids.filter(id => id !== p.id) : [...ids, p.id])} />}<Person person={p} /><span className="break-words">{p.name}{!p.active && <small className="block text-zinc-500">{t('messenger.inactive')}</small>}</span></label>)}{(error || q.error) && <Notice kind="error">{error || q.error?.message}</Notice>}{owner && <Button variant="primary" busy={busy} disabled={ids.length < 2 || !name.trim()} onClick={() => { setBusy(true); void change(`/${c.id}`, 'PATCH', { expectedVersion: c.version, patch: { name, userIds: ids } }, c.id).then(onClose, e => setError(e.message)).finally(() => setBusy(false)); }}>{t('common.save')}</Button>}</div></Sheet>;
}

/** ADR 0323: answer of the AI assistant to „@KI“ – everyone in the chat sees it, with sources they may all open */
function BotMessage({ message: m, members, askedBy, onOpen }: { message: MessengerMessageDto; members: ProjectMemberDto[]; askedBy?: string; onOpen: (s: AssistantSourceDto) => void }) {
  return <article className="flex gap-2" data-message-id={m.id} data-ki-answer=""><span className="grid size-8 shrink-0 place-items-center rounded-full bg-gradient-to-br from-violet-500 to-indigo-600 text-white shadow-sm" aria-hidden><Sparkles className="size-4" /></span><div className="min-w-0 max-w-[88%] rounded-xl border border-violet-200 bg-white p-3 text-sm dark:border-violet-900/70 dark:bg-zinc-950"><div className="mb-1 flex flex-wrap items-baseline gap-x-2 text-xs"><strong>{m.agentName ? m.agentName + ' · ' + t('agents.ai') : t('assistant.botName')}</strong>{askedBy && <span className="text-zinc-500">{t('assistant.askedBy', { name: askedBy })}</span>}<time className="text-zinc-500" dateTime={m.createdAt}>{new Date(m.createdAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}</time></div>
    {m.replyTo && <blockquote className="mb-2 line-clamp-2 border-l-2 border-zinc-300 pl-2 text-xs text-zinc-500"><RichText body={m.replyTo.body} members={members} /></blockquote>}
    {m.deleted ? <p className="italic text-zinc-500">{t('messenger.deleted')}</p> : m.agentName ? <AgentMarkdown body={m.body} /> : <AnswerBody text={m.body} sources={m.sources ?? []} onOpen={onOpen} />}
  </div></article>;
}
