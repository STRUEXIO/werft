import { planMidnight, planAddDays, type PlanCandidate, type PlanItem } from '@werft/domain';
import { locale } from '../../i18n/index.js';

export const GRID_HOUR = 64;
export const GRID_STEP = 5;
/** Das Raster folgt verstrichener Zeit: auch 23-/25-Stunden-Tage bleiben eindeutig. */
export function gridTime(day: string, zone: string, y: number): number {
  const begin = planMidnight(day, zone), end = planMidnight(planAddDays(day, 1), zone);
  const minutes = Math.round(y / GRID_HOUR * 60 / GRID_STEP) * GRID_STEP;
  return begin + Math.max(0, Math.min(Math.floor((end - begin - 1) / 60000 / GRID_STEP) * GRID_STEP, minutes)) * 60000;
}
export function plannedTaskIds(items: PlanItem[]): Set<string> {
  return new Set(items.flatMap(i => i.block?.taskId && ['planned', 'performed'].includes(i.block.state) ? [i.block.taskId] : []));
}
export function matchingTasks(tasks: PlanCandidate[], search: string, context: string, planning: string, planned: Set<string>): PlanCandidate[] {
  const words = search.trim().toLocaleLowerCase(locale).split(/\s+/).filter(Boolean);
  return tasks.filter(t => t.active && (!context || t.contextId === context)
    && (planning === 'all' || planned.has(t.id) === (planning === 'planned'))
    && words.every(w => (t.title + ' ' + t.context).toLocaleLowerCase(locale).includes(w)));
}
