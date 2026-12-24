import { useEffect, useState, type FormEvent } from 'react';
import { copyText } from '../../platform/clipboard.js';
import { useQuery } from '@tanstack/react-query';
import { api, usePlannerUser } from './bridge.js';
import { p } from './labels.js';

type Settings = { clientId: string; tenant: string; hasClientSecret: boolean; version: number };
const ROOT = '/api/me/planning';

/** Secrets remain only until the sending in the form, never in drafts or in the starting basket. */
export function CalendarOAuthForm({ provider, connectionId, expectedVersion, defaultConfigured, redirectUri, zone, enabled, onSaved }: {
  provider: 'google' | 'microsoft'; connectionId?: string; expectedVersion?: number;
  defaultConfigured?: boolean; redirectUri: string; zone: string; enabled: boolean; onSaved: () => void;
}) {
  const userId = usePlannerUser();
  const existing = useQuery({
    queryKey: ['planning-oauth', userId, connectionId, expectedVersion],
    queryFn: () => api.get<Settings>(`${ROOT}/connections/${connectionId}/oauth`),
    enabled: !!connectionId, refetchOnWindowFocus: false, retry: false,
  });
  const [useDefault, setUseDefault] = useState(!connectionId && !!defaultConfigured);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [tenant, setTenant] = useState('common');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (existing.data) { setClientId(existing.data.clientId); setTenant(existing.data.tenant); setClientSecret(''); }
  }, [existing.data]);
  const keepSecret = !!connectionId && !!existing.data?.hasClientSecret && clientId.trim() === existing.data.clientId;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const popup = window.open('about:blank', '_blank');
    if (popup) popup.opener = null;
    setBusy(true); setError(''); setNotice('');
    try {
      const result = await api.post<{ url: string }>(ROOT + '/oauth', {
        provider, zone, returnTo: 'web', reconnectId: connectionId, expectedVersion,
        ...(useDefault ? {} : { application: { clientId: clientId.trim(), clientSecret: clientSecret.trim() || undefined, tenant: provider === 'microsoft' ? tenant.trim() : 'common' } }),
      });
      setClientSecret('');
      setNotice(p('oauthContinue'));
      onSaved();
      if (popup) popup.location.href = result.url;
      else window.location.assign(result.url);
    } catch (e) {
      popup?.close();
      setError(e instanceof Error ? e.message : p('oauthFailed'));
    } finally { setBusy(false); }
  };
  return <form className="plan-form" onSubmit={(e) => void submit(e)}>
    <p>{p('oauthAppHint')}</p>
    <label>
      {p('oauthRedirect')}
      <input readOnly value={redirectUri} onFocus={(e) => e.target.select()} />
    </label>
    <button type="button" onClick={() => {
      void copyText(redirectUri).then((ok) => setNotice(p(ok ? 'oauthCopied' : 'oauthCopyManually')));
    }}>{p('oauthCopy')}</button>
    <small>{p('oauthRedirectHint')}</small>
    {!connectionId && defaultConfigured && <label className="plan-checkbox">
      <input type="checkbox" checked={useDefault} onChange={(e) => { setUseDefault(e.target.checked); setClientSecret(''); }} />
      {p('oauthUseDefault')}
    </label>}
    {connectionId && existing.isPending && <p role="status">{p('loading')}</p>}
    {connectionId && existing.isError && <p role="alert" className="plan-warning">{p('oauthLoadFailed')} <button type="button" onClick={() => void existing.refetch()}>{p('retry')}</button></p>}
    {!useDefault && (!connectionId || existing.data) && <>
      <label>{p('oauthClientId')}<input required maxLength={512} value={clientId} onChange={(e) => setClientId(e.target.value)} autoComplete="off" spellCheck={false} /></label>
      <label>{p('oauthClientSecret')}<input required={!keepSecret} type="password" maxLength={4096} value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} autoComplete="new-password" placeholder={keepSecret ? p('oauthSecretKeep') : ''} /></label>
      <small>{keepSecret ? p('oauthSecretKeepHint') : p('oauthSecretHint')}</small>
      {provider === 'microsoft' && <label>{p('oauthTenant')}<input required maxLength={36} value={tenant} onChange={(e) => setTenant(e.target.value)} autoComplete="off" spellCheck={false} /><small>{p('oauthTenantHint')}</small></label>}
    </>}
    <small><a href={provider === 'google' ? 'https://developers.google.com/identity/protocols/oauth2/web-server' : 'https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow'} target="_blank" rel="noopener noreferrer">{p('oauthSetupHelp')}</a></small>
    {connectionId && <p>{p('oauthReplaceHint')}</p>}
    <button className="plan-primary" disabled={busy || !enabled || (!!connectionId && !existing.data)}>{p(busy ? 'saving' : connectionId ? 'oauthSaveConnect' : 'connect')}</button>
    {!enabled && <p className="plan-warning">{p('oauthKeyMissing')}</p>}
    {error && <p role="alert" className="plan-warning">{error}</p>}
    {notice && <p role="status">{notice}</p>}
  </form>;
}
