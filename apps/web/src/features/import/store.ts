import { useSyncExternalStore } from 'react';

/**
 * 0.63 „Mehrere Aufgaben auf einmal“: Dialog „Aufgaben importieren …“ öffnen – aus dem Projektmenü, dem Listen- und
 * Spaltenmenü, der Befehlspalette und der Rückfrage nach dem Einfügen. Klein und im Startpaket; der Dialog selbst
 * wird erst beim Öffnen geladen.
 */
export interface TaskImportTarget {
  projectId: string;
  listId?: string;
  /** Scope captured from the area sidebar when opening a project-wide import. */
  areaFilter?: string;
  statusId?: string;
  sectionId?: string;
  /** vorbelegter Text (aus dem Aufgabenfeld) */
  text?: string;
  /** ADR 0273: KaBa-Projektpaket (abgelegt oder gewählt) – öffnet den Reiter „KaBa-Board“ mit dieser Datei */
  kabaFile?: File;
}

/** ADR 0273: KaBa-Projektpaket erkennen – ZIP, dessen erste Einträge manifest.json und board.json sind */
export async function isKabaPackage(f: File): Promise<boolean> {
  if (!/\.zip$/i.test(f.name) && f.type !== 'application/zip') return false;
  const head = new TextDecoder('latin1').decode(await f.slice(0, 64 * 1024).arrayBuffer());
  return head.startsWith('PK') && head.includes('manifest.json') && head.includes('board.json') && head.includes('kaba-project-export');
}

let current: TaskImportTarget | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function openTaskImport(target: TaskImportTarget) {
  current = target;
  emit();
}

export function closeTaskImport() {
  current = null;
  emit();
}

export function useTaskImport(): TaskImportTarget | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
  );
}

/** Mehrere Aufgaben im Text? Billige Prüfung beim Einfügen – das Zerlegen lädt erst die Rückfrage */
export const maybeSeveral = (text: string) => text.includes('\t') || text.split(/\r?\n/).filter((l) => l.trim()).length >= 2;
