import type { ReactNode } from 'react';
import { SaveStatus } from './SaveStatus.js';

/**
 * Briefing “Sidebars” S4 (ADR 0176): fixed head for detailed views without their own title field (date, person,
 * decision, budget position, goal/risk, assignment, file)ADR 0175: Title, including type/condition, content
 * storage status and the menu or main action on the right `Sheet title`; the visible title is therefore not a
 * second heading.
 */
export function DetailHead({ title, meta, contentKey, actions, onReview }: { title: ReactNode; meta?: ReactNode; contentKey: string | null; actions?: ReactNode; onReview?: () => void }) {
  // ADR 0360: Actions are centrally located on the right next to the title and line below – on a line with sheets, full screen
  // and closing in the window head
  return (
    <div className="flex min-w-0 items-center gap-2 py-1" data-detail-head="">
      <div className="flex min-w-0 flex-1 flex-col">
        <p className="min-h-11 py-2 text-xl font-semibold break-words" aria-hidden>
          {title}
        </p>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0">
          {meta}
          {contentKey && <SaveStatus contentKey={contentKey} onReview={onReview} />}
        </div>
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center justify-end gap-1" data-detail-head-actions="">{actions}</div>}
    </div>
  );
}
