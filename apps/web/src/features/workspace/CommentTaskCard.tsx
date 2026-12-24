import '../../i18n/deLazy.js';
import { useState } from 'react';
import type { WorkspaceDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { keys, queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Card } from '../../ui/ui.js';
import { ReplySetting } from '../project/fromComment.js';

/** ADR 0215: Vorgabe der Arbeitsgruppe für „Im Verlauf antworten“ (null = von der Instanz übernehmen) */
export function CommentTaskCard({ ws }: { ws: WorkspaceDto }) {
  const [busy, setBusy] = useState(false);
  const instValue = ws.instanceCommentTaskReply;
  async function save(v: boolean | null) {
    setBusy(true);
    try {
      const r = await api.patch<WorkspaceDto>(`/api/workspaces/${ws.id}`, { opId: newOpId(), expectedVersion: ws.version, patch: { commentTaskReply: v } });
      queryClient.setQueryData(keys.workspace(ws.id), r);
      void queryClient.invalidateQueries({ predicate: (q) => q.queryKey[2] === 'comment-task' });
      toast(t('ctask.saved'), { kind: 'success' });
    } catch (err) {
      toast(err instanceof ApiError ? err.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card>
      <div className="space-y-4" data-workspace-comment-task="">
        <h2 className="text-lg font-semibold">{t('ctask.setting.title')}</h2>
        <ReplySetting value={ws.commentTaskReply} busy={busy} inherited={{ value: instValue ?? false, origin: instValue === null ? 'standard' : 'instance' }} onChange={(v) => void save(v)} />
      </div>
    </Card>
  );
}
