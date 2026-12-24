import '../../i18n/deLazy.js';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import type { ProjectWorkspacePreviewDto, WorkspaceDeletePreviewDto } from '@werft/contracts';
import { t, type MessageKey } from '../../i18n/index.js';
import { api, newOpId } from '../../platform/api.js';
import { useMe } from '../../platform/queries.js';
import { outbox } from '../../platform/sync.js';
import { rememberWorkspace } from '../../platform/lobbyWorkspace.js';
import { Button, Card, Field, Input, Notice, Select } from '../../ui/ui.js';
import { Sheet } from '../../ui/Sheet.js';

export function MoveProjectSheet({ projectId, sourceId, onClose, onDone }: { projectId: string; sourceId: string; onClose: () => void; onDone?: () => void }) {
  const me = useMe();
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const targets = me.data?.workspaces.filter(w => w.id !== sourceId && w.role === 'admin') ?? [];
  const preview = useQuery({ queryKey: ['workspace-move', projectId, sourceId, target], enabled: !!target, retry: false,
    queryFn: () => api.get<ProjectWorkspacePreviewDto>(`/api/projects/${projectId}/workspace-preview?sourceId=${sourceId}&targetId=${target}`), staleTime: 0 });
  useEffect(() => setConfirmed(false), [preview.data?.fingerprint, target]);
  async function move() {
    if (!preview.data || !confirmed) return;
    setBusy(true); setError('');
    try {
      const opId = newOpId();
      await outbox.enqueue({ kind: 'project.workspace', opId, projectId, method: 'POST', url: `/api/projects/${projectId}/workspace`, body: { opId, sourceId, targetId: target, fingerprint: preview.data.fingerprint } });
      if (me.data) rememberWorkspace(me.data.user.id, target);
      onDone?.(); onClose();
    } catch (e) { setError((e as Error).message); setConfirmed(false); void preview.refetch(); }
    finally { setBusy(false); }
  }
  return <Sheet open title={t('workspaceMove.title')} onClose={() => { if (!busy) onClose(); }}>
    <div className="space-y-4 text-sm">
      <p>{t('workspaceMove.help')}</p>
      {!targets.length && <Notice>{t('workspaceMove.noTarget')}</Notice>}
      <Field label={t('workspaceMove.target')}><Select value={target} disabled={busy} onChange={e => { setTarget(e.target.value); setError(''); }}>
        <option value="">{t('workspaceMove.choose')}</option>{targets.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
      </Select></Field>
      {preview.isFetching && <p role="status">{t('common.loading')}</p>}
      {(error || preview.error) && <Notice kind="error">{error || preview.error?.message}</Notice>}
      {preview.data && <>
        <p className="font-semibold">{preview.data.name} → {preview.data.targetName}</p>
        <p>{t('workspaceMove.effects')}</p>
        <p>{t('workspaceMove.members', { n: preview.data.members })}</p>
        {preview.data.blockers.length > 0 ? <Notice kind="error"><p className="font-semibold">{t('workspaceMove.blocked')}</p><ul className="list-disc pl-4">{preview.data.blockers.map(x => <li key={x}>{x}</li>)}</ul></Notice> :
          <label className="flex min-h-11 items-start gap-2 py-2"><input type="checkbox" className="mt-1" checked={confirmed} disabled={busy} onChange={e => setConfirmed(e.target.checked)} />{t('workspaceMove.confirm')}</label>}
      </>}
      <div className="flex flex-wrap gap-2"><Button disabled={busy} onClick={onClose}>{t('common.cancel')}</Button>
        <Button variant="primary" busy={busy} disabled={!confirmed || !preview.data || preview.isFetching || !!preview.error || !!preview.data?.blockers.length} onClick={() => void move()}>{t('workspaceMove.action')}</Button></div>
      {busy && <p role="status">{t('workspaceLife.saving')}</p>}
    </div>
  </Sheet>;
}

export function WorkspaceDeleteCard({ workspaceId }: { workspaceId: string }) {
  const [open, setOpen] = useState(false);
  return <Card><h2 className="font-semibold">{t('workspaceDelete.title')}</h2><p className="my-3 text-sm text-zinc-500">{t('workspaceDelete.help')}</p>
    <Button variant="danger" onClick={() => setOpen(true)}>{t('workspaceDelete.open')}</Button>
    {open && <WorkspaceDeleteSheet workspaceId={workspaceId} onClose={() => setOpen(false)} />}
  </Card>;
}

export function WorkspaceDeleteSheet({ workspaceId, onClose }: { workspaceId: string; onClose: () => void }) {
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [move, setMove] = useState<string | null>(null);
  const preview = useQuery({ queryKey: ['workspace-delete', workspaceId], queryFn: () => api.get<WorkspaceDeletePreviewDto>(`/api/workspaces/${workspaceId}/delete-preview`), staleTime: 0, retry: false });
  useEffect(() => { setName(''); setConfirmed(false); }, [preview.data?.fingerprint]);
  async function purge() {
    if (!preview.data || !confirmed) return;
    setBusy(true); setError('');
    try {
      const opId = newOpId();
      await outbox.enqueue({ kind: 'workspace.purge', opId, projectId: workspaceId, method: 'POST', url: `/api/workspaces/${workspaceId}/purge`, body: { opId, fingerprint: preview.data.fingerprint, confirmName: name, confirmDelete: true } });
      onClose(); await navigate({ to: '/arbeitsgruppen' });
    } catch (e) { setError((e as Error).message); setConfirmed(false); void preview.refetch(); }
    finally { setBusy(false); }
  }
  const p = preview.data;
  return <><Sheet open under={!!move} title={t('workspaceDelete.title')} onClose={() => { if (!busy) onClose(); }}>
    <div className="space-y-4 text-sm">
      <Notice kind="error">{t('workspaceDelete.warning')}</Notice>
      {preview.isFetching && <p role="status">{t('common.loading')}</p>}
      {(error || preview.error) && <Notice kind="error">{error || preview.error?.message}</Notice>}
      {p && <>
        <h3 className="font-semibold">{p.name}</h3>
        <p>{t('workspaceDelete.projects', { n: p.projects.length })}</p>
        {!!p.projects.length && <><p>{t('workspaceDelete.moveFirst')}</p><ul className="divide-y divide-zinc-200 dark:divide-zinc-700">{p.projects.map(project => <li key={project.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
          <span className="min-w-0 break-words">{project.name}{project.trashed ? ` · ${t('workspaceDelete.trashed')}` : project.archived ? ` · ${t('workspaceDelete.archived')}` : ''}</span>
          {project.canMove && <Button disabled={busy} onClick={() => setMove(project.id)}>{t('workspaceMove.action')}</Button>}
        </li>)}</ul></>}
        <ul>{Object.entries(p.counts).filter(([, n]) => n > 0).map(([k, n]) => <li key={k} className="flex justify-between gap-3"><span>{t(`workspaceDelete.count.${k}` as MessageKey)}</span><span>{n}</span></li>)}</ul>
        <Field label={t('workspaceDelete.name', { name: p.name })}><Input value={name} disabled={busy} onChange={e => setName(e.target.value)} autoComplete="off" /></Field>
        <label className="flex min-h-11 items-start gap-2 py-2"><input type="checkbox" className="mt-1" checked={confirmed} disabled={busy} onChange={e => setConfirmed(e.target.checked)} />{t('workspaceDelete.confirm')}</label>
      </>}
      <div className="flex flex-wrap gap-2"><Button disabled={busy} onClick={onClose}>{t('common.cancel')}</Button><Button variant="danger" busy={busy} disabled={!p || preview.isFetching || !!preview.error || !confirmed || name.trim() !== p.name.trim()} onClick={() => void purge()}>{t('workspaceDelete.action')}</Button></div>
      {busy && <p role="status">{t('workspaceLife.saving')}</p>}
    </div>
  </Sheet>{move && <MoveProjectSheet projectId={move} sourceId={workspaceId} onClose={() => setMove(null)} onDone={() => { setName(''); setConfirmed(false); void preview.refetch(); }} />}</>;
}
