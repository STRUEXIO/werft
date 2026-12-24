import { queryClient } from '../../platform/queries.js';

/** Continuous input: “1:30” (h:mm), “1.5” (hours) or “45 min” → minutes; otherwise zero */
export function parseDuration(raw: string): number | null {
  const s = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!s) return null;
  let m: RegExpMatchArray | null;
  if ((m = s.match(/^(\d{1,2}):(\d{2})$/))) return Number(m[1]) * 60 + Number(m[2]);
  if ((m = s.match(/^(\d{1,4}) ?(m|min|minuten|mins?|minutes?)$/))) return Number(m[1]);
  if ((m = s.match(/^(\d{1,2}(?:[.,]\d{1,2})?) ?(h|std|stunden|hrs?|hours?)?$/))) return Math.round(Number(m[1]!.replace(',', '.')) * 60);
  return null;
}

export const formatMinutes = (min: number) => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')} h`;
export const timeKey = (pid: string, ...rest: unknown[]) => ['p', pid, 'time', ...rest];
export const reloadTime = (pid: string) => void queryClient.invalidateQueries({ queryKey: timeKey(pid) });
