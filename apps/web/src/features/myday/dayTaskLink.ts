import type { TaskDetailTab } from '../project/detailTabs.js';

/** Address of a task in My Day (0.204.0): `/heute?projekt=…&aufgabe=…[&aufgabenbereich=…]` */
export const dayTaskSearch = (projectId: string, taskId: string, tab?: TaskDetailTab | null) => ({
  projekt: projectId,
  aufgabe: taskId,
  ...(tab && tab !== 'uebersicht' ? { aufgabenbereich: tab } : {}),
});

/** 0.205.0 (ADR 0212): Decision or file directly in My day */
export const dayDecisionSearch = (projectId: string, decisionId: string) => ({ projekt: projectId, entscheidung: decisionId });
export const dayFileSearch = (projectId: string, fileId: string) => ({ projekt: projectId, datei: fileId });

/** What's Open in My Day Right Now */
export type DayOpen = { projectId: string; kind: 'task'; id: string; tab: TaskDetailTab } | { projectId: string; kind: 'decision' | 'file'; id: string };
