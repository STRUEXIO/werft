import { Keyboard, Undo2 } from 'lucide-react';
import { deLazy } from '../../i18n/deLazy.js';
import { t, type MessageKey } from '../../i18n/index.js';
import { openShortcuts } from '../palette/CommandPalette.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button } from '../../ui/ui.js';

export type HelpView = 'journal' | 'liste' | 'board' | 'tabelle' | 'kalender' | 'zeitachse' | 'abhaengigkeiten' | 'uebersicht' | 'notizen' | 'dateien' | 'gespraeche' | 'eingang' | 'freigaben' | 'termine' | 'personen' | 'budget' | 'einsaetze' | 'ziele' | 'zeit' | 'abstimmungen' | 'plaene';

/**
 * AF10: “What can I do here?” – the current view with a few concrete actions and keyboard paths. Voluntarily
 * (button in the project head, command palette), to close at any time; none of this blocks the work.
 */
export default function HelpSheet({ view, onClose }: { view: HelpView; onClose: () => void }) {
  const items = [1, 2, 3, 4].map((i) => `help.${view}.${i}`).filter((k): k is MessageKey => k in deLazy);
  return (
    <Sheet open onClose={onClose} title={`${t('help.button')} · ${t(`help.${view}.title` as MessageKey)}`}>
      <ol className="list-decimal space-y-3 pl-4 text-sm leading-relaxed">
        {items.map((k) => (
          <li key={k}>{t(k)}</li>
        ))}
      </ol>
      <p className="mt-4 rounded-lg bg-zinc-100 p-3 text-sm dark:bg-zinc-800">
        {t('help.manageTools')} {t('project.menu')} → {t('pmenu.setup')} → {t('tools.manage')}
      </p>
      <p className="mt-6 flex gap-2 text-sm text-zinc-600 dark:text-zinc-400">
        <Undo2 className="mt-0.5 size-4 shrink-0" aria-hidden /> {t('help.undo')}
      </p>
      <h3 className="mt-6 flex items-center gap-2 text-sm font-semibold">
        <Keyboard className="size-4" aria-hidden /> {t('help.keysTitle')}
      </h3>
      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{t(`help.${view}.keys` as MessageKey)}</p>
      <div className="mt-6 flex flex-wrap gap-2">
        <Button onClick={onClose}>{t('help.close')}</Button>
        <Button
          variant="ghost"
          onClick={() => {
            onClose();
            setTimeout(openShortcuts, 50);
          }}
        >
          {t('help.allKeys')}
        </Button>
      </div>
    <a className="text-sm underline" href="/werft-source.tar.gz" download>Werft · AGPL-3.0 · Source / Quellcode</a>
    </Sheet>
  );
}
