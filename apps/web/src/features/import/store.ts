import { useSyncExternalStore } from 'react';

/**
 * 0.63 “Several tasks at once”: Open the “Import tasks...” dialog from the project menu, the list and column
 * menu, the command palette and the request for insertion. Small and in the start package; the dialog itself is
 * loaded only when it is opened.
 */
export interface TaskImportTarget {
  projectId: string;
  listId?: string;
  /** Scope captured from the area sidebar when opening a project-wide import. */
  areaFilter?: string;
  statusId?: string;
  sectionId?: string;
  /** Pre-assigned text (from the task field) */
  text?: string;
  /** ADR 0273: KaBa project package (filed or selected) – opens the tab “KaBa board” with this file */
  kabaFile?: File;
}

/** ADR 0273: Recognize KaBa project package – ZIP, whose first entries are manifest.json and board.json */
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

/** Multiple tasks in the text? Cheap check when inserting – disassembly first loads the query */
export const maybeSeveral = (text: string) => text.includes('\t') || text.split(/\r?\n/).filter((l) => l.trim()).length >= 2;
