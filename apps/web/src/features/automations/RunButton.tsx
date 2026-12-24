import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Play } from 'lucide-react';
import type { AutomationRunDto, ManualRuleDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { toast } from '../../platform/toast.js';
import { Button } from '../../ui/ui.js';

const fail = (e: unknown) => toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });

/** Knopf drücken – die opId entsteht beim Drücken, ein Doppelklick wirkt einmal */
export function RunButton({ projectId, rule, taskId, onDone }: { projectId: string; rule: ManualRuleDto; taskId?: string; onDone?: () => void }) {
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    const opId = newOpId();
    try {
      const r = await api.post<AutomationRunDto>(`/api/automations/${rule.id}/run`, { opId, ...(taskId ? { taskId } : {}) });
      if (r.state === 'done') toast(t('auto.ran', { effects: r.effects.join(' · ') || t('auto.nothing') }));
      else toast(r.reason, { kind: r.state === 'failed' ? 'error' : 'info' });
      onDone?.();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Button variant="secondary" busy={busy} onClick={() => void run()} data-run-rule={rule.id}>
      <Play className="size-4" aria-hidden /> {rule.label}
    </Button>
  );
}


/** ADR 0066: Knöpfe an einer Aufgabe (z. B. „Übergabe vorbereiten“) – nur, wenn es solche Regeln gibt */
export function TaskRunButtons({ projectId, taskId }: { projectId: string; taskId: string }) {
  const q = useQuery({ queryKey: ['p', projectId, 'automations', 'manual'], queryFn: () => api.get<{ items: ManualRuleDto[] }>(`/api/projects/${projectId}/automations/manual`), staleTime: 60_000 });
  const items = (q.data?.items ?? []).filter((x) => x.trigger === 'manual.task');
  if (!items.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('auto.buttons')} data-task-run="">
      {items.map((r) => (
        <RunButton key={r.id} projectId={projectId} rule={r} taskId={taskId} />
      ))}
    </div>
  );
}
