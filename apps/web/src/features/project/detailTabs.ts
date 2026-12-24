/** Shareable tasks; do not drag editor or detail modules into the start package. */
export const TASK_DETAIL_TABS = ['uebersicht', 'details', 'kommentare', 'verlauf', 'gestaltung'] as const;
export type TaskDetailTab = (typeof TASK_DETAIL_TABS)[number];
