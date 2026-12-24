import type { TaskDetailTab } from '../project/detailTabs.js';

/** Adresse einer Aufgabe in Mein Tag (0.204.0): `/heute?projekt=…&aufgabe=…[&aufgabenbereich=…]` */
export const dayTaskSearch = (projectId: string, taskId: string, tab?: TaskDetailTab | null) => ({
  projekt: projectId,
  aufgabe: taskId,
  ...(tab && tab !== 'uebersicht' ? { aufgabenbereich: tab } : {}),
});

/** 0.205.0 (ADR 0212): Entscheidung bzw. Datei direkt in Mein Tag */
export const dayDecisionSearch = (projectId: string, decisionId: string) => ({ projekt: projectId, entscheidung: decisionId });
export const dayFileSearch = (projectId: string, fileId: string) => ({ projekt: projectId, datei: fileId });

/** Was in Mein Tag gerade geöffnet ist */
export type DayOpen = { projectId: string; kind: 'task'; id: string; tab: TaskDetailTab } | { projectId: string; kind: 'decision' | 'file'; id: string };
