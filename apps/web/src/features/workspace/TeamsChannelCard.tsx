import '../../i18n/deLazy.js';
import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { WebhookGroup, WorkspaceTeamsDto } from '@werft/contracts';
import { t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Button, Card, Input } from '../../ui/ui.js';

const GROUPS: WebhookGroup[] = ['tasks', 'events', 'approvals'];

/** F10 (ADR 0291): one Teams channel for all projects of the workspace */
export function TeamsChannelCard({ workspaceId }: { workspaceId: string }) {
  const key = ['teams-channel', workspaceId];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<WorkspaceTeamsDto>(`/api/workspaces/${workspaceId}/teams-channel`) });
  const [url, setUrl] = useState('');
  const [groups, setGroups] = useState<WebhookGroup[] | null>(null);
  const [busy, setBusy] = useState(false);
  const d = q.data;
  if (!d) return null;
  const chosen = groups ?? d.groups;
  async function send(body: Record<string, unknown>, ok: string) {
    setBusy(true);
    try {
      queryClient.setQueryData(key, await api.put<WorkspaceTeamsDto>(`/api/workspaces/${workspaceId}/teams-channel`, { opId: newOpId(), groups: chosen, ...body }));
      setUrl('');
      setGroups(null);
      toast(ok);
    } catch (x) {
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  function save(e: FormEvent) {
    e.preventDefault();
    void send(url.trim() ? { url: url.trim() } : {}, t('teamsWs.saved'));
  }
  return (
    <Card>
      <form className="space-y-3" onSubmit={save} data-teams-channel={d.host ? 'on' : 'off'}>
        <h2 className="text-lg font-semibold">{t('teamsWs.title')}</h2>
        <p className="text-sm text-zinc-500">{t('teamsWs.intro')}</p>
        {d.host && <p className="text-sm" data-teams-channel-state="">{t('teamsWs.state', { host: d.host, n: d.projects, paused: d.paused })}</p>}
        <ul className="list-disc space-y-1 pl-6 text-xs text-zinc-600 dark:text-zinc-300">
          <li>{t('teamsWs.howTeams')}</li>
          <li>{t('teamsWs.howGchat')}</li>
          <li>{t('teamsWs.howSlack')}</li>
        </ul>
        <Input type="url" value={url} onChange={(e) => setUrl(e.target.value)} required={!d.host} placeholder={d.host ? t('teamsWs.keep') : 'https://…'} aria-label={t('teamsWs.url')} data-teams-channel-url="" />
        <fieldset className="flex flex-wrap gap-x-4 gap-y-1">
          <legend className="mb-1 text-sm font-medium">{t('hooks.groups')}</legend>
          {GROUPS.map((g) => (
            <label key={g} className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" className="size-4" checked={chosen.includes(g)} onChange={(e) => setGroups(e.target.checked ? [...chosen, g] : chosen.filter((x) => x !== g))} />
              {t(`hooks.group.${g}` as MessageKey)}
            </label>
          ))}
        </fieldset>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" busy={busy} disabled={!chosen.length}>{t(d.host ? 'teamsWs.save' : 'teamsWs.connect')}</Button>
          {d.host && <Button busy={busy} onClick={() => void send({ off: true }, t('teamsWs.offDone'))}>{t('teamsWs.off')}</Button>}
        </div>
        <p className="text-xs text-zinc-500">{t('teamsWs.hint')}</p>
      </form>
    </Card>
  );
}
