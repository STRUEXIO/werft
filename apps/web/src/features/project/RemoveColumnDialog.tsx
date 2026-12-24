import '../../i18n/deLazy.js';
import * as D from '@radix-ui/react-dialog';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { StatusRemovalDto, TaskStatusDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api } from '../../platform/api.js';
import { fitFocused } from '../../platform/keyboardFit.js';
import { useRights } from '../../platform/rights.js';
import { Button, Input, Notice, Select } from '../../ui/ui.js';
import { removeStatus } from './structureActions.js';

/**
 * W-R05 (ADR 0173): Spalte entfernen mit Vorschau. Der Server prüft die Voraussetzungen des Ziels je Aufgabe; gesperrte
 * Aufgaben stoppen den Vorgang. Wählbar sind nur: ein anderes Ziel, „nur erlaubte verschieben“ (die Spalte bleibt mit
 * den übrigen) oder – nur Leitung, nur bei erlaubter Ausnahme – alle mit Begründung (protokolliert).
 */
export function RemoveColumnDialog({ projectId, status, statuses, cards, onClose }: { projectId: string; status: TaskStatusDto; statuses: TaskStatusDto[]; cards: number; onClose: () => void }) {
  const rights = useRights();
  const others = statuses.filter((s) => s.id !== status.id);
  const [target, setTarget] = useState<string>((others.find((s) => s.category === status.category) ?? others[0])?.id ?? '');
  const [reason, setReason] = useState('');
  const [overriding, setOverriding] = useState(false);
  const to = others.find((s) => s.id === target);
  const q = useQuery({
    queryKey: ['p', projectId, 'statusRemoval', status.id, target],
    queryFn: ({ signal }) => api.get<StatusRemovalDto>(`/api/statuses/${status.id}/remove?target=${target}`, { signal }),
    enabled: !!target,
    staleTime: 0,
  });
  const plan = q.data;
  const blocked = plan?.blocked ?? [];
  const go = (mode: 'all' | 'allowed', override?: { reason: string }) => {
    if (!to || !plan) return;
    removeStatus(projectId, status, to, { mode, override, expectedPlan: plan.planKey });
    onClose();
  };
  return (
    <D.Root open onOpenChange={(o) => !o && onClose()}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/30 dark:bg-black/60" />
        <D.Content
          aria-describedby={undefined}
          onFocusCapture={(e) => fitFocused(e.target)}
          data-remove-column=""
          className="fixed top-1/2 left-1/2 z-50 max-h-[calc(100dvh-32px)] w-[calc(100vw-32px)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl bg-white p-4 shadow-xl outline-none dark:bg-zinc-900"
        >
          <D.Title className="text-lg font-semibold">{t('board.removeTitle', { name: status.name })}</D.Title>
          <div className="mt-3 space-y-3 text-sm text-zinc-700 dark:text-zinc-300">
            <label className="block space-y-2">
              <span>{t('board.removeText', { n: cards })}</span>
              <Select className="w-full" value={target} onChange={(e) => setTarget(e.target.value)} data-remove-target="">
                {others.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </label>
            {q.isError && <Notice kind="error">{t('removeCol.previewFailed')}</Notice>}
            {plan && blocked.length > 0 && (
              <div data-remove-blocked={blocked.length}>
                <Notice kind="error">{t(blocked.length === 1 ? 'removeCol.blocked1' : 'removeCol.blocked', { n: blocked.length, name: to?.name ?? '' })}</Notice>
                <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto">
                  {blocked.map((b) => (
                    <li key={b.id} className="rounded-lg bg-zinc-50 px-2 py-1 dark:bg-zinc-800/60">
                      <span className="block font-medium">{b.title ?? t('removeCol.hiddenTask')}</span>
                      <span className="block text-xs text-zinc-600 dark:text-zinc-400">{b.reason}</span>
                    </li>
                  ))}
                </ul>
                <p className="mt-2">{t('removeCol.choices', { allowed: plan.allowed })}</p>
              </div>
            )}
            {overriding && (
              <label className="block space-y-1">
                <span>{t('rules.overrideReason')}</span>
                <Input value={reason} onChange={(e) => setReason(e.target.value)} autoFocus data-remove-reason="" />
              </label>
            )}
          </div>
          <div className="mt-6 flex flex-wrap justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            {plan && blocked.length === 0 && (
              <Button variant="danger" onClick={() => go('all')} data-remove-confirm="">
                {t('board.removeConfirm')}
              </Button>
            )}
            {plan && blocked.length > 0 && !overriding && (
              <>
                {rights.lead && plan.exceptionAllowed && (
                  <Button variant="ghost" onClick={() => setOverriding(true)} data-remove-override="">
                    {t('removeCol.override')}
                  </Button>
                )}
                <Button disabled={plan.allowed === 0} onClick={() => go('allowed')} data-remove-allowed="">
                  {t('removeCol.allowed', { n: plan.allowed })}
                </Button>
              </>
            )}
            {overriding && (
              <Button variant="danger" disabled={reason.trim().length < 3} onClick={() => go('all', { reason: reason.trim() })} data-remove-override-confirm="">
                {t('removeCol.overrideConfirm', { n: blocked.length + (plan?.allowed ?? 0) })}
              </Button>
            )}
          </div>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
