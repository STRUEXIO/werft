import type { AgentAction, AgentAssignment, AgentPanel } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { AgentSchedule } from './AgentSchedule.js';
import { targetLabel } from './agentProviders.js';

type Controls = {
  data: AgentPanel;
  busy: boolean;
  save: (taskId: string, fields: Partial<AgentAction>) => void;
};

export function ScheduleControls({ data, busy, save, row }: Controls & {
  row: AgentAssignment & { taskId: string; version: number; completed: boolean };
}) {
  const agent = data.agents.find(a => a.id === row.agentId);
  if (!agent) return null;
  return (
    <AgentSchedule
      key={row.revision}
      next={row.nextStart}
      schedule={row.schedule}
      skipped={row.skipped}
      busy={busy}
      editable={data.admin}
      canStart={agent.canStart && !row.completed}
      destination={agent.name + ' · ' + (agent.target ? targetLabel(data, agent.target) : agent.device ?? t('agents.ai'))}
      change={(schedule, paused) => save(row.taskId, {
        agentId: agent.id, assignmentRevision: row.revision, version: row.version,
        target: agent.target ?? undefined, allowCodex: agent.codex, allowMcp: agent.mcp,
        ...(schedule ? { schedule, paused } : { dailyAt: null }),
      })}
    />
  );
}

export function AgentSchedules({ openTask, ...controls }: Controls & { openTask: (id: string) => void }) {
  const rows = controls.data.schedules ?? [];
  const agents = new Map(controls.data.agents.map(a => [a.id, a.name]));
  return (
    <details className="min-w-0 rounded-2xl border p-4">
      <summary className="cursor-pointer font-semibold">{t('agents.schedules')} · {rows.length}</summary>
      {!rows.length && <p className="mt-2 text-sm">{t('agents.noSchedules')}</p>}
      {rows.map(row => (
        <div key={row.taskId} className="mt-4 grid min-w-0 gap-1">
          <button type="button" className="break-words text-left font-semibold underline" onClick={() => openTask(row.taskId)}>
            {row.title}
          </button>
          <span className="break-words text-sm">{agents.get(row.agentId)}{row.completed && ' · ' + t('agents.scheduleCompleted')}</span>
          <ScheduleControls {...controls} row={row} />
        </div>
      ))}
    </details>
  );
}
