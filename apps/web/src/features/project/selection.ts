import { useEffect, useSyncExternalStore } from 'react';

/**
 * Multiple selection in the list (packet P8). A small memory outside React: each line only asks "Am I
 * selected?" and only re-records when exactly that changes (performance for large lists, measurement report
 * P5). * Ways: Ctrl/➳+Click switches, Switch+Click selects an area, Switch+Arrow extended by keyboard, on the
 * mobile phone "Select" in the line menu (after which each tap switches).
 */
class Selection {
  private ids = new Set<string>();
  private anchor: string | null = null;
  /** Selection mode (cell phone): Tap switches instead of editing */
  mode = false;
  /** Order of visible lines (as indicated, even across sections) */
  order: () => string[] = () => [...document.querySelectorAll<HTMLElement>('main li[data-task-id]')].map((el) => el.dataset.taskId!);
  private listeners = new Set<() => void>();
  private version = 0;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  getVersion = () => this.version;
  has = (id: string) => this.ids.has(id);
  get size() {
    return this.ids.size;
  }
  all(): string[] {
    return [...this.ids];
  }

  toggle(id: string) {
    if (this.ids.has(id)) this.ids.delete(id);
    else this.ids.add(id);
    this.anchor = id;
    this.emit();
  }

  add(...ids: string[]) {
    for (const id of ids) this.ids.add(id);
    this.emit();
  }

  /** Area from the last clicked entry to here (in the visible order) */
  range(id: string) {
    const order = this.order();
    const a = this.anchor ? order.indexOf(this.anchor) : -1;
    const b = order.indexOf(id);
    if (a < 0 || b < 0) return this.toggle(id);
    for (const x of order.slice(Math.min(a, b), Math.max(a, b) + 1)) this.ids.add(x);
    this.emit();
  }

  /** Check 0.111 U02: Enter selection mode explicitly (“Select tasks”) – still without selection */
  enter() {
    if (this.mode) return;
    this.mode = true;
    this.emit();
  }

  /** All displayed lines (visible order) – never hidden */
  selectShown() {
    this.mode = true;
    for (const id of this.order()) if (!id.startsWith('tmp-')) this.ids.add(id);
    this.emit();
  }

  start(id: string) {
    this.mode = true;
    this.ids.add(id);
    this.anchor = id;
    this.emit();
  }

  clear() {
    if (!this.ids.size && !this.mode) return;
    this.ids.clear();
    this.anchor = null;
    this.mode = false;
    this.emit();
  }

  /** Entries that are no longer visible (deleted, completed, moved) fall out of the selection */
  retain(visible: Set<string>) {
    let changed = false;
    for (const id of this.ids) if (!visible.has(id)) (this.ids.delete(id), (changed = true));
    if (changed) this.emit();
  }

  private emit() {
    this.version++;
    this.listeners.forEach((l) => l());
  }
}

export const selection = new Selection();

/** Is this line selected? Only if this one answer is changed will you redraw it. */
export function useSelected(id: string): boolean {
  return useSyncExternalStore(selection.subscribe, () => selection.has(id));
}

/** U02: Selection mode active (even without selection) – lines then show their selection box */
export function useSelectionMode(): boolean {
  return useSyncExternalStore(selection.subscribe, () => selection.mode);
}

/** Number of selected entries (for the selection bar) */
export function useSelectionSize(): number {
  return useSyncExternalStore(selection.subscribe, () => selection.size);
}

/**
 * Esc cancels the selection – in the start package (the selection bar is loaded separately and would not be
 * there on the first esc). capture phase: buttons and lines hold back buttons.
 */
export function useSelectionEscape(size: number, mode = false) {
  useEffect(() => {
    if (!size && !mode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('[role="dialog"], [role="menu"], [data-radix-popper-content-wrapper]')) selection.clear();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [size, mode]);
}
