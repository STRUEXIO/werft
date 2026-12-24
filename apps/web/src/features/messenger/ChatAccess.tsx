import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { UsersRound } from 'lucide-react';
import type { ChatAccessOptionsDto, ChatContactScope } from '@werft/contracts';
import { api } from '../../platform/api.js';
import { t } from '../../i18n/index.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Card, Field, Notice, Select } from '../../ui/ui.js';
import { useSettingsSave } from '../admin/forms.js';

export function ChatAccessButton({ userId, name, workspaceId }: { userId: string; name: string; workspaceId?: string }) {
  const [open, setOpen] = useState(false);
  return <><Button type="button" variant="ghost" onClick={() => setOpen(true)}><UsersRound className="size-4" />{t('messenger.access')}</Button>{open && <ChatAccess userId={userId} name={name} workspaceId={workspaceId} onClose={() => setOpen(false)} />}</>;
}
function ChatAccess({ userId, name, workspaceId, onClose }: { userId: string; name: string; workspaceId?: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ['messenger', 'access', userId], queryFn: () => api.get<{ items: { id: string; name: string }[] }>(`/api/messenger/access/${encodeURIComponent(userId)}`) });
  const [selected, setSelected] = useState(workspaceId ?? '');
  const wid = selected || q.data?.items[0]?.id || '';
  const opts = useQuery({ queryKey: ['messenger', 'access', userId, wid], queryFn: () => api.get<ChatAccessOptionsDto>(`/api/messenger/access/${encodeURIComponent(userId)}/${wid}`), enabled: !!wid });
  return <Sheet open onClose={onClose} title={t('messenger.accessTitle', { name })} tinted><div className="space-y-4"><Card><p className="mb-4 text-sm text-zinc-500">{t('messenger.accessHint')}</p><Field label={t('messenger.workspace')}><Select className="w-full" value={wid} onChange={e => setSelected(e.target.value)}>{q.data?.items.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</Select></Field>{q.data?.items.length === 0 && <Notice>{t('messenger.noWorkspace')}</Notice>}</Card>{(q.error || opts.error) && <Notice kind="error">{(q.error || opts.error)?.message}</Notice>}{opts.data && <AccessForm key={`${wid}:${userId}`} data={opts.data} />}</div></Sheet>;
}
function AccessForm({ data }: { data: ChatAccessOptionsDto }) {
  const d = data.settings, [mode, setMode] = useState(d.mode), [userIds, setUserIds] = useState(d.userIds), [teamIds, setTeamIds] = useState(d.teamIds);
  const form = useSettingsSave(`/api/messenger/access/${encodeURIComponent(d.userId)}/${d.workspaceId}`, d.version);
  const toggle = (ids: string[], id: string) => ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id];
  return <form className="space-y-4" onSubmit={e => { e.preventDefault(); void form.save({ patch: { mode, userIds, teamIds } }); }}><Card><Field label={t('messenger.contactScope')}><Select className="w-full" value={mode} onChange={e => setMode(e.target.value as ChatContactScope)}>{(['default', 'workspace', 'selected', 'none'] as const).map(m => <option key={m} value={m}>{t(`messenger.scope.${m}`)}</option>)}</Select></Field><p className="mt-3 text-sm text-zinc-500">{t('messenger.scopeHint')}</p></Card>{mode === 'selected' && <><Card><h3 className="mb-2 font-semibold">{t('messenger.teams')}</h3>{data.teams.map(team => <label className="flex min-h-11 items-center gap-3" key={team.id}><input type="checkbox" checked={teamIds.includes(team.id)} onChange={() => setTeamIds(toggle(teamIds, team.id))} />{team.name}</label>)}</Card><Card><h3 className="mb-2 font-semibold">{t('messenger.people')}</h3>{data.people.map(p => <label className="flex min-h-11 items-center gap-3" key={p.id}><input type="checkbox" checked={userIds.includes(p.id)} onChange={() => setUserIds(toggle(userIds, p.id))} /><span>{p.name}<small className="ml-2 text-zinc-500">{p.kind === 'guest' ? t('messenger.guest') : ''}</small></span></label>)}</Card></>}<Button variant="primary" type="submit" busy={form.busy}>{t('common.save')}</Button>{form.feedback}</form>;
}
