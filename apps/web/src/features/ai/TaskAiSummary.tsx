import '../../i18n/deLazy.js';
import { useState } from 'react';
import { Sparkles } from 'lucide-react';
import type { AiStatusDto, AiSummaryDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, ApiError } from '../../platform/api.js';
import { toast } from '../../platform/toast.js';
import { Button } from '../../ui/ui.js';
import { modelOf } from './aiModel.js';

/** F15 (ADR 0296): summary of one task (description, checklist, comments, history) on request */
export function TaskAiSummary({ taskId, status }: { taskId: string; status: AiStatusDto }) {
  const [r, setR] = useState<AiSummaryDto | null>(null);
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    try {
      setR(await api.post<AiSummaryDto>(`/api/tasks/${taskId}/ai/summary`, {}));
    } catch (x) {
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2" data-task-ai="">
      <p className="text-xs text-zinc-500">{t('aiTask.notice', { host: status.host ?? '', model: modelOf(status, 'reading') })}</p>
      <Button busy={busy} onClick={() => void run()} data-task-ai-run=""><Sparkles className="size-4" aria-hidden />{t(r ? 'aiTask.again' : 'aiTask.run')}</Button>
      {r && (
        <div className="space-y-1" data-task-ai-text="">
          <div className="whitespace-pre-wrap rounded-lg bg-zinc-50 p-3 text-sm dark:bg-zinc-900">{r.text}</div>
          <p className="text-xs text-zinc-500">{t('ai.madeBy', { model: r.model })}</p>
        </div>
      )}
    </div>
  );
}
