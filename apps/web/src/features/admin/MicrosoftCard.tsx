import '../../i18n/deLazy.js';
import { useEffect, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Copy } from 'lucide-react';
import type { MicrosoftAppDto } from '@werft/contracts';
import { formatWhen, t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { copyText } from '../../platform/clipboard.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Button, Card, Field, Input, Notice } from '../../ui/ui.js';


/** F10 (ADR 0290): Microsoft app registration (Entra ID) for Outlook calendar connections */
export function MicrosoftCard({ provider = 'microsoft' }: { provider?: 'microsoft' | 'google' }) {
  // F10 (ADR 0292): the same card for the Google OAuth client
  const KEY = ['admin', 'integrations', provider];
  const g = provider === 'google';
  const k = (s: string) => (g ? `gapp.${s}` : `ms.${s}`) as MessageKey;
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<MicrosoftAppDto>(`/api/admin/integrations/${provider}`) });
  const d = q.data;
  const [tenant, setTenant] = useState('');
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (d) {
      setTenant(d.tenant ?? '');
      setClientId(d.clientId ?? '');
    }
  }, [d]);
  if (!d) return null;
  const server = d.origin === 'server';
  async function run(fn: () => Promise<MicrosoftAppDto>, ok: string) {
    setBusy(true);
    try {
      queryClient.setQueryData(KEY, await fn());
      setSecret('');
      toast(ok);
    } catch (x) {
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  function save(e: FormEvent) {
    e.preventDefault();
    void run(() => api.put<MicrosoftAppDto>(`/api/admin/integrations/${provider}`, { opId: newOpId(), ...(g ? {} : { tenant: tenant.trim() }), clientId: clientId.trim(), ...(secret.trim() ? { clientSecret: secret.trim() } : {}) }), t(k('saved')));
  }
  return (
    <Card>
      <form className="space-y-4" onSubmit={save} data-microsoft-app={g ? undefined : (d.origin ?? 'none')} data-google-app={g ? (d.origin ?? 'none') : undefined}>
        <div>
          <h2 className="text-lg font-semibold">{t(k('title'))}</h2>
          <p className="text-sm text-zinc-500">{t(k('intro'))}</p>
        </div>
        {server && <Notice kind="info">{t(k('server'))}</Notice>}
        {!d.keyReady && <Notice kind="error">{t('ms.noKey')}</Notice>}
        <ol className="list-decimal space-y-1 pl-6 text-sm">
          <li>{t(k('step1'))}</li>
          <li>
            {t(k('step2'))}
            {d.redirectUris.map((u) => (
              <span key={u} className="mt-1 flex items-center gap-2">
                <code className="min-w-0 flex-1 break-all rounded bg-zinc-100 px-2 py-1 text-xs dark:bg-zinc-800" data-redirect-uri="">{u}</code>
                <Button variant="ghost" aria-label={t('ms.copy')} onClick={() => void copyText(u).then((ok) => ok && toast(t('tokens.copied')))}><Copy className="size-4" aria-hidden /></Button>
              </span>
            ))}
          </li>
          <li>{t(k('step3'))}</li>
          <li>{t(k('step4'))}</li>
        </ol>
        <div className="grid gap-3 sm:grid-cols-2">
          {!g && <Field label={t('ms.tenant')} hint={t('ms.tenantHint')}><Input value={tenant} onChange={(e) => setTenant(e.target.value)} disabled={server} required data-ms-tenant="" /></Field>}
          <Field label={t(k('clientId'))}><Input value={clientId} onChange={(e) => setClientId(e.target.value)} disabled={server} required data-ms-client="" /></Field>
          <Field label={t('ms.secret')} hint={d.hasSecret && !server ? t('ms.secretKept') : undefined}>
            <Input type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} disabled={server} required={!d.hasSecret} data-ms-secret="" />
          </Field>
        </div>
        {d.setAt && <p className="text-xs text-zinc-500">{t('ms.setAt', { when: formatWhen(d.setAt) })}</p>}
        {!server && (
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" busy={busy}>{t('ms.save')}</Button>
            {d.origin === 'instance' && <Button busy={busy} onClick={() => void run(() => api.del<MicrosoftAppDto>(`/api/admin/integrations/${provider}`, { opId: newOpId() }), t(k('removed')))}>{t('ms.remove')}</Button>}
          </div>
        )}
        <p className="text-xs text-zinc-500">{t(k('teamsHint'))}</p>
      </form>
    </Card>
  );
}
