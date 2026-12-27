import { useState } from 'react';
import { t } from '../../i18n/index.js';
import { Button } from '../../ui/ui.js';

export function AgentRule({ active, busy, change }: { active: boolean; busy: boolean; change: (enabled: boolean) => void }) {
  const [review, setReview] = useState(false);
  return (
    <div className="grid gap-2 rounded-lg bg-zinc-50 p-3 dark:bg-zinc-800">
      <strong>{t(active ? 'agents.autoOn' : 'agents.autoOff')}</strong>
      {(active || review) && <p>{t('agents.autoExplain')}</p>}
      {active ? (
        <Button type="button" disabled={busy} onClick={() => change(false)}>
          {t('agents.autoDisable')}
        </Button>
      ) : review ? (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            disabled={busy}
            variant="primary"
            onClick={() => {
              setReview(false);
              change(true);
            }}
          >
            {t('agents.autoEnable')}
          </Button>
          <Button type="button" disabled={busy} onClick={() => setReview(false)}>
            {t('common.cancel')}
          </Button>
        </div>
      ) : (
        <Button type="button" disabled={busy} onClick={() => setReview(true)}>
          {t('agents.autoSetup')}
        </Button>
      )}
    </div>
  );
}
