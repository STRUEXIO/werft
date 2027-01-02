import type { CapacityPersonDto } from '@werft/contracts';

export function compareWeeks(days: CapacityPersonDto['days'], minutes: number) {
  if (!Number.isInteger(minutes) || minutes <= 0 || minutes > 10080) return [];
  return days.filter((_, i) => i % 7 === 0).map(({ day }, i) => {
    const week = days.slice(i * 7, i * 7 + 7);
    const known = week.length === 7 && week.every(d => d.available !== null);
    const planned = week.reduce((sum, d) => sum + d.planned, 0);
    const available = week.reduce((sum, d) => sum + (d.available ?? 0), 0);
    return { day, planned, remaining: known ? available - planned - minutes : null,
      conflict: week.some(d => d.available !== null && d.planned > d.available) };
  });
}
