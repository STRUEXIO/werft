import { useSyncExternalStore } from 'react';

/** Short notes at the bottom of the screen, optional with action (e.g. "Undo"). */
export interface Toast {
  id: number;
  text: string;
  /** `success`: quiet special feedback (AF13, e.g. milestone reached) */
  kind: 'info' | 'error' | 'success';
  action?: { label: string; run: () => void };
}

let toasts: Toast[] = [];
/** For tests: current indications */
export const currentToasts = (): readonly Toast[] => toasts;
let next = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function toast(text: string, opts: { kind?: Toast['kind']; action?: Toast['action']; ms?: number } = {}): number {
  const id = next++;
  toasts = [...toasts.slice(-2), { id, text, kind: opts.kind ?? 'info', action: opts.action }];
  emit();
  timers.set(id, setTimeout(() => dismiss(id), opts.ms ?? (opts.action ? 7000 : 4000)));
  return id;
}

const timers = new Map<number, ReturnType<typeof setTimeout>>();

/** AF13: Clues don’t disappear while working with them (pointer on them, focus on them) */
export function hold(id: number) {
  clearTimeout(timers.get(id));
  timers.delete(id);
}

export function release(id: number, ms = 3000) {
  if (!toasts.some((x) => x.id === id)) return;
  clearTimeout(timers.get(id));
  timers.set(id, setTimeout(() => dismiss(id), ms));
}

export function dismiss(id: number) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  const before = toasts.length;
  toasts = toasts.filter((t) => t.id !== id);
  if (toasts.length !== before) emit();
}

export function useToasts(): Toast[] {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => toasts,
  );
}

/** Confirm a visible result without adding a toast or moving focus. */
export function announce(text: string): void {
  if (typeof document === 'undefined') return;
  const region = document.querySelector('[data-announcement]');
  if (!region) return;
  const message = document.createTextNode(text);
  region.replaceChildren(message);
  setTimeout(() => message.remove(), 5000);
}
