import '../../i18n/deLazy.js';
import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Copy } from 'lucide-react';
import type { WebhookCreatedDto, WebhookDto, WebhookFormat, WebhookGroup } from '@werft/contracts';
import { formatWhen, t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input, Notice } from '../../ui/ui.js';
import { copyText } from '../../platform/clipboard.js';
import { JiraImport, useJiraStatus } from '../jira/JiraImport.js';

/** Values mirrored (no maturity imports from contracts in lazy parts, ADR 0076) */
const GROUPS: WebhookGroup[] = ['tasks', 'files', 'pages', 'events', 'intake', 'approvals'];
/** F10 (ADR 0290): what a Teams channel can receive */
const TEAMS: WebhookGroup[] = ['tasks', 'events', 'approvals'];
function DeliveryStatus({ hook }: { hook: WebhookDto }) {
  const latest = hook.deliveries[0];
  const failed = latest && !latest.ok;
  const blocked = hook.blockedBy || (hook.state === 'paused' ? 'emergency' : null);
  const advice = blocked === 'policy' ? 'hooks.help.policy'
    : blocked ? 'hooks.help.lock'
    : hook.state === 'stopped' ? 'hooks.help.stopped'
    : failed && (latest.status === 401 || latest.status === 403) ? 'hooks.help.auth'
    : failed && (latest.status === 404 || latest.status === 410) ? 'hooks.help.address'
    : failed && latest.status === 429 ? 'hooks.help.limit'
    : failed ? 'hooks.help.check'
    : hook.state === 'failing' ? 'hooks.help.retry' : null;
  return (
    <div className="space-y-1 text-xs text-zinc-600 dark:text-zinc-300" data-hook-status="">
      <p>{hook.lastDeliveryAt ? t('hooks.last', { when: formatWhen(hook.lastDeliveryAt) }) : t('hooks.none')}</p>
      {latest?.type === 'ping' && <p>{t(latest.ok ? 'hooks.pingOk' : 'hooks.pingFailed', { when: formatWhen(latest.at) })}</p>}
      {failed && !blocked && latest.status && <p className="text-red-700 dark:text-red-400">HTTP {latest.status}</p>}
      {advice && <p className="font-medium">{t(advice)}</p>}
    </div>
  );
}

const fail = (x: unknown) => toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });

/**
 * Project webhooks (G12), ADR 0095 – only project management that Something has changed (type, identifier,
 * time); content fetches the target system with an API access and its rights.
 */
export function WebhooksSheet({ projectId, onClose, members = [] }: { projectId: string; onClose: () => void; members?: { userId: string; name: string; role: string }[] }) {
  const jira = useJiraStatus();
  const key = ['p', projectId, 'webhooks'];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<{ items: WebhookDto[] }>(`/api/projects/${projectId}/webhooks`) });
  const [url, setUrl] = useState('');
  const [groups, setGroups] = useState<WebhookGroup[]>(['tasks']);
  const [format, setFormat] = useState<WebhookFormat>('werft');
  const offered = format === 'werft' ? GROUPS : TEAMS;
  const [secret, setSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const reload = () => void queryClient.invalidateQueries({ queryKey: key });
  async function create(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api.post<WebhookCreatedDto>(`/api/projects/${projectId}/webhooks`, { opId: newOpId(), id: newUuid(), url: url.trim(), groups: groups.filter((g) => offered.includes(g)), format });
      setSecret(r.secret);
      setUrl('');
      reload();
    } catch (x) {
      fail(x);
    } finally {
      setBusy(false);
    }
  }
  const act = (fn: () => Promise<unknown>, ok?: string) => () =>
    void fn().then(
      () => (reload(), ok && toast(ok)),
      (x) => (reload(), fail(x)),
    );
  return (
    <Sheet open onClose={onClose} title={t('hooks.sheetTitle')} wide tinted>
      <div className="space-y-4" data-webhooks="">
        <p className="text-xs text-zinc-500">{t('hooks.introAll')}</p>
        {jira.data?.enabled && <JiraImport projectId={projectId} members={members} />}
        {secret && (
          <Notice>
            <span className="block text-sm font-medium">{t('hooks.secretOnce')}</span>
            <span className="mt-1 flex items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded bg-zinc-100 px-2 py-1 text-xs dark:bg-zinc-800" data-hook-secret="">
                {secret}
              </code>
              <Button variant="ghost" aria-label={t('tokens.copy')} onClick={() => void copyText(secret).then((ok) => { if (ok) toast(t('tokens.copied')); })}>
                <Copy className="size-4" aria-hidden />
              </Button>
            </span>
          </Notice>
        )}
        <form onSubmit={(e) => void create(e)} className="sheet-surface space-y-3" data-hook-form="">
          <fieldset className="space-y-1">
            <legend className="mb-1 text-sm font-medium">{t('hooks.format')}</legend>
            {(['teams', 'gchat', 'slack', 'werft'] as const).map((f) => (
              <label key={f} className="flex min-h-11 items-start gap-2 text-sm">
                <input type="radio" name="hook-format" className="mt-1 size-4" checked={format === f} onChange={() => setFormat(f)} data-hook-format={f} />
                <span><span className="block font-medium">{t(`hooks.format.${f}` as MessageKey)}</span><span className="block text-xs text-zinc-500">{t(`hooks.format.${f}.hint` as MessageKey)}</span></span>
              </label>
            ))}
          </fieldset>
          {format === 'slack' && (
            <ol className="list-decimal space-y-1 pl-6 text-xs text-zinc-600 dark:text-zinc-300" data-slack-steps="">
              <li>{t('hooks.slack.step1')}</li>
              <li>{t('hooks.teams.step3')}</li>
            </ol>
          )}
          {format === 'gchat' && (
            <ol className="list-decimal space-y-1 pl-6 text-xs text-zinc-600 dark:text-zinc-300" data-gchat-steps="">
              <li>{t('hooks.gchat.step1')}</li>
              <li>{t('hooks.teams.step3')}</li>
            </ol>
          )}
          {format === 'teams' && (
            <ol className="list-decimal space-y-1 pl-6 text-xs text-zinc-600 dark:text-zinc-300" data-teams-steps="">
              <li>{t('hooks.teams.step1')}</li>
              <li>{t('hooks.teams.step2')}</li>
              <li>{t('hooks.teams.step3')}</li>
            </ol>
          )}
          <Input type="url" value={url} onChange={(e) => setUrl(e.target.value)} required placeholder="https://…" aria-label={t(format === 'teams' ? 'hooks.teams.url' : format === 'gchat' ? 'hooks.gchat.url' : format === 'slack' ? 'hooks.slack.url' : 'hooks.url')} />
          <fieldset className="flex flex-wrap gap-x-4 gap-y-1">
            <legend className="mb-1 text-sm font-medium">{t('hooks.groups')}</legend>
            {offered.map((g) => (
              <label key={g} className="flex min-h-11 items-center gap-2 text-sm">
                <input type="checkbox" className="size-4" checked={groups.includes(g)} onChange={(e) => setGroups((x) => (e.target.checked ? [...x, g] : x.filter((y) => y !== g)))} />
                {t(`hooks.group.${g}` as MessageKey)}
              </label>
            ))}
          </fieldset>
          <Button type="submit" variant="primary" busy={busy} disabled={!url.trim() || !groups.some((g) => offered.includes(g))}>
            {t(format === 'teams' ? 'hooks.teams.add' : format === 'gchat' ? 'hooks.gchat.add' : format === 'slack' ? 'hooks.slack.add' : 'hooks.add')}
          </Button>
        </form>
        {q.data && q.data.items.length > 0 && (
          <ul className="space-y-2">
            {q.data.items.map((h) => (
              <li key={h.id} className="sheet-surface space-y-2 text-sm" data-hook={h.id} data-hook-state={h.state}>
                <div className="flex flex-wrap items-center gap-2">
                  {h.format !== 'werft' && <span className="rounded-full bg-zinc-100 px-2 text-xs font-medium dark:bg-zinc-800" data-hook-teams={h.format}>{t(h.managed ? 'hooks.managed' : (`hooks.format.${h.format}` as MessageKey))}</span>}
                  <span className="min-w-0 flex-1 truncate font-medium">{new URL(h.url).host} · {h.id.slice(0, 8)}</span>
                  <span className={`rounded-full px-2 text-xs ${h.state === 'ok' ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/40 dark:text-emerald-100' : h.state === 'off' ? 'bg-zinc-100 dark:bg-zinc-800' : 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-100'}`}>
                    {t(h.blockedBy ? 'hooks.blocked' : h.state === 'ok' && !h.lastDeliveryAt ? 'hooks.state.ready' : (`hooks.state.${h.state}` as MessageKey))}
                  </span>
                </div>
                <p className="text-xs text-zinc-500">
                  {h.groups.map((g) => t(`hooks.group.${g}` as MessageKey)).join(', ')}
                </p>
                {h.managed && <p className="text-xs text-zinc-500">{t('hooks.managedHint')}</p>}
                <p className="text-xs text-zinc-600 dark:text-zinc-300">{t(h.format === 'werft' ? 'hooks.access' : 'hooks.channel')}</p>
                <DeliveryStatus hook={h} />
                <div className="flex flex-wrap gap-1">
                  <Button variant="ghost" disabled={!!h.blockedBy || h.state === 'paused'} onClick={act(async () => {
                    const r = await api.post<{ ok: boolean; status: number | null; error: string | null }>(`/api/webhooks/${h.id}/test`, {});
                    toast(r.ok ? t('hooks.testOk', { status: r.status ?? '' }) : t('hooks.testFail', { error: r.error ?? '' }), r.ok ? {} : { kind: 'error' });
                  })}>
                    {t('hooks.test')}
                  </Button>
                  <Button variant="ghost" onClick={act(() => api.patch(`/api/webhooks/${h.id}`, { opId: newOpId(), expectedVersion: h.version, patch: { active: !(h.active && h.state !== 'stopped') } }))}>
                    {h.active && h.state !== 'stopped' ? t('hooks.pause') : t('hooks.resume')}
                  </Button>
                  {!h.managed && (
                    <Button variant="ghost" onClick={act(() => api.post(`/api/webhooks/${h.id}/remove`, { opId: newOpId() }), t('hooks.removed'))}>
                      {t('hooks.remove')}
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        {format === 'werft' && <p className="text-xs text-zinc-500">{t('hooks.verify')}</p>}
      </div>
    </Sheet>
  );
}
