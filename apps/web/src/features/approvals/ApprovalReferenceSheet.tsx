import { useQuery } from '@tanstack/react-query';
import type { ApprovalDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api } from '../../platform/api.js';
import { useMe, useProjectSnapshot } from '../../platform/queries.js';
import { useRights } from '../../platform/rights.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button } from '../../ui/ui.js';
import { LinkedHere, useOpen } from '../project/Linked.js';
import { ApprovalItem } from './ApprovalPanel.js';

/** A concrete approval round – even if further rounds have been requested in the meantime. */
export function ApprovalReferenceSheet({ projectId, id, onClose }: { projectId: string; id: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ['p', projectId, 'approvals', 'reference', id], queryFn: () => api.get<ApprovalDto>('/api/approvals/' + id) });
  const snapshot = useProjectSnapshot(projectId).data;
  const me = useMe().data?.user.id ?? '';
  const rights = useRights();
  const open = useOpen(projectId, 'approvals');
  const a = q.data?.projectId === projectId ? q.data : undefined;
  return <Sheet open title={t('reference.approvalTitle')} onClose={onClose}>
    {q.isPending ? <p role="status">{t('common.loading')}</p> : !a ? <p>{t('reference.unavailable')}</p> : <div className="space-y-4">
      <h3 className="text-lg font-semibold">{a.title}</h3>
      <ul><ApprovalItem a={a} names={new Map(snapshot?.members.map(m => [m.userId, m.name]))} me={me} lead={rights.lead} /></ul>
      <Button variant="secondary" onClick={() => { open({ kind: a.kind, id: a.targetId, folderId: a.folderId }); }}>{t('reference.openSource')}</Button>
      <LinkedHere projectId={projectId} self={{ kind: 'approval', id }} />
    </div>}
  </Sheet>;
}
