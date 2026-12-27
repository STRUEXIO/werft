import { useState } from 'react';
import type { AgentPanel } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { ConfirmDialog } from '../../ui/Dialog.js';
import { Button } from '../../ui/ui.js';

type Run = AgentPanel['runs'][number];

export function AgentCancel({ run, admin, busy, cancel }: {
  run: Run;
  admin: boolean;
  busy: boolean;
  cancel: (run: Run) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  if ((!run.mine && !admin) || !['queued', 'running', 'waiting', 'review'].includes(run.state)) return null;
  return (
    <>
      <Button type="button" disabled={busy} variant="ghost" onClick={() => setConfirming(true)}>
        {t('agents.cancel')}
      </Button>
      <ConfirmDialog open={confirming && !busy} onClose={() => setConfirming(false)}
        title={t('agents.cancelQuestion')} confirm={t('agents.stopRun')} danger onConfirm={() => cancel(run)}>
        <p className="break-words"><strong>{run.title}</strong> · {run.name} · {t(`agents.${run.state}`)}</p>
        <p>{t('agents.cancelEffect')}</p>
      </ConfirmDialog>
    </>
  );
}
