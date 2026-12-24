import '../../i18n/deLazy.js';
import { useState } from 'react';
import { BLUEPRINT_INDUSTRIES, type BlueprintIndustry, type WorkspaceDto } from '@werft/contracts';
import { t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { keys, queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Card, Select } from '../../ui/ui.js';

/** ADR 0345: Industry of the workspace – the template catalogue opens there; changes nothing else */
export function IndustryCard({ ws }: { ws: WorkspaceDto }) {
  const [busy, setBusy] = useState(false);
  async function save(v: BlueprintIndustry | null) {
    setBusy(true);
    try {
      const r = await api.patch<WorkspaceDto>(`/api/workspaces/${ws.id}`, { opId: newOpId(), expectedVersion: ws.version, patch: { industry: v } });
      queryClient.setQueryData(keys.workspace(ws.id), r);
      toast(t('wsInd.saved'), { kind: 'success' });
    } catch (err) {
      toast(err instanceof ApiError ? err.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  const sorted = [...BLUEPRINT_INDUSTRIES].sort((a, b) => t(`bp.ind.${a}` as MessageKey).localeCompare(t(`bp.ind.${b}` as MessageKey)));
  return (
    <Card>
      <div className="space-y-2" data-workspace-industry="">
        <h2 className="text-lg font-semibold">{t('wsInd.title')}</h2>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('wsInd.hint')}</p>
        <Select value={ws.industry ?? ''} disabled={busy} aria-label={t('wsInd.title')} onChange={(e) => void save((e.target.value || null) as BlueprintIndustry | null)} className="max-w-sm">
          <option value="">{t('wsInd.none')}</option>
          {sorted.map((i) => (
            <option key={i} value={i}>{t(`bp.ind.${i}` as MessageKey)}</option>
          ))}
        </Select>
      </div>
    </Card>
  );
}
