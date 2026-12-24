import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { MessengerInboxDto } from '@werft/contracts';
import { api, newUuid } from '../../platform/api.js';
import { useProjectSnapshot } from '../../platform/queries.js';
import { rightsOf } from '../../platform/rights.js';
import { t } from '../../i18n/index.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Field, Input, Notice, Select } from '../../ui/ui.js';
import { change } from './actions.js';

export default function CaptureMessage({ userId, workspaceId, cid, mid, text, onClose }: { userId: string; workspaceId: string; cid: string; mid: string; text: string; onClose: () => void }) {
  const [pid, setPid] = useState(''), [kind, setKind] = useState('task'), [listId, setListId] = useState(''), [title, setTitle] = useState(text.split('\n')[0]?.slice(0, 240) ?? ''), [body, setBody] = useState(text), [error, setError] = useState(''), [busy, setBusy] = useState(false), [result, setResult] = useState('');
  const q = useQuery({ queryKey: ['messenger', userId, 'inbox'], queryFn: () => api.get<MessengerInboxDto>('/api/messenger'), gcTime: 0 });
  const projects = q.data?.projects.filter(p => p.workspaceId === workspaceId) ?? [];
  const projectId = pid || projects[0]?.id || '', snap = useProjectSnapshot(projectId, !!projectId);
  const can = snap.data && rightsOf(snap.data.project).edit && snap.data.project.role !== 'guest';
  const lists = snap.data?.lists ?? [];
  return <Sheet open onClose={onClose} title={t('messenger.capture')}><form className="space-y-4" onSubmit={e => { e.preventDefault(); setBusy(true); const day = new Intl.DateTimeFormat('sv-SE').format(new Date()); void change<{ path: string }>(`/${cid}/messages/${mid}/capture`, 'POST', { id: newUuid(), projectId, kind, title, body, ...(kind === 'task' ? { listId: listId || lists[0]?.id } : {}), areaId: null, occurredOn: day }, cid).then(r => setResult(r.path), e => setError(e.message)).finally(() => setBusy(false)); }}>
    <Notice>{t('messenger.captureHint')}</Notice><Field label={t('messenger.project')}><Select className="w-full" value={projectId} onChange={e => { setPid(e.target.value); setListId(''); }}>{projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field><Field label={t('messenger.captureAs')}><Select className="w-full" value={kind} onChange={e => setKind(e.target.value)}><option value="task">{t('messenger.asTask')}</option><option value="journal">{t('messenger.asJournal')}</option></Select></Field>{kind === 'task' && <Field label={t('messenger.list')}><Select className="w-full" value={listId || lists[0]?.id || ''} onChange={e => setListId(e.target.value)}>{lists.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>}
    <Field label={t('messenger.captureTitle')}><Input required maxLength={240} value={title} onChange={e => setTitle(e.target.value)} /></Field><Field label={t('messenger.captureText')}><textarea className="min-h-48 w-full rounded-lg border border-zinc-300 bg-transparent p-3 text-sm dark:border-zinc-700" maxLength={10000} value={body} onChange={e => setBody(e.target.value)} /></Field>{(error || q.error || snap.error) && <Notice kind="error">{error || q.error?.message || snap.error?.message}</Notice>}{!can && <p className="text-sm text-zinc-500">{t('messenger.captureNoAccess')}</p>}{result ? <a className="text-accent underline" href={result}>{t('messenger.openCreated')}</a> : <Button type="submit" variant="primary" busy={busy} disabled={!can || !title.trim() || kind === 'task' && !lists.length}>{t('messenger.captureConfirm')}</Button>}
  </form></Sheet>;
}
