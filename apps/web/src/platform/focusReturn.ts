/**
 * 0.160 (ADR 0166, Briefing “Liquid Surface” F05): Focus returns to the shutter after closing a window – even
 * if the shutter did not receive focus (lines with drag, safari) or was redrawn when clicking.
 */
const FOCUSABLE = 'button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])';
let last: { el: HTMLElement; taskId: string | null } | null = null;

function note(target: EventTarget | null) {
  const el = (target as HTMLElement | null)?.closest?.<HTMLElement>(FOCUSABLE);
  if (!el) return;
  last = { el, taskId: el.closest<HTMLElement>('[data-task-id]')?.dataset.taskId ?? null };
}

if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', (e) => note(e.target), true);
  document.addEventListener('focusin', (e) => note(e.target), true);
}

/** Notice the trigger when opening */
export function captureTrigger() {
  return last;
}

/** Return focus; `false` when there is no longer a meaningful goal (then Radix decides) */
export function returnFocus(trigger: ReturnType<typeof captureTrigger>): boolean {
  if (!trigger) return false;
  let el: HTMLElement | null = trigger.el.isConnected ? trigger.el : null;
  if (!el && trigger.taskId) {
    const row = document.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(trigger.taskId)}"]`);
    el = row?.querySelector<HTMLElement>('[data-task-title]') ?? row?.querySelector<HTMLElement>(FOCUSABLE) ?? null;
  }
  if (!el || el.closest('[inert]')) return false;
  el.focus({ preventScroll: true });
  return document.activeElement === el;
}
