import { t } from '../../i18n/index.js';
import { ListStepper } from '../../ui/ListStepper.js';
import { useDockable } from '../../ui/useMedia.js';

/**
 * 0.206.0 (ADR 0213): Working through the project – previous/next task of the view displayed without closing
 * the sidebar; buttons in the task head and j/k as long as no type is typed; since ADR 0360, general browsing.
 */
export function DockStepper({ force, taskId, onOpen }: { taskId: string | undefined; onOpen: (id: string) => void; force?: boolean }) {
  // only docked (wide screen) or in full screen (ADR 0359) – on the mobile phone, the task head remains compact
  const dockable = useDockable();
  return dockable || force ? <ListStepper kind="task" id={taskId} onOpen={onOpen} labels={{ prev: t('myday.prevTask'), next: t('myday.nextTask') }} /> : null;
}
