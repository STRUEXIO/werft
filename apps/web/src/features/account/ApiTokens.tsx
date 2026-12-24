import '../../i18n/deLazy.js';
import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Copy, KeyRound } from 'lucide-react';
import type { ApiTokenCreatedDto, ApiTokenDto, ApiTokenScope } from '@werft/contracts';
import { formatWhen, t, locale } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Button, Input, Notice, Select } from '../../ui/ui.js';
import { DetailSection } from '../../ui/DetailSection.js';
import { copyText } from '../../platform/clipboard.js';

const KEY = ['me', 'tokens'] as const;

/**
 * Persönliche API-Zugänge (G12, ADR 0095): anlegen (Zweck, lesen/schreiben, Ablauf), das Geheimnis genau einmal
 * zeigen, widerrufen. Ein Zugang handelt mit den eigenen Rechten – nie mehr.
 */
export function ApiTokens() {
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<{ items: ApiTokenDto[] }>('/api/me/tokens') });
  const [name, setName] = useState('');
  const [scope, setScope] = useState<ApiTokenScope>('read');
  const [days, setDays] = useState('90');
  const [secret, setSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function create(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api.post<ApiTokenCreatedDto>('/api/me/tokens', { opId: newOpId(), id: newUuid(), name: name.trim(), scope, expiresInDays: days ? Number(days) : null });
      setSecret(r.secret);
      setName('');
      void queryClient.invalidateQueries({ queryKey: KEY });
    } catch (x) {
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  async function revoke(tk: ApiTokenDto) {
    try {
      await api.post(`/api/me/tokens/${tk.id}/revoke`, {});
      void queryClient.invalidateQueries({ queryKey: KEY });
      toast(t('tokens.revoked', { name: tk.name }));
    } catch (x) {
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
    }
  }
  const live = (q.data?.items ?? []).filter((x) => !x.revokedAt && (!x.expiresAt || x.expiresAt > new Date().toISOString()));
  return (
    <DetailSection id="profile-tokens" title={t('tokens.title')} icon={KeyRound} data-api-tokens="">
      <p className="text-xs text-zinc-500">{t('tokens.intro')}</p>
      {secret && (
        <Notice>
          <span className="block text-sm font-medium">{t('tokens.once')}</span>
          <span className="mt-1 flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded bg-zinc-100 px-2 py-1 text-xs dark:bg-zinc-800" data-token-secret="">
              {secret}
            </code>
            <Button
              variant="ghost"
              aria-label={t('tokens.copy')}
              onClick={() => void copyText(secret).then((ok) => { if (ok) toast(t('tokens.copied')); })}
            >
              <Copy className="size-4" aria-hidden />
            </Button>
          </span>
          {/* ADR 0274: KI-Agenten (Claude, ChatGPT, Cursor …) verbinden sich mit derselben Adresse über MCP */}
          <span className="mt-2 block text-xs" data-token-mcp="">{t('tokens.mcp', { url: `${location.origin}/mcp` })}</span>
          <code className="mt-1 block break-all rounded bg-zinc-100 px-2 py-1 text-xs dark:bg-zinc-800">{`claude mcp add --transport http werft ${location.origin}/mcp --header "Authorization: Bearer ${secret}"`}</code>
        </Notice>
      )}
      <form onSubmit={(e) => void create(e)} className="grid grid-cols-1 gap-3 sm:grid-cols-2" data-token-form="">
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required placeholder={t('tokens.name')} aria-label={t('tokens.name')} className="sm:col-span-2" />
        <Select value={scope} onChange={(e) => setScope(e.target.value as ApiTokenScope)} aria-label={t('tokens.scope')}>
          <option value="read">{t('tokens.scope.read')}</option>
          <option value="write">{t('tokens.scope.write')}</option>
        </Select>
        <Select value={days} onChange={(e) => setDays(e.target.value)} aria-label={t('tokens.expires')}>
          {['30', '90', '365', ''].map((d) => (
            <option key={d} value={d}>
              {d ? t('tokens.days', { n: d }) : t('tokens.never')}
            </option>
          ))}
        </Select>
        <Button type="submit" busy={busy} disabled={!name.trim()} className="justify-self-start sm:col-span-2">
          {t('tokens.create')}
        </Button>
      </form>
      {live.length > 0 && (
        <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 text-sm dark:divide-zinc-800 dark:border-zinc-800">
          {live.map((x) => (
            <li key={x.id} className="flex flex-wrap items-center gap-2 px-3 py-2" data-token={x.name}>
              <span className="min-w-0 flex-1">
                <span className="font-medium">{x.name}</span>
                <span className="block text-xs text-zinc-500">
                  {[x.prefix + '…', t(`tokens.scope.${x.scope}`), x.expiresAt ? t('tokens.until', { date: new Date(x.expiresAt).toLocaleDateString(locale) }) : t('tokens.never'), x.lastUsedAt ? t('tokens.used', { when: formatWhen(x.lastUsedAt) }) : t('tokens.unused')].join(' · ')}
                </span>
              </span>
              <Button variant="ghost" onClick={() => void revoke(x)}>
                {t('tokens.revoke')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </DetailSection>
  );
}
