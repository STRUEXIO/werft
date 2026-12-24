import '../../i18n/deLazy.js';
import { useState } from 'react';
import { Sparkles } from 'lucide-react';
import type { AiStatusDto, AiTriageDto } from '@werft/contracts';
import { t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError } from '../../platform/api.js';
import { toast } from '../../platform/toast.js';
import { Button } from '../../ui/ui.js';
import { modelOf } from './aiModel.js';

type Key = 'area' | 'assignee' | 'state' | 'needsReply';

/** ADR 0310: AI suggestion for sorting an intake item – nothing changes until the person takes it over */
export function IntakeAiTriage({ itemId, status, onApply }: { itemId: string; status: AiStatusDto; onApply: (patch: Record<string, unknown>) => Promise<void> }) {
  const [r, setR] = useState<AiTriageDto | null>(null);
  const [off, setOff] = useState<Set<Key>>(new Set());
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    try {
      setR(await api.post<AiTriageDto>(`/api/intake/${itemId}/ai/triage`, {}));
      setOff(new Set());
    } catch (x) {
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  const rows: { key: Key; label: string; value: unknown }[] = r
    ? [
        ...(r.area ? [{ key: 'area' as const, label: t('aiTriage.area', { name: r.area.name }), value: r.area.id }] : []),
        ...(r.assignee ? [{ key: 'assignee' as const, label: t('aiTriage.assignee', { name: r.assignee.name }), value: r.assignee.id }] : []),
        ...(r.state ? [{ key: 'state' as const, label: t('aiTriage.state', { state: t(`intake.state.${r.state}` as MessageKey) }), value: r.state }] : []),
        ...(r.needsReply !== null ? [{ key: 'needsReply' as const, label: t(r.needsReply ? 'aiTriage.reply' : 'aiTriage.noReply'), value: r.needsReply }] : []),
      ]
    : [];
  async function apply() {
    const chosen = rows.filter((x) => !off.has(x.key));
    if (!chosen.length) return;
    const patch: Record<string, unknown> = {};
    for (const x of chosen) patch[x.key === 'area' ? 'areaId' : x.key === 'assignee' ? 'assigneeId' : x.key] = x.value;
    setBusy(true);
    try {
      await onApply(patch);
      setR(null);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2" data-intake-ai="">
      <p className="text-xs text-zinc-500">{t('aiTriage.notice', { host: status.host ?? '', model: modelOf(status, 'routine') })}</p>
      <Button variant="secondary" busy={busy && !r} onClick={() => void run()} data-intake-ai-run=""><Sparkles className="size-4" aria-hidden />{t(r ? 'aiTriage.again' : 'aiTriage.run')}</Button>
      {r && (
        <div className="space-y-2 rounded-lg bg-zinc-50 p-3 text-sm dark:bg-zinc-900" data-intake-ai-result="">
          {r.summary && <p>{r.summary}</p>}
          {r.reason && <p className="text-xs text-zinc-600 dark:text-zinc-300">{r.reason}</p>}
          {rows.length ? (
            <>
              <ul className="space-y-1">
                {rows.map((x) => (
                  <li key={x.key}>
                    <label className="flex min-h-11 items-center gap-2">
                      <input type="checkbox" className="size-4" checked={!off.has(x.key)} onChange={(e) => { const n = new Set(off); if (e.target.checked) n.delete(x.key); else n.add(x.key); setOff(n); }} data-intake-ai-pick={x.key} />
                      {x.label}
                    </label>
                  </li>
                ))}
              </ul>
              <Button variant="primary" busy={busy} disabled={rows.every((x) => off.has(x.key))} onClick={() => void apply()} data-intake-ai-apply="">{t('aiTriage.apply')}</Button>
            </>
          ) : (
            <p className="text-xs text-zinc-500">{t('aiTriage.nothing')}</p>
          )}
          <p className="text-xs text-zinc-500">{t('ai.madeBy', { model: r.model })}</p>
        </div>
      )}
    </div>
  );
}
