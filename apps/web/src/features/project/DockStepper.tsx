import { t } from '../../i18n/index.js';
import { ListStepper } from '../../ui/ListStepper.js';
import { useDockable } from '../../ui/useMedia.js';

/**
 * 0.206.0 (ADR 0213): Durcharbeiten im Projekt – vorige/nächste Aufgabe der angezeigten Ansicht, ohne die Seitenleiste
 * zu schließen. Knöpfe im Kopf der Aufgabe und j/k, solange nicht getippt wird. Seit ADR 0360 das allgemeine Blättern.
 */
export function DockStepper({ force, taskId, onOpen }: { taskId: string | undefined; onOpen: (id: string) => void; force?: boolean }) {
  // nur angedockt (breiter Bildschirm) oder im Vollbild (ADR 0359) – am Handy bleibt der Kopf der Aufgabe kompakt
  const dockable = useDockable();
  return dockable || force ? <ListStepper kind="task" id={taskId} onOpen={onOpen} labels={{ prev: t('myday.prevTask'), next: t('myday.nextTask') }} /> : null;
}
