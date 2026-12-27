import { chatProvider, chatConsent } from './chatProvider.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import type { ConversationDto, GroupAgentDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, ApiError, newUuid } from '../../platform/api.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Field, Select } from '../../ui/ui.js';
import { change } from './actions.js';

export function GroupAgentQuestion({ conversation: c, userId }: { conversation: ConversationDto; userId: string }) {
  const { data = [], isError } = useQuery({
    enabled: q => !(q.state.error instanceof ApiError && [403, 404].includes(q.state.error.status)),
    queryKey: ['messenger', userId, c.workspaceId, c.id, 'agents', c.version],
    queryFn: () => api.get<GroupAgentDto[]>('/api/messenger/' + c.id + '/agents'),
    gcTime: 0, retry: false, refetchInterval: 15000,
  });
  const [selected, select] = useState('');
  const [text, write] = useState('');
  const [busy, setBusy] = useState(false);
  const agent = data.find(a => a.id === selected);
  const invalid = /@(KI|AI)\b|<@/i.test(text);
  const disabled = busy || isError || !agent?.online || agent.remaining === 0 || !text.trim() || invalid;
  if (!selected && (!data.length || isError)) return null;
  return <>
    <button type="button" className="flex items-center gap-1 py-1 text-xs font-medium text-accent" onClick={() => select(data.find(a => a.online && a.remaining !== 0)?.id ?? data[0]!.id)}>
      <Sparkles className="size-4" />{t('agents.groupAsk')}
    </button>
    {selected && <Sheet open title={t('agents.groupAsk')} onClose={() => { if (!busy) select(''); }}>
      <form className="grid gap-4 text-sm" onSubmit={async e => {
        e.preventDefault();
        if (disabled || !agent) return;
        setBusy(true);
        try {
          await change('/' + c.id + '/messages', 'POST', { id: newUuid(), body: text.trim(),
            agent: { id: agent.id, groupVersion: c.version, ...chatConsent(agent.provider) } }, c.id);
          write('');
          select('');
        } catch { /* The messenger outbox reports errors. */ }
        finally { setBusy(false); }
      }}>
        <Field label={t('agents.groupAgent')}>
          <Select value={selected} disabled={busy} onChange={e => select(e.target.value)}>
            {!agent && <option value={selected} disabled>{t('agents.offline')}</option>}
            {data.map(a => <option key={a.id} value={a.id}>{a.name} · {a.project}</option>)}
          </Select>
        </Field>
        {agent && <p>{agent.role} · {!agent.online || isError ? t('agents.offline') : agent.remaining === null ? t('agents.ai') : t('agents.chatLeft', { n: agent.remaining })}</p>}
        <p className="break-words">{t('agents.groupScope', { name: c.name, provider: chatProvider(agent?.provider) })}{agent?.provider && ' ' + t('agents.useApi')}</p>
        <Field label={t('agents.groupQuestion')}>
          <textarea className="w-full rounded-lg border bg-transparent p-3" rows={4} maxLength={1000} disabled={busy} value={text} onChange={e => write(e.target.value)} />
        </Field>
        {invalid && <p role="alert">{t('agents.groupMention')}</p>}
        <Button type="submit" disabled={disabled}>{t('agents.groupSend', { name: agent?.name ?? '' })}</Button>
      </form>
    </Sheet>}
  </>;
}
