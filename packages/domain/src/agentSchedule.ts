import { addDays, utcToZoned, weekday, zonedToUtc } from './dates.js';

export interface AgentScheduleRule {
  time: string;
  timeZone: string;
  weekdays: number[];
}

export function nextAgentStart(rule: AgentScheduleRule, now = new Date()): Date {
  const { timeZone, time, weekdays } = rule;
  const today = utcToZoned(now, timeZone).day;
  // Include a second week in case the sole selected time falls in a DST gap.
  for (let offset = 0; offset <= 14; offset++) {
    const day = addDays(today, offset);
    if (!weekdays.includes(weekday(day))) continue;
    const slot = zonedToUtc(day, time, timeZone);
    if (slot.kind === 'gap') continue;
    const at = slot.kind === 'ambiguous' ? slot.earlier : slot.at;
    if (at > now) return at;
  }
  throw new RangeError('No valid agent schedule slot');
}
