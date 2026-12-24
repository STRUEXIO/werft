import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { LoginProviderDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import '../../i18n/deLazy.js';
import { api } from '../../platform/api.js';
import { authClient } from '../../platform/auth.js';
import { passkeyClient } from '../../platform/passkey.js';
import { useConfig, useMe } from '../../platform/queries.js';
import { Button, Field, Input, Notice } from '../../ui/ui.js';
import { DetailSection } from '../../ui/DetailSection.js';
import { KeyRound } from 'lucide-react';

export function LoginMethods() {
  const config = useConfig();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Better Auth verlangt für Passkeys und Konto-Verknüpfungen eine Anmeldung, die höchstens einen Tag alt ist
  // (freshAge). Die App bleibt 30 Tage angemeldet – dann bestätigt die Person hier, statt sich abzumelden.
  const [reauth, setReauth] = useState(false);
  const passkeys = useQuery({ queryKey: ['my-passkeys'], enabled: !!config.data?.passkeys,
    queryFn: async () => { const r = await (await passkeyClient()).passkey.listUserPasskeys(); if (r.error) throw new Error(r.error.message); return r.data; } });
  const providers = useQuery({ queryKey: ['my-login-providers'], queryFn: () => api.get<{ items: LoginProviderDto[] }>('/api/me/identity-providers') });
  const accounts = useQuery({ queryKey: ['my-linked-accounts'], queryFn: async () => { const r = await authClient.listAccounts(); if (r.error) throw new Error(r.error.message); return r.data; } });
  async function action(fn: () => Promise<{ error?: { message?: string; code?: string; status?: number } | null }>) {
    setBusy(true); setError(null);
    try {
      const r = await fn();
      if (r.error && notFresh(r.error)) { setReauth(true); return; }
      if (r.error) throw new Error(r.error.message ?? t('error.generic'));
      setReauth(false);
      await Promise.all([passkeys.refetch(), accounts.refetch()]);
    }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  return <DetailSection id="profile-login" title={t('identity.methods')} icon={KeyRound}>
    <p className="text-sm text-zinc-500">{t('identity.methodsHint')}</p>
    {new URLSearchParams(location.search).get('loginMethods') === 'linked' && <Notice kind="success">{t('identity.linkSuccess')}</Notice>}
    {new URLSearchParams(location.search).get('loginMethods') === 'error' && <Notice kind="error">{t('login.providerError')}</Notice>}
    {new URLSearchParams(location.search).get('loginMethods') === 'fresh' && !reauth && <Notice kind="success">{t('identity.freshDone')}</Notice>}
    {(reauth || new URLSearchParams(location.search).get('loginMethods') === 'reauth') && <Reauth onDone={() => setReauth(false)} />}
    {(error || passkeys.error || accounts.error || providers.error) && <Notice kind="error">{error ?? t('error.generic')}</Notice>}
    {config.data?.passkeys ? <>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void action(async () => {
        const r = await (await passkeyClient()).passkey.addPasskey({ name: name.trim() }); if (!r.error) setName(''); return r;
      }); }}>
        <Field label={t('identity.passkeyName')} hint={t('identity.passkeyHint')}><Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} /></Field>
        <Button type="submit" busy={busy}>{t('identity.addPasskey')}</Button>
      </form>
      {!passkeys.isPending && !passkeys.data?.length && <p className="text-sm text-zinc-500">{t('identity.noPasskeys')}</p>}
      {passkeys.data?.map((p) => <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
        <span>{p.name || t('login.passkey')}</span>
        <Button disabled={busy} onClick={() => { if (window.confirm(t('identity.removePasskeyConfirm'))) void action(async () => (await passkeyClient()).passkey.deletePasskey({ id: p.id })); }}>{t('identity.removePasskey')}</Button>
      </div>)}
    </> : <Notice>{t('identity.https')}</Notice>}
    <h4 className="border-t border-zinc-200 pt-4 font-medium dark:border-zinc-800">{t('identity.external')}</h4>
    <p className="text-sm text-zinc-500">{t('identity.linkHint')}</p>
    {providers.data?.items.map((p) => {
      const linked = accounts.data?.some((a) => a.providerId === p.id);
      return <div key={p.id} className="flex flex-wrap items-center justify-between gap-2"><span>{p.label}</span>
        {linked ? <span className="text-sm text-zinc-500">{t('identity.linked')}</span> : <Button disabled={busy} onClick={() => p.protocol === 'saml' ? location.assign(`/saml/${p.id.slice(5)}/link`) : void action(() => authClient.linkSocial({ provider: p.id, callbackURL: '/?loginMethods=linked', errorCallbackURL: '/?loginMethods=error' }))}>{t('identity.link')}</Button>}
      </div>;
    })}
    {!providers.isPending && !providers.data?.items.length && <p className="text-sm text-zinc-500">{t('identity.noProviders')}</p>}
    {accounts.data?.filter((a) => /^(oidc|saml)-/.test(a.providerId)).map((a) => <div key={a.id} className="flex flex-wrap items-center justify-between gap-2">
      <span>{providers.data?.items.find((p) => p.id === a.providerId)?.label ?? t('identity.external')}</span>
      <Button disabled={busy} onClick={() => { if (window.confirm(t('identity.unlinkConfirm'))) void action(() => authClient.unlinkAccount({ accountId: a.id })); }}>{t('identity.unlink')}</Button>
    </div>)}
  </DetailSection>;
}

/** Fehler „Session is not fresh“ (Better Auth SESSION_NOT_FRESH) */
export function notFresh(e: { code?: string; message?: string } | null | undefined): boolean {
  return e?.code === 'SESSION_NOT_FRESH' || /session is not fresh/i.test(e?.message ?? '');
}

/**
 * Sicherheitsbestätigung ohne Abmelden: Passwort (neue, frische Sitzung) oder Anmeldelink zurück ins Profil.
 * Die eigentliche Aktion startet die Person danach selbst – ein Passkey braucht ihren Tipp (WebAuthn).
 */
function Reauth({ onDone }: { onDone: () => void }) {
  const me = useMe();
  const email = me.data?.user.email ?? '';
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<'idle' | 'done' | 'sent'>('idle');
  const [error, setError] = useState<string | null>(null);
  async function confirm() {
    setBusy(true); setError(null);
    const r = await authClient.signIn.email({ email, password }).catch(() => ({ error: { message: '' } }));
    setBusy(false);
    if (r.error) { setError(t('identity.freshWrong')); return; }
    setPassword(''); setState('done'); onDone();
  }
  async function link() {
    setBusy(true); setError(null);
    const r = await authClient.signIn.magicLink({ email, callbackURL: '/?loginMethods=fresh' }).catch(() => ({ error: { message: '' } }));
    setBusy(false);
    if (r.error) setError(t('error.generic')); else setState('sent');
  }
  if (state === 'done') return null;
  return <div className="space-y-3 rounded-lg border border-amber-300 p-3 dark:border-amber-800" data-reauth>
    <p className="text-sm">{t('identity.freshNeeded')}</p>
    {state === 'sent' ? <Notice kind="success">{t('identity.freshSent', { email })}</Notice> : <>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void confirm(); }}>
        <Field label={t('identity.freshPassword')}><Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></Field>
        {error && <Notice kind="error">{error}</Notice>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" busy={busy}>{t('identity.freshConfirm')}</Button>
          <Button type="button" variant="ghost" disabled={busy} onClick={() => void link()}>{t('identity.freshLink')}</Button>
        </div>
      </form>
    </>}
  </div>;
}
