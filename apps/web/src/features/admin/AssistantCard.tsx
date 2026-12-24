import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AdminUserDto, AiConfigDto, AssistantSettingsDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { keys, queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Button, Card, Input, Notice } from '../../ui/ui.js';

const KEY = ['admin', 'assistant'] as const;

/** ADR 0319: the AI assistant in the chat – off, for everyone, or only for chosen people (separate from the other AI functions) */
export function AssistantCard() {
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<AssistantSettingsDto>('/api/admin/assistant') });
  const ai = useQuery({ queryKey: ['admin', 'integrations', 'ai'], queryFn: () => api.get<AiConfigDto>('/api/admin/integrations/ai') });
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  if (!q.data) return null;
  const d = q.data;
  async function save(mode: AssistantSettingsDto['mode'], userIds: string[], chat = !!d.chat, comments = !!d.comments, journal = !!d.journal, talk = !!d.talk) {
    setBusy(true);
    try {
      queryClient.setQueryData(KEY, await api.put<AssistantSettingsDto>('/api/admin/assistant', { opId: newOpId(), mode, userIds, chat, comments, journal, talk }));
      void queryClient.invalidateQueries({ queryKey: keys.me });
    } catch (x) {
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card>
      <div className="space-y-3" data-assistant-settings={d.mode}>
        <h2 className="text-lg font-semibold">{t('assistantAdm.title')}</h2>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('assistantAdm.intro')}</p>
        {ai.data && !ai.data.configured && <Notice>{t('assistantAdm.noAi')}</Notice>}
        <fieldset className="space-y-2" disabled={busy}>
          <legend className="sr-only">{t('assistantAdm.title')}</legend>
          {(['off', 'all', 'people'] as const).map((m) => (
            <label key={m} className="flex items-start gap-2 text-sm">
              <input type="radio" name="assistant-mode" className="mt-1" checked={d.mode === m} onChange={() => void save(m, d.userIds)} data-assistant-mode={m} />
              <span>{t(`assistantAdm.mode.${m}`)}</span>
            </label>
          ))}
        </fieldset>
        {d.mode === 'people' && (
          <div className="space-y-2" data-assistant-people="">
            {d.people.length === 0 && <p className="text-sm text-zinc-500">{t('assistantAdm.nobody')}</p>}
            <ul className="space-y-1">
              {d.people.map((p) => (
                <li key={p.id} className="flex items-center gap-2 text-sm">
                  <span className="min-w-0 flex-1 truncate">
                    {p.name} <span className="text-zinc-500">{p.email}</span>
                  </span>
                  <Button variant="ghost" disabled={busy} onClick={() => void save('people', d.userIds.filter((x) => x !== p.id))}>
                    {t('assistantAdm.remove')}
                  </Button>
                </li>
              ))}
            </ul>
            {adding ? <PersonPicker exclude={d.userIds} onPick={(id) => (setAdding(false), void save('people', [...d.userIds, id]))} onCancel={() => setAdding(false)} /> : <Button onClick={() => setAdding(true)} data-assistant-add="">{t('assistantAdm.add')}</Button>}
          </div>
        )}
        {/* ADR 0323: „@KI“ in group and direct chats */}
        <label className={`flex items-start gap-2 rounded-lg border border-zinc-200 p-3 text-sm dark:border-zinc-800 ${d.mode === 'off' ? 'opacity-60' : ''}`}>
          <input type="checkbox" className="mt-1" disabled={busy || d.mode === 'off'} checked={d.mode !== 'off' && !!d.chat} onChange={(e) => void save(d.mode, d.userIds, e.target.checked)} data-assistant-chat="" />
          <span>
            <span className="block font-medium">{t('assistantAdm.chat')}</span>
            <span className="block text-xs text-zinc-500">{t('assistantAdm.chatHint')}</span>
          </span>
        </label>
        <label className={`flex items-start gap-2 rounded-lg border border-zinc-200 p-3 text-sm dark:border-zinc-800 ${d.mode === 'off' ? 'opacity-60' : ''}`}>
          <input type="checkbox" className="mt-1" disabled={busy || d.mode === 'off'} checked={d.mode !== 'off' && !!d.comments} onChange={(e) => void save(d.mode, d.userIds, !!d.chat, e.target.checked)} data-assistant-comments="" />
          <span>
            <span className="block font-medium">{t('assistantAdm.comments')}</span>
            <span className="block text-xs text-zinc-500">{t('assistantAdm.commentsHint')}</span>
          </span>
        </label>
        <label className={`flex items-start gap-2 rounded-lg border border-zinc-200 p-3 text-sm dark:border-zinc-800 ${d.mode === 'off' ? 'opacity-60' : ''}`}>
          <input type="checkbox" className="mt-1" disabled={busy || d.mode === 'off'} checked={d.mode !== 'off' && !!d.talk} onChange={(e) => void save(d.mode, d.userIds, !!d.chat, !!d.comments, !!d.journal, e.target.checked)} data-assistant-talk="" />
          <span>
            <span className="block font-medium">{t('assistantAdm.talk')}</span>
            <span className="block text-xs text-zinc-500">{t('assistantAdm.talkHint')}</span>
          </span>
        </label>
        {/* ADR 0326: projects may keep an AI journal – independent of who may use the assistant */}
        <label className="flex items-start gap-2 rounded-lg border border-zinc-200 p-3 text-sm dark:border-zinc-800">
          <input type="checkbox" className="mt-1" disabled={busy} checked={!!d.journal} onChange={(e) => void save(d.mode, d.userIds, !!d.chat, !!d.comments, e.target.checked)} data-assistant-journal="" />
          <span>
            <span className="block font-medium">{t('assistantAdm.journal')}</span>
            <span className="block text-xs text-zinc-500">{t('assistantAdm.journalHint')}</span>
          </span>
        </label>
        <p className="text-xs text-zinc-500">{t('assistantAdm.privacy')}</p>
      </div>
    </Card>
  );
}

function PersonPicker({ exclude, onPick, onCancel }: { exclude: string[]; onPick: (id: string) => void; onCancel: () => void }) {
  const users = useQuery({ queryKey: ['admin', 'users'], queryFn: () => api.get<{ items: AdminUserDto[] }>('/api/admin/users') });
  const [s, setS] = useState('');
  const list = (users.data?.items ?? []).filter((u) => !exclude.includes(u.id) && `${u.name} ${u.email}`.toLowerCase().includes(s.toLowerCase())).slice(0, 8);
  return (
    <div className="space-y-2 rounded-lg border border-zinc-200 p-2 dark:border-zinc-800">
      <Input autoFocus value={s} onChange={(e) => setS(e.target.value)} placeholder={t('assistantAdm.search')} aria-label={t('assistantAdm.search')} data-assistant-search="" />
      <ul className="space-y-1">
        {list.map((u) => (
          <li key={u.id}>
            <button type="button" className="min-h-11 w-full rounded-md px-2 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800" onClick={() => onPick(u.id)}>
              {u.name} <span className="text-zinc-500">{u.email}</span>
            </button>
          </li>
        ))}
      </ul>
      <Button variant="ghost" onClick={onCancel}>
        {t('common.cancel')}
      </Button>
    </div>
  );
}
