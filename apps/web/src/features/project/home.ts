import type { ProjectHome } from '@werft/contracts';

/**
 * Einstieg in ein Projekt (Lobby, Palette, Zeitachse der Lobby): die gewählte Startseite (Audit F07). `/p/:id` bleibt
 * immer die Aufgabenansicht (ADR 0012) – die Startseite wirkt nur auf Einstiege.
 */
export const HOME_ROUTES = {
  tasks: '/p/$projectId',
  journal: '/p/$projectId/journal',
  overview: '/p/$projectId/uebersicht',
  files: '/p/$projectId/dateien',
  docs: '/p/$projectId/notizen',
  talk: '/p/$projectId/gespraeche',
  intake: '/p/$projectId/eingang',
  approvals: '/p/$projectId/freigaben',
  events: '/p/$projectId/termine',
  people: '/p/$projectId/personen',
  budget: '/p/$projectId/budget',
  resources: '/p/$projectId/einsaetze',
  goals: '/p/$projectId/ziele',
  time: '/p/$projectId/zeit',
  polls: '/p/$projectId/abstimmungen',
  plans: '/p/$projectId/plaene',
} as const satisfies Record<ProjectHome, string>;

export const homeRoute = (p: { home: ProjectHome }) => HOME_ROUTES[p.home] ?? HOME_ROUTES.tasks;
