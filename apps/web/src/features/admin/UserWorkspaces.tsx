import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useUserAction } from './userActions.js';
import { Building2, UserPlus } from 'lucide-react';
import type { AdminUserWorkspacesDto } from '@werft/contracts';
import { api, newOpId } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { useOutboxEntries } from '../../platform/outbox.js';
import { outbox } from '../../platform/sync.js';
import { t } from '../../i18n/index.js';
import { Button, Field, Notice, Select } from '../../ui/ui.js';
import { ContentGroup, contentItemClass } from '../../ui/ContentGroup.js';
import { LoadError, ViewSkeleton } from '../../ui/Skeleton.js';

export function UserWorkspaces({ userId }: { userId: string }) {
  const url = '/api/admin/users/' + encodeURIComponent(userId) + '/workspaces';
  const q = useQuery({ queryKey: ['admin', 'userWorkspaces', userId], queryFn: () => api.get<AdminUserWorkspacesDto>(url) });
  const pending = useOutboxEntries(outbox, 'settings').some(e => e.url === url);
  const [selected, setSelected] = useState(''), [role, setRole] = useState<'member' | 'admin'>('member');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [success, setSuccess] = useState('');
  const available = q.data?.items.filter(w => !w.archived && !w.membership) ?? [];
  const assigned = q.data?.items.filter(w => w.membership) ?? [];
  const workspaceId = available.some(w => w.id === selected) ? selected : available[0]?.id ?? '';
  async function assign() {
    if (!workspaceId || !q.data?.canAssign || busy || pending) return;
    const workspace = available.find(w => w.id === workspaceId)!;
    setBusy(true); setError(''); setSuccess('');
    try {
      const opId = newOpId();
      await outbox.enqueue({ opId, kind: 'settings.save', projectId: 'settings', method: 'POST', url, body: { opId, workspaceId, role } });
      await queryClient.invalidateQueries({ queryKey: ['admin', 'userWorkspaces', userId] });
      setSuccess(t('admin.assignmentSaved', { name: workspace.name })); setSelected(''); setRole('member');
    } catch (e) { setError((e as Error).message); void q.refetch(); } finally { setBusy(false); }
  }
  return <div className="space-y-4">
      <p className="text-sm text-zinc-500">{t('admin.assignmentHint')}</p>
      {q.isError ? <LoadError onRetry={() => void q.refetch()} /> : !q.data ? <ViewSkeleton kind="cards" /> : <>
        <ContentGroup title={t('admin.assignedWorkspaces')} icon={Building2} count={assigned.length} level={3}>
          {assigned.length ? <ul className="space-y-2">{assigned.map(w => <WorkspaceMember key={w.id} userId={userId} workspace={w} />)}</ul> : <p className="text-sm text-zinc-500">{t('admin.noAssignments')}</p>}
        </ContentGroup>
        <ContentGroup title={t('admin.addWorkspace')} icon={UserPlus} level={3}>
          {!q.data.canAssign ? <Notice>{t(q.data.reason === 'link_guest' ? 'admin.assignmentLinkGuest' : 'admin.assignmentUnverified')}</Notice> : !available.length ? <p className="text-sm text-zinc-500">{t('admin.allAssigned')}</p> : <form className="space-y-4" onSubmit={e => { e.preventDefault(); void assign(); }}>
            <Field label={t('admin.assignmentWorkspace')}><Select aria-label={t('admin.assignmentWorkspace')} className="w-full" value={workspaceId} disabled={busy || pending} onChange={e => setSelected(e.target.value)}>{available.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</Select></Field>
            <Field label={t('admin.assignmentRole')}><Select aria-label={t('admin.assignmentRole')} className="w-full" value={role} disabled={busy || pending} onChange={e => setRole(e.target.value as 'member' | 'admin')}><option value="member">{t('admin.assignmentRole.member')}</option><option value="admin">{t('admin.assignmentRole.admin')}</option></Select></Field>
            <p className="text-xs text-zinc-500">{t(role === 'admin' ? 'admin.assignmentAdminHint' : 'admin.assignmentMemberHint')}</p>
            <Button type="submit" variant="primary" busy={busy || pending}>{t('admin.assignNow')}</Button>
          </form>}
        </ContentGroup>
      </>}
      {error && <Notice kind="error">{error}</Notice>}{success && <Notice kind="success">{success}</Notice>}
    </div>;
}

function WorkspaceMember({ userId, workspace: w }: { userId: string; workspace: AdminUserWorkspacesDto['items'][number] }) {
 const m = w.membership!;
 const action = useUserAction(userId), [remove, setRemove] = useState(false);
 const path = '/workspaces/' + w.id;
 return <li className={contentItemClass}><div className="space-y-3">
  <p className="break-words font-medium">{w.name}</p>
  {w.archived && <p className="text-xs text-zinc-500">{t('admin.assignmentArchived')}</p>}
  <div className="flex flex-wrap items-center gap-3">
   {m.role === 'guest' ? <span className="text-sm">{t('admin.assignmentRole.guest')}</span> : <Field label={t('admin.assignmentRole')}><Select aria-label={t('admin.assignmentRole')} value={m.role} disabled={action.busy || w.archived} onChange={e => void action.run(path, 'PATCH', { expectedVersion: m.version, patch: { role: e.target.value } })}><option value="member">{t('admin.assignmentRole.member')}</option><option value="admin">{t('admin.assignmentRole.admin')}</option></Select></Field>}
   <p className="text-xs">{t('admin.onlyWorkspace')}</p>
   <Button busy={action.busy} disabled={w.archived} onClick={() => void action.run(path, 'PATCH', { expectedVersion: m.version, patch: { suspended: !m.suspended } })}>{t(m.suspended ? 'admin.unblockWorkspace' : 'admin.blockWorkspace')}</Button>
   <Button variant="ghost" disabled={w.archived || action.busy} onClick={() => setRemove(true)}>{t('admin.removeWorkspace')}</Button>
  </div>
  {m.suspended && <Notice>{t('admin.workspaceBlocked')}</Notice>}
  {remove && <div className="space-y-2"><Notice>{t('admin.removeWorkspaceHint')}</Notice><div className="flex flex-wrap gap-2"><Button variant="danger" busy={action.busy} onClick={() => void action.run(path, 'DELETE', {})}>{t('admin.removeWorkspace')}</Button><Button onClick={() => setRemove(false)}>{t('common.cancel')}</Button></div></div>}
  {action.feedback}
 </div></li>;
}
