import { chatProvider, chatConsent } from './chatProvider.js';
import { AgentChatTask } from './AgentChatTask.js';
import { useQuery } from '@tanstack/react-query';
import { useLayoutEffect, useRef, useState } from 'react';
import type { AgentChatDto } from '@werft/contracts';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { t } from '../../i18n/index.js';
import { Button } from '../../ui/ui.js';
import { Avatar } from '../project/AgentOverview.js';
import { AgentMarkdown } from '../project/AgentMarkdown.js';

export function useAgentChat(userId: string, projectId?: string, agentId?: string) {
  return useQuery({
    queryKey: ['agent-chat', userId, projectId, agentId],
    enabled: q => !!projectId && !(q.state.error instanceof ApiError && [403, 404].includes(q.state.error.status)),
    queryFn: () => api.get<AgentChatDto>('/api/projects/' + projectId + '/agents/chat' + (agentId ? '?agentId=' + agentId : '')),
    gcTime: 0, retry: false,
    refetchInterval: q => q.state.data?.messages.some(m => m.state === 'running' || m.state === 'queued') ? 2000 : 15000,
  });
}

export function AgentChat({ userId, projectId, agentId }: { userId: string; projectId: string; agentId: string }) {
  const q = useAgentChat(userId, projectId, agentId);
  const [text, edit] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const agent = q.data?.agents[0];
  const provider = agent?.provider;
  const messages = q.data?.messages ?? [];
  const last = messages.at(-1);
  const pending = last?.state === 'queued' || last?.state === 'running';
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [last?.id, last?.state]);
  if (q.isError || !agent) return <p className="p-4">{t(q.isLoading ? 'common.loading' : 'agents.error')}</p>;
  const disabled = busy || pending || !agent.online || agent.remaining === 0;
  async function send(clear = false) {
    if (busy || (clear ? !window.confirm(t('agents.chatConfirm')) : disabled || !text.trim())) return;
    setBusy(true);
    fail(false);
    try {
      await api.post('/api/projects/' + projectId + '/agents/chat', {
        opId: newOpId(), agentId, ...(clear ? { clear: true } : { text: text.trim(), ...chatConsent(provider) }),
      });
      edit('');
    } catch { fail(true); }
    finally { await q.refetch(); setBusy(false); }
  }
  return (
    <div data-agent-chat="" className="flex min-h-0 flex-1 flex-col text-sm">
      <header className="flex items-center gap-2 border-b p-3">
        <Avatar icon={agent.icon} />
        <div className="min-w-0 flex-1">
          <h3 className="truncate font-semibold">{agent.name} · {agent.role || t('agents.ai')}</h3>
          <p className="truncate text-xs">{q.data?.project}</p>
        </div>
        {!!messages.length && <Button variant="ghost" disabled={busy} onClick={() => void send(true)}>{t('agents.chatClear')}</Button>}
      </header>
      <div ref={scroller} role="log" className="min-h-0 flex-1 space-y-4 overflow-auto p-4 [overflow-wrap:anywhere]">
        <p className="text-xs opacity-80">{t('agents.chatScope', { name: agent.name })}</p>
        {messages.map(m => (
          <div key={m.id} className="grid gap-2">
            <p className="max-w-[90%] justify-self-end whitespace-pre-wrap rounded-xl bg-accent px-3 py-2 text-on-accent">{m.question}</p>
            <div className="min-w-0">
              <strong>{agent.name}</strong>
              {m.answer ? <><AgentMarkdown body={m.answer} /><AgentChatTask projectId={projectId} agent={agent} message={m} refresh={() => void q.refetch()} /></> :
                <p role="status">{t(m.state === 'failed' ? 'agents.chatFailed' : 'agents.chatThinking')}</p>}
            </div>
          </div>
        ))}
      </div>
      <form className="grid gap-2 border-t p-3" onSubmit={e => { e.preventDefault(); void send(); }}>
        {error && <p role="alert">{t('agents.error')}</p>}
        <label className="text-xs" htmlFor="agent-message">{t('agents.chatCost', { provider: chatProvider(provider) })}{provider && ' ' + t('agents.useApi')}</label>
        <textarea id="agent-message" className="min-w-0 rounded-lg border bg-transparent p-2" rows={2}
          value={text} disabled={busy} maxLength={1000} placeholder={t('agents.chatTo', { name: agent.name })}
          onChange={e => edit(e.target.value)} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs">{!agent.online ? t('agents.offline') : agent.remaining === null ? t('agents.online') : t('agents.chatLeft', { n: agent.remaining })}</span>
          <Button type="submit" variant="primary" disabled={disabled || !text.trim()}>{t('agents.chatSend')}</Button>
        </div>
      </form>
    </div>
  );
}
