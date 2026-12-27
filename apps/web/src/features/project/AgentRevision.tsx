import type { AgentAction, AgentPanel } from '@werft/contracts';
import { unavailable } from './agentProviders.js';
import { useState } from 'react';
import { t } from '../../i18n/index.js';
import { Button } from '../../ui/ui.js';

interface Props {
  name: string;
  api: boolean;
  codex: boolean;
  mcp?: boolean;
  disabled: boolean;
  submit: (feedback: string) => Promise<boolean>;
}

export function AgentRevision({ name, api, codex, mcp, disabled, submit }: Props) {
  const [feedback, edit] = useState('');
  const [pending, setPending] = useState(false);
  return (
    <details className="rounded-lg border p-3">
      <summary className="cursor-pointer font-medium">{t('agents.changes')}</summary>
      <div className="mt-3 grid gap-3">
        <p>{t('agents.reviseScope', { name })}</p>
        <label className="grid gap-1">
          {t('agents.feedback')}
          <textarea
            rows={3}
            maxLength={2000}
            className="w-full rounded-lg border bg-transparent p-2"
            value={feedback}
            disabled={pending}
            onChange={(event) => edit(event.target.value)}
          />
        </label>
        {disabled && <p role="status">{t('agents.revisionBlocked')}</p>}
        <Button
          type="button"
          variant="primary"
          disabled={disabled || pending || !feedback.trim()}
          onClick={async () => {
            setPending(true);
            try {
              if (await submit(feedback.trim())) edit('');
            } finally {
              setPending(false);
            }
          }}
        >
          {t(api ? 'agents.apiRevision' : mcp ? 'agents.mcpRevision' : codex ? 'agents.codexRevision' : 'agents.mockRevision')}
        </Button>
      </div>
    </details>
  );
}

export function RunRevision({ data, agentId, runId, version, assignmentRevision, requireReview, busy, start }: {
  data: AgentPanel;
  agentId: string;
  runId: string;
  version: number;
  assignmentRevision: string | null;
  requireReview?: true;
  busy: boolean;
  start: (fields: Partial<AgentAction>) => Promise<boolean>;
}) {
  const agent = data.agents.find(a => a.id === agentId);
  if (!agent?.confirmed || !agent.canStart) return null;
  return (
    <AgentRevision
      key={runId}
      name={agent.name}
      api={!!agent.target}
      codex={agent.codex}
      mcp={agent.mcp}
      disabled={busy || unavailable(data, agent)}
      submit={feedback => start({
        agentId, version, assignmentRevision,
        target: agent.target ?? undefined,
        allowCodex: agent.codex,
        allowMcp: agent.mcp,
        revision: { runId, feedback, requireReview },
      })}
    />
  );
}
