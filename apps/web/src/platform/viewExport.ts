import { useEffect, useRef, useSyncExternalStore } from 'react';

/**
 * 0.201.0: “Export view” Each view reports how its export currently Looks (range, filter, search, sorting,
 * columns) - exports exactly what is visible, never again. Calculated in the browser from the displayed data;
 * page-by-page loaded views (table) fetch all suitable lines when exporting.
 */
export interface ExportColumn {
  label: string;
  /** Approximate width in characters (Excel) */
  width?: number;
  /** Numbers right aligned (printing) */
  align?: 'right';
  /** short values (No., date) in the print do not break */
  nowrap?: boolean;
}
export interface ExportGroup {
  title?: string;
  rows: string[][];
}
export interface ExportModel {
  /** For example, ‘tasks’ */
  title: string;
  /** Context for the head: area, list, filter, sorting... */
  scope: string[];
  columns: ExportColumn[];
  groups: ExportGroup[];
  /** File name without extension */
  file: string;
}
export type ExportSource = () => ExportModel | Promise<ExportModel>;

let current: { id: number; fn: ExportSource } | null = null;
let seq = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** View declares its export (the last one applies); `null` = just nothing to export */
export function useExportSource(fn: ExportSource | null) {
  const ref = useRef(fn);
  ref.current = fn;
  const on = fn !== null;
  useEffect(() => {
    if (!on) return;
    const id = ++seq;
    current = { id, fn: () => ref.current!() };
    emit();
    return () => {
      if (current?.id === id) {
        current = null;
        emit();
      }
    };
  }, [on]);
}

export const exportSource = () => current?.fn ?? null;
export function useHasExport(): boolean {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => current !== null,
  );
}

/* ---------- Open export window (from menu, button or command palette) ---------- */
let open = false;
const openListeners = new Set<() => void>();
export function openViewExport(v = true) {
  open = v;
  openListeners.forEach((l) => l());
}
export function useViewExportOpen(): boolean {
  return useSyncExternalStore(
    (l) => (openListeners.add(l), () => void openListeners.delete(l)),
    () => open,
  );
}
