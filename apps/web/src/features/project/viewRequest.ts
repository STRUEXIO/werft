import type { ViewFilters } from '@werft/contracts';

/**
 * Request Saved View (Palette, Overview) – separate from `ViewsBar`, so that starter modules load only this
 * small part (0.158, starter package).
 */
const requested = new Map<string, { id: string; filters: ViewFilters }>();
export function requestView(projectId: string, id: string, filters: ViewFilters) {
  requested.set(projectId, { id, filters });
  window.dispatchEvent(new CustomEvent('werft:view', { detail: { projectId, id, filters } }));
}
export function takeRequestedView(projectId: string) {
  const r = requested.get(projectId);
  requested.delete(projectId);
  return r;
}

