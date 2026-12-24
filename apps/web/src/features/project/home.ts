import type { ProjectHome } from '@werft/contracts';

/**
 * Entry into a project (lobby, palette, timeline of the lobby): the selected start page (audit F07). `/p/:id`
 * always remains the task view (ADR 0012) – the start page only affects entry points.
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
