import '../../i18n/deLazy.js';
import { t } from '../../i18n/index.js';
import { ConfirmDialog } from '../../ui/Dialog.js';
import { settleCrossing, type CrossingAsk } from './privateCrossing.js';

/** ADR 0210: Rückfrage beim Verschieben von Aufgaben über die Grenze des privaten Bereichs */
export function PrivateCrossingDialog({ ask }: { ask: CrossingAsk }) {
  const hide = ask.kind === 'hide';
  const target = ask.areaName ?? t('areas.general');
  return (
    <ConfirmDialog
      open
      onClose={() => settleCrossing(false)}
      title={t(hide ? 'areas.private.crossHideTitle' : 'areas.private.crossPublishTitle', { n: ask.count })}
      confirm={t(hide ? 'areas.private.hideConfirm' : 'areas.private.publishConfirm')}
      onConfirm={() => settleCrossing(true)}
    >
      <span data-private-crossing={ask.kind}>{t(hide ? 'areas.private.crossHideText' : 'areas.private.crossPublishText', { target })}</span>
    </ConfirmDialog>
  );
}
