import { t } from '../i18n/index.js';
import { outbox } from './sync.js';
import { dismiss, toast } from './toast.js';

/**
 * Briefing “Joy of Work” AF11/AF12: Feedback with meaning and undo as a tested counter-operation. * - An action
 * reports what it has done (“date changed: tomorrow”) and offers – only if there is a safe way back – “undo”
 * The same via Ctrl/➳+Z, as long as the note is written. - If the change has not yet been sent, it will be
 * taken back in the starting basket new Change with version checking; fields that someone else has changed in
 * the meantime will stop and the feedback will say so. No blanket recovery of old snapshots. - As long as you
 * wait offline, the text will say that ("will be saved as soon as you are online") - local effect will not be
 * displayed as saved.
 */

/** Result of a return: zero = completely withdrawn; otherwise an explanation (conflict, no longer possible) */
export type Revert = () => Promise<string | null>;

export interface UndoStep {
  /** opId of the original change (for the withdrawal before sending) */
  opId?: string;
  /** Confirmation of the original amendment */
  done: Promise<unknown>;
  revert: Revert;
}

let last: { toastId: number; run: () => void } | null = null;

/** Offline addition: local effect is not yet stored */
export function savedNote(text: string): string {
  return outbox.getStatus().waiting ? `${text} ${t('feedback.offline')}` : text;
}

/** Offer feedback with undoing. Steps without a safe way back not even passed. */
export function offerUndo(text: string, steps: UndoStep[], opts: { ms?: number } = {}): void {
  if (!steps.length) {
    toast(savedNote(text));
    return;
  }
  let used = false;
  const run = () => {
    if (used) return;
    used = true;
    if (last?.toastId === id) last = null;
    void undoSteps(steps);
  };
  const id = toast(savedNote(text), { action: { label: t('common.undo'), run }, ms: opts.ms ?? 8000 });
  last = { toastId: id, run };
  // Approval 0.49 F01: the feedback depends on the result – if the change is rejected (conflict, error), disappears
  // “... changed” including undoing; the error message of the starting basket then explains what applies
  void Promise.allSettled(steps.map((s) => s.done)).then((r) => {
    const failed = r.filter((x) => x.status === 'rejected').length;
    if (used || !failed) return;
    dismiss(id);
    if (last?.toastId === id) last = null;
    // ADR 0170 (W3): individual rejected (e.g. missing status requirement) – no message “everything done”,
    // But honestly, how many apply; undoing remains for the adopted
    if (failed < r.length) {
      const id2 = toast(t('undo.partial', { ok: r.length - failed, n: r.length }), { kind: 'error', action: { label: t('common.undo'), run }, ms: opts.ms ?? 10_000 });
      last = { toastId: id2, run };
    }
  });
  setTimeout(() => {
    if (last?.toastId === id) last = null;
  }, opts.ms ?? 8000);
}

async function undoSteps(steps: UndoStep[]) {

  const notes: string[] = [];
  for (const s of steps) {
    // Not Sent Yet: Just Take Back (Queue Rule)
    if (s.opId && outbox.cancel(s.opId)) continue;
    try {
      await s.done;
    } catch {
      continue; // The original change failed – not to take anything back
    }
    try {
      const note = await s.revert();
      if (note) notes.push(note);
    } catch (err) {
      notes.push(err instanceof Error ? err.message : t('undo.failed'));
    }
  }
  if (notes.length) toast(notes.length === 1 ? notes[0]! : t('undo.partly', { n: notes.length }), { kind: 'error', ms: 10_000 });
}

/** Ctrl/➳+Z: last offer of return – not in text fields (there the browser undo applies) */
function editing(el: Element | null): boolean {
  if (!el) return false;
  const h = el as HTMLElement;
  return h.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT';
}

if (typeof window !== 'undefined') {
  window.addEventListener('keydown', (e) => {
    if (!last || e.key.toLowerCase() !== 'z' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
    if (editing(document.activeElement)) return;
    e.preventDefault();
    const l = last;
    last = null;
    dismiss(l.toastId);
    l.run();
  });
}
