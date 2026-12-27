import '../../i18n/deLazy.js';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, MessageCircle, Plus, UsersRound, Search, FolderKanban, Sparkles } from 'lucide-react';
import type { ChatContactDto, ChatStatus, MessengerInboxDto } from '@werft/contracts';
import { api, newUuid } from '../../platform/api.js';
import { useMe, useProjectSnapshot } from '../../platform/queries.js';
import { AgentChat, useAgentChat } from './AgentChat.js';
import { Avatar } from '../project/AgentOverview.js';
import { AssistantChat } from './AssistantChat.js';
import { useProjectLive } from '../../platform/realtime.js';
import { RightsProvider } from '../../platform/rights.js';
import { t } from '../../i18n/index.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input, Notice, Select } from '../../ui/ui.js';
import { Chat } from '../talk/TalkView.js';
import { change } from './actions.js';
import { PrivateChat } from './PrivateChat.js';

export function Person({ person }: { person: ChatContactDto }) {
  const color = { available: 'bg-emerald-500', busy: 'bg-red-500', away: 'bg-amber-500', offline: 'bg-zinc-400' }[person.status];
  return <span className="relative inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-zinc-200 text-xs text-zinc-700 dark:bg-zinc-700 dark:text-zinc-200">{person.image ? <img className="size-9 rounded-full object-cover" alt="" src={person.image} /> : person.name.split(/\s+/).map(n => n[0]).slice(0, 2).join('')}<span role="img" aria-label={t(`messenger.status.${person.status}`)} title={t(`messenger.status.${person.status}`)} className={`absolute -bottom-0.5 -right-0.5 size-3 rounded-full border-2 border-white dark:border-zinc-900 ${color}`} /></span>;
}
export default function Messenger({ userId, inbox, error, initial, onClose }: { userId: string; inbox?: MessengerInboxDto; error?: string; initial?: string; onClose: () => void }) {
  const [selected, setSelected] = useState(initial ?? ''), [tab, setTab] = useState<'chats' | 'people'>('chats'), [search, setSearch] = useState(''), [workspace, setWorkspace] = useState(''), [creating, setCreating] = useState(false), [archived, setArchived] = useState(false), [failure, setFailure] = useState('');
  useEffect(() => { if (initial) setSelected(initial); }, [initial]);
  const wid = workspace || inbox?.workspaces[0]?.id || '';
  const people = useQuery({ queryKey: ['messenger', userId, wid, 'contacts'], queryFn: () => api.get<{ items: ChatContactDto[] }>(`/api/messenger/workspaces/${wid}/people`), enabled: !!wid && (tab === 'people' || creating), refetchInterval: 25_000, gcTime: 0 });
  const contains = (s: string) => s.toLocaleLowerCase().includes(search.toLocaleLowerCase());
  const conversation = inbox?.conversations.find(c => c.id === selected), project = inbox?.projects.find(p => `project:${p.id}` === selected);
  // ADR 0319: personal AI assistant thread – above all chats, across workspaces
  const me = useMe().data;
  const assistant = !!me?.assistant;
  const pid = me?.agents ? /^\/p\/([0-9a-f-]{36})/.exec(location.pathname)?.[1] : undefined;
  const directory = useAgentChat(userId, pid);
  const agents = directory.isError ? [] : directory.data?.agents ?? [];
  const agent = agents.find(a => selected === 'agent:' + a.id);
  async function direct(p: ChatContactDto) { try { const r = await change<{ id: string }>('', 'POST', { id: newUuid(), workspaceId: wid, kind: 'direct', userIds: [p.id] }); setSelected(r.id); setTab('chats'); } catch (e) { setFailure((e as Error).message); } }
  return <Sheet open onClose={onClose} title={t('messenger.title')} wide="workspace" tinted><div className="flex h-full min-h-0 flex-col gap-2 md:gap-3" data-messenger="">
    <div className={`${selected ? 'hidden md:flex' : 'flex'} flex-wrap items-center justify-between gap-2`}><p className="hidden text-xs text-zinc-500 md:block">{t('messenger.intro')}</p><Select aria-label={t('messenger.myStatus')} value={inbox?.status.status ?? 'available'} onChange={e => void change('/status', 'PUT', { expectedVersion: inbox?.status.version ?? 0, status: e.target.value as ChatStatus }).catch(e => setFailure(e.message))}>{(['available', 'busy', 'away', 'offline'] as const).map(status => <option key={status} value={status}>{t(`messenger.status.${status}`)}</option>)}</Select><label className="flex min-h-11 items-center gap-2 text-xs text-zinc-600 dark:text-zinc-400" title={t('messenger.receiptsHint')}><input type="checkbox" checked={inbox?.status.receipts ?? true} disabled={!inbox} onChange={e => void change('/receipts', 'PUT', { expectedVersion: inbox?.status.version ?? 0, receipts: e.target.checked }).catch(err => setFailure(err.message))} data-chat-receipts="" />{t('messenger.receipts')}</label></div>
    {(error || failure) && <Notice kind="error">{error || failure}</Notice>}
    <div className="flex min-h-0 flex-1 gap-3">
      <aside className={`${selected ? 'hidden md:flex' : 'flex'} min-h-0 w-full flex-col rounded-xl border border-zinc-200 bg-white md:w-72 md:shrink-0 dark:border-zinc-800 dark:bg-zinc-950`}>
        <div className="space-y-2 border-b border-zinc-200 p-3 dark:border-zinc-800"><div className="flex"><Button className="flex-1 px-2" variant={tab === 'chats' ? 'secondary' : 'ghost'} onClick={() => setTab('chats')}><MessageCircle className="size-4" />{t('messenger.chats')}</Button><Button className="flex-1 px-2" variant={tab === 'people' ? 'secondary' : 'ghost'} onClick={() => setTab('people')}><UsersRound className="size-4" />{t('messenger.people')}</Button></div><Input aria-label={t('messenger.search')} placeholder={t('messenger.search')} value={search} onChange={e => setSearch(e.target.value)} />{tab === 'people' && <Select aria-label={t('messenger.workspace')} className="w-full" value={wid} onChange={e => setWorkspace(e.target.value)}>{inbox?.workspaces.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</Select>}<Button variant="ghost" className="w-full" disabled={!inbox?.workspaces.length} onClick={() => setCreating(true)}><Plus className="size-4" />{t('messenger.newGroup')}</Button></div>
        <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">{tab === 'people' ? <>{people.error && <Notice kind="error">{people.error.message}</Notice>}{people.data?.items.filter(p => contains(p.name)).sort((a, b) => Number(a.status === 'offline') - Number(b.status === 'offline') || a.name.localeCompare(b.name)).map(p => <button key={p.id} className="flex min-h-14 w-full items-center gap-3 rounded-lg p-2 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800" onClick={() => void direct(p)}><Person person={p} /><span className="min-w-0 flex-1 break-words text-sm">{p.name}<small className="block text-zinc-500">{t(`messenger.status.${p.status}`)}{p.kind !== 'member' ? ` · ${t('messenger.guest')}` : ''}</small></span></button>)}{people.data?.items.length === 0 && <p className="p-3 text-sm text-zinc-500">{t('messenger.noPeople')}</p>}</> : <>
          {(assistant || agents.length > 0) && <h3 className="px-2 py-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">{t('agents.chatTeam')}</h3>}
          {assistant && <button className={`flex w-full items-center gap-3 rounded-lg p-3 text-left ${selected === 'assistant' ? 'bg-zinc-100 dark:bg-zinc-800' : 'hover:bg-zinc-50 dark:hover:bg-zinc-900'}`} onClick={() => setSelected('assistant')} data-messenger-assistant=""><span className="grid size-9 shrink-0 place-items-center rounded-full bg-accent/15 text-accent"><Sparkles className="size-4" /></span><span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{t('assistant.title')}</span><small className="block truncate text-zinc-500">{t('assistant.listHint')}</small></span></button>}
          {agents.filter(a => contains(a.name)).map(a => (
            <button type="button" key={a.id} onClick={() => setSelected('agent:' + a.id)}
              aria-pressed={agent?.id === a.id} className="flex w-full items-center gap-3 rounded-lg p-3 text-left hover:bg-zinc-50 aria-pressed:bg-zinc-100 dark:hover:bg-zinc-900 dark:aria-pressed:bg-zinc-800">
              <Avatar icon={a.icon} />
              <span className="min-w-0 flex-1">
                <strong className="block truncate text-sm">{a.name}{a.role && ' · ' + a.role}</strong>
                <small className="block truncate text-zinc-500">{directory.data?.project} · {a.provider === undefined ? 'Codex' : t('agents.api')}</small>
              </span>
            </button>
          ))}
          <h3 className="px-2 py-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">{t('messenger.private')}</h3>
          {inbox?.conversations.filter(c => c.archived === archived && contains(c.name)).map(c => <button key={c.id} className={`flex w-full items-center gap-3 rounded-lg p-3 text-left ${selected === c.id ? 'bg-zinc-100 dark:bg-zinc-800' : 'hover:bg-zinc-50 dark:hover:bg-zinc-900'}`} onClick={() => setSelected(c.id)}>{c.kind === 'direct' && c.participants.find(p => p.id !== userId) ? <Person person={c.participants.find(p => p.id !== userId)!} /> : <UsersRound className="size-8 shrink-0 text-zinc-500" />}<span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{c.pinned ? '★ ' : ''}{c.name}</span><small className="block truncate text-zinc-500">{c.workspaceName}</small><small className="block truncate text-zinc-500">{c.lastMessage?.bot ? `${c.lastMessage.agentName ?? t('assistant.chatPreview')}: ` : ''}{c.lastMessage?.body || t('messenger.start')}</small></span>{c.unread > 0 && <span className="rounded-full bg-accent px-2 text-xs text-on-accent">{c.unread}</span>}</button>)}
          <Button variant="ghost" className="w-full" onClick={() => setArchived(!archived)}>{t(archived ? 'messenger.showOpen' : 'messenger.showArchived')}</Button>
          <h3 className="border-t border-zinc-200 px-2 pt-4 pb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:border-zinc-800">{t('messenger.projects')}</h3>{inbox?.projects.filter(p => contains(p.name)).map(p => <button key={p.id} className={`flex min-h-14 w-full items-center gap-3 rounded-lg p-3 text-left ${project?.id === p.id ? 'bg-zinc-100 dark:bg-zinc-800' : 'hover:bg-zinc-50 dark:hover:bg-zinc-900'}`} onClick={() => setSelected(`project:${p.id}`)}><FolderKanban className="size-5 shrink-0 text-zinc-500" /><span className="min-w-0 flex-1 break-words text-sm">{p.name}</span>{p.unread > 0 && <span className="rounded-full bg-accent px-2 text-xs text-on-accent">{p.unread}</span>}</button>)}</>}</div>
      </aside>
      <section className={`${selected ? 'flex' : 'hidden md:flex'} min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950`}>
        {selected && !conversation && <div className="border-b border-zinc-200 px-2 md:hidden dark:border-zinc-800"><Button variant="ghost" onClick={() => setSelected('')}><ArrowLeft className="size-4" />{t('messenger.back')}</Button></div>}
        {selected === 'assistant' && assistant ? <AssistantChat onNavigate={onClose} /> : agent && pid ? <AgentChat key={agent.id} projectId={pid} userId={userId} agentId={agent.id} /> : conversation ? <PrivateChat key={conversation.id} conversation={conversation} userId={userId} onClose={() => setSelected('')} onNavigate={onClose} onBack={() => setSelected('')} /> : project ? <ProjectChat key={project.id} id={project.id} name={project.name} userId={userId} onNavigate={onClose} /> : <div className="m-auto max-w-xs p-6 text-center text-zinc-500"><MessageCircle className="mx-auto mb-4 size-10" /><p>{t(selected ? 'messenger.unavailable' : 'messenger.choose')}</p></div>}
      </section>
    </div>
    {creating && inbox && <NewGroup userId={userId} workspaces={inbox.workspaces} initialWorkspace={wid} onClose={() => setCreating(false)} onCreated={id => { setCreating(false); setSelected(id); setTab('chats'); }} />}
  </div></Sheet>;
}
function ProjectChat({ id, name, userId, onNavigate }: { id: string; name: string; userId: string; onNavigate: () => void }) {
  const snap = useProjectSnapshot(id); useProjectLive(id, snap.data?.cursor);
  return <><div className="border-b border-zinc-200 p-4 dark:border-zinc-800"><h2 className="font-semibold">{name}</h2><a href={`/p/${id}/gespraeche?ansicht=chat`} onClick={onNavigate} className="text-xs text-accent underline">{t('messenger.openProject')}</a></div>{snap.error ? <Notice kind="error">{snap.error.message}</Notice> : snap.data ? <div className="min-h-0 flex-1 p-3"><RightsProvider project={snap.data.project}><Chat embedded snapshot={snap.data} meId={userId} onOpenTask={task => { location.href = `/p/${id}?aufgabe=${task}`; }} /></RightsProvider></div> : <p className="p-4">{t('common.loading')}</p>}</>;
}
function NewGroup({ userId, workspaces, initialWorkspace, onClose, onCreated }: { userId: string; workspaces: { id: string; name: string }[]; initialWorkspace: string; onClose: () => void; onCreated: (id: string) => void }) {
  const [wid, setWid] = useState(initialWorkspace), [name, setName] = useState(''), [selected, setSelected] = useState<string[]>([]), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const q = useQuery({ queryKey: ['messenger', userId, wid, 'contacts'], queryFn: () => api.get<{ items: ChatContactDto[] }>(`/api/messenger/workspaces/${wid}/people`), enabled: !!wid, gcTime: 0 });
  return <Sheet open onClose={onClose} title={t('messenger.newGroup')}><form className="space-y-4" onSubmit={e => { e.preventDefault(); setBusy(true); void change<{ id: string }>('', 'POST', { id: newUuid(), workspaceId: wid, name, kind: 'group', userIds: selected }).then(r => onCreated(r.id), e => setError(e.message)).finally(() => setBusy(false)); }}><Input required maxLength={120} aria-label={t('messenger.groupName')} placeholder={t('messenger.groupName')} value={name} onChange={e => setName(e.target.value)} /><Select className="w-full" aria-label={t('messenger.workspace')} value={wid} onChange={e => { setWid(e.target.value); setSelected([]); }}>{workspaces.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</Select><p className="text-sm text-zinc-500">{t('messenger.groupHint')}</p>{(error || q.error) && <Notice kind="error">{error || q.error?.message}</Notice>}{q.data?.items.map(p => <label key={p.id} className="flex min-h-14 items-center gap-3 rounded-lg bg-zinc-50 p-2 dark:bg-zinc-900"><input type="checkbox" checked={selected.includes(p.id)} onChange={() => setSelected(selected.includes(p.id) ? selected.filter(id => id !== p.id) : [...selected, p.id])} /><Person person={p} /><span>{p.name}</span></label>)}<Button type="submit" variant="primary" disabled={!selected.length || !name.trim()} busy={busy}>{t('messenger.create')}</Button></form></Sheet>;
}
