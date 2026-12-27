import { targetLabel, unavailable } from './agentProviders.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { TaskDto, AgentPanel } from '@werft/contracts';
import { api, newOpId } from '../../platform/api.js';
import { useMe } from '../../platform/queries.js';
import { outbox } from '../../platform/sync.js';
import { useRights } from '../../platform/rights.js';
import { t } from '../../i18n/index.js';
import { AgentChoice } from './AgentChoice.js';

export function useAgentAssignment(task: Pick<TaskDto, 'id'>) {
  const rights = useRights();
  const enabled = !!useMe().data?.agents && rights.edit && !rights.guest && !task.id.startsWith('tmp-');
  const url = '/api/tasks/' + task.id + '/agents';
  const result = useQuery({ enabled, queryKey: ['agents', task.id], queryFn: () => api.get<AgentPanel | null>(url), retry: false });
  const data = enabled && !result.isError ? result.data : null;
  return { data, url, refresh: result.refetch, selected: data?.agents.find((a) => a.id === data.assignment?.agentId) };
}

export function AgentPicker({ task, query }: { task: TaskDto; query: string }) {
  const { data, url, refresh, selected } = useAgentAssignment(task);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  if (!data?.enabled) return null;
  const locked = data.runs.some((run) => ['queued', 'running', 'review', 'waiting'].includes(run.state));
  const revision = data.assignment?.revision ?? null;
  async function choose(agentId: string) {
    const agent = data?.agents.find((a) => a.id === agentId);
    if (!agent) return;
    const opId = newOpId();
    const action = agentId === selected?.id ? 'unassign' : 'assign';
    setBusy(true);
    setError(false);
    try {
      await outbox.enqueue({
        opId,
        projectId: task.projectId,
        kind: 'agent.' + action,
        url,
        method: 'POST',
        body: {
          opId,
          action,
          agentId,
          version: task.version,
          assignmentRevision: revision,
          ...(action === 'assign' ? { ruleRevision: agent.ruleRevision, startOnAssign: agent.startOnAssign } : {}),
          ...(action === 'assign' && agent.startOnAssign ? { target: agent.target ?? undefined, allowMcp: agent.mcp, allowCodex: agent.codex } : {}),
        },
      });
    } catch {
      setError(true);
    } finally {
      await refresh();
      setBusy(false);
    }
  }
  return (
    <>
      <AgentChoice
        automaticLabel={(a) => (a.target ? targetLabel(data, a.target) : a.codex ? 'Codex' : a.mcp ? 'MCP' : 'Runner')}
        unavailable={(a) => unavailable(data, a)}
        agents={data.agents}
        selected={selected?.id}
        query={query}
        locked={locked}
        busy={busy}
        choose={choose}
      />
      {error && <p role="alert">{t('agents.error')}</p>}
    </>
  );
}
