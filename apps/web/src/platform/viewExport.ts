import { useEffect, useRef, useSyncExternalStore } from 'react';

/**
 * 0.201.0: „Ansicht exportieren“. Jede Ansicht meldet, wie ihr Export GERADE aussieht (Bereich, Filter, Suche,
 * Sortierung, Spalten) – exportiert wird genau das Sichtbare, nie mehr. Berechnet im Browser aus den angezeigten
 * Daten; seitenweise geladene Ansichten (Tabelle) holen beim Export alle passenden Zeilen nach.
 * Klein gehalten: liegt im Startpaket, das Exportfenster selbst wird getrennt geladen.
 */
export interface ExportColumn {
  label: string;
  /** ungefähre Breite in Zeichen (Excel) */
  width?: number;
  /** Zahlen rechtsbündig (Druck) */
  align?: 'right';
  /** kurze Werte (Nr., Datum) im Druck nicht umbrechen */
  nowrap?: boolean;
}
export interface ExportGroup {
  title?: string;
  rows: string[][];
}
export interface ExportModel {
  /** z. B. „Aufgaben“ */
  title: string;
  /** Kontext für den Kopf: Bereich, Liste, Filter, Sortierung … */
  scope: string[];
  columns: ExportColumn[];
  groups: ExportGroup[];
  /** Dateiname ohne Endung */
  file: string;
}
export type ExportSource = () => ExportModel | Promise<ExportModel>;

let current: { id: number; fn: ExportSource } | null = null;
let seq = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** Ansicht meldet ihren Export an (der zuletzt eingehängte gilt); `null` = gerade nichts zu exportieren */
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

/* ---------- Exportfenster öffnen (von Menü, Knopf oder Befehlspalette) ---------- */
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
