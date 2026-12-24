import * as Dialog from '@radix-ui/react-dialog';
import { ArrowLeft, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { t } from '../i18n/index.js';
import { fitFocused } from '../platform/keyboardFit.js';

/**
 * Breites, mittiges Fenster (nach dem Vorbild der Kaba-Vorlagenauswahl): ab Tablet 92 % Höhe und bis 1120 px breit,
 * am Handy bildschirmfüllend. Kopf mit optionalem Zurück, Inhalt füllt den Rest (Seitenleiste + Hauptteil selbst
 * aufteilen). Für Auswahl mit viel Fläche – Bearbeiten bleibt im seitlichen `Sheet`.
 */
export function WideModal({ open, onClose, title, heading, onBack, backLabel, children }: { open: boolean; onClose: () => void; title: string; heading?: string; onBack?: () => void; backLabel?: string; children: ReactNode }) {
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/30 dark:bg-black/60" />
        <Dialog.Content
          aria-describedby={undefined}
          onInteractOutside={(e) => {
            const original = (e as CustomEvent<{ originalEvent?: Event & { werftToast?: boolean } }>).detail?.originalEvent;
            if (original?.werftToast) e.preventDefault();
          }}
          onFocusCapture={(e) => fitFocused(e.target)}
          className="fixed inset-0 z-40 flex flex-col bg-white shadow-2xl outline-none sm:inset-auto sm:top-[4vh] sm:left-1/2 sm:h-[92vh] sm:w-[min(70rem,94vw)] sm:-translate-x-1/2 sm:overflow-hidden sm:rounded-2xl dark:bg-zinc-950"
        >
          <div className="flex items-center gap-2 border-b border-zinc-200 px-3 py-2 pt-[max(0.5rem,env(safe-area-inset-top))] sm:px-4 dark:border-zinc-800">
            {onBack && (
              <button type="button" onClick={onBack} aria-label={backLabel ?? t('common.back')} className="grid size-11 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800" data-modal-back="">
                <ArrowLeft className="size-5" aria-hidden />
              </button>
            )}
            <Dialog.Title className="sr-only">{title}</Dialog.Title>
            <p aria-hidden className="min-w-0 flex-1 truncate px-1 text-base font-semibold">
              {heading ?? title}
            </p>
            <Dialog.Close className="grid size-11 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800" aria-label={t('common.close')}>
              <X className="size-5" aria-hidden />
            </Dialog.Close>
          </div>
          <div className="flex min-h-0 flex-1">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
