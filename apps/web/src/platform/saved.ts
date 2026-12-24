/**
 * Briefing “Joy of Work” AF18: A change is confirmed by the server – views can highlight the stored value
 * briefly (table).Only own changes, never live events of others (no movement by external updates, AF13).
 */
export const SAVED_EVENT = 'werft:saved';
export interface SavedDetail {
  taskId: string;
  /** DTO fields, e.g. `dueDate`, `assigneeIds` */
  fields: string[];
}
export function notifySaved(taskId: string, fields: string[]) {
  window.dispatchEvent(new CustomEvent<SavedDetail>(SAVED_EVENT, { detail: { taskId, fields } }));
}
