import { useState } from 'react';
import { t } from '../i18n/index.js';
import { discardOp } from '../platform/saveStatus.js';
import { Button } from './ui.js';
import { copyText } from '../platform/clipboard.js';

/**
 * Check 0.167.2: Actions for unsecured drafts – in the head (SaveStatus) and in the global note (Shell).
 * consciously without `deLazy` (starting package): the texts are in `de.ts`.
 */
/** Deliberately reject unsecured draft – with questioning, because the text is gone afterwards */
export function DiscardButton({ contentKey, op }: { contentKey: string; op: { id: string; label: string } }) {
  const [sure, setSure] = useState(false);
  return sure ? (
    <Button variant="danger" onClick={() => discardOp(contentKey, op.id)} data-save-discard="">
      {t('save.discardSure', { what: op.label })}
    </Button>
  ) : (
    <Button variant="ghost" onClick={() => setSure(true)}>
      {t('save.discard')}
    </Button>
  );
}

/** R04: Text that is nowhere permanent, at least can copy */
export function CopyButton({ op }: { op: { label: string; copy?: () => string } }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      variant="ghost"
      onClick={() =>
        void copyText(op.copy!()).then((ok) => {
          if (ok) setDone(true);
        })
      }
      data-save-copy=""
    >
      {done ? t('save.copied') : t('save.copy', { what: op.label })}
    </Button>
  );
}
