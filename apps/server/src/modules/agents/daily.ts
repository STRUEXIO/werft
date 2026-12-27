import { nextAgentStart, type AgentScheduleRule } from '@werft/domain';

// Older assignments only stored an absolute UTC timestamp.
export function dailyUtc(time: string): AgentScheduleRule {
  return { time, timeZone: 'UTC', weekdays: [1, 2, 3, 4, 5, 6, 0] };
}

export function followingStart(schedule: AgentScheduleRule | null, due: Date) {
  return nextAgentStart(schedule ?? dailyUtc(due.toISOString().slice(11, 16)), new Date(Math.max(Date.now(), due.getTime())));
}
