import '../../i18n/deLazy.js';
import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Copy, UserCog } from 'lucide-react';
import type { ScimTokenCreatedDto, ScimTokenDto } from '@werft/contracts';
import { formatWhen, t } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { copyText } from '../../platform/clipboard.js';
import { Button, Card, Input, Notice } from '../../ui/ui.js';

function CopyLine({ value, testId }: { value: string; testId: string }) {
  return (
    <span className="mt-1 flex items-center gap-2">
      <code className="min-w-0 flex-1 truncate rounded bg-zinc-100 px-2 py-1 text-xs dark:bg-zinc-800" data-scim={testId}>
        {value}
      </code>
      <Button variant="ghost" aria-label={t('scim.copy')} onClick={() => void copyText(value).then((ok) => { if (ok) toast(t('scim.copied')); })}>
        <Copy className="size-4" aria-hidden />
      </Button>
    </span>
  );
}

/**
 * SCIM provisioning of a workspace (F5, ADR 0278): workspace admins create a token for their identity provider, see the
 * secret exactly once and can revoke it. The token acts with the creator's admin rights, re-checked on every request.
 */
export function ScimCard({ workspaceId }: { workspaceId: string }) {
  const key = ['ws', workspaceId, 'scim-tokens'];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<{ items: ScimTokenDto[] }>(`/api/workspaces/${workspaceId}/scim-tokens`) });
  const [groups, setGroups] = useState(false);
  const [name, setName] = useState('');
  const [created, setCreated] = useState<ScimTokenCreatedDto | null>(null);
  const [busy, setBusy] = useState(false);
  const baseUrl = `${location.origin}/scim/v2`;
  async function create(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      setCreated(await api.post<ScimTokenCreatedDto>(`/api/workspaces/${workspaceId}/scim-tokens`, { opId: newOpId(), id: newUuid(), name: name.trim(), groups }));
      setGroups(false);
      setName('');
      void queryClient.invalidateQueries({ queryKey: key });
    } catch (x) {
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  async function revoke(tk: ScimTokenDto) {
    try {
      await api.post(`/api/workspaces/${workspaceId}/scim-tokens/${tk.id}/revoke`, {});
      if (created?.token.id === tk.id) setCreated(null);
      void queryClient.invalidateQueries({ queryKey: key });
      toast(t('scim.revoked', { name: tk.name }));
    } catch (x) {
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
    }
  }
  const live = (q.data?.items ?? []).filter((x) => !x.revokedAt);
  return (
    <Card>
      <h2 className="mb-1 flex items-center gap-2 text-lg font-semibold">
        <UserCog className="size-5" aria-hidden />
        {t('scim.title')}
      </h2>
      <p className="text-xs text-zinc-500">{t('scim.intro')}</p>
      <div className="mt-3 text-sm">
        <span className="font-medium">{t('scim.base')}</span>
        <CopyLine value={baseUrl} testId="base" />
      </div>
      {created?.secret && (
        <div className="mt-3">
          <Notice>
            <span className="block text-sm font-medium">{t('scim.once')}</span>
            <CopyLine value={created.secret} testId="secret" />
          </Notice>
        </div>
      )}
      <form onSubmit={(e) => void create(e)} className="mt-3 flex flex-wrap gap-2">
        <label className="flex w-full items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={groups} onChange={e => setGroups(e.target.checked)} />
          <span>{t('scim.groups')}<span className="block text-xs text-zinc-500">{t('scim.groupHint')}</span></span>
        </label>
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required placeholder={t('scim.name')} aria-label={t('scim.name')} className="min-w-0 flex-1" />
        <Button type="submit" busy={busy} disabled={!name.trim()}>
          {t('scim.create')}
        </Button>
      </form>
      {live.length > 0 && (
        <ul className="mt-3 divide-y divide-zinc-100 rounded-xl border border-zinc-200 text-sm dark:divide-zinc-800 dark:border-zinc-800">
          {live.map((x) => (
            <li key={x.id} className="flex flex-wrap items-center gap-2 px-3 py-2" data-scim-token={x.name}>
              <span className="min-w-0 flex-1">
                <span className="font-medium">{x.name}</span>
                {x.groups && <span className="block text-xs">{t('scim.groups')}</span>}
                <span className="block text-xs text-zinc-500">{[x.prefix + '…', x.lastUsedAt ? t('scim.used', { when: formatWhen(x.lastUsedAt) }) : t('scim.unused')].join(' · ')}</span>
              </span>
              <Button variant="ghost" onClick={() => void revoke(x)}>
                {t('scim.revoke')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
