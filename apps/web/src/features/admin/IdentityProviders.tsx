import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { IdentityProtocol, IdentityProviderDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { queryClient, keys, useAdminWorkspaces } from '../../platform/queries.js';
import { Button, Card, Field, Input, Notice, Select } from '../../ui/ui.js';

const url = '/api/admin/identity-providers';
export function IdentityProviders() {
  const list = useQuery({ queryKey: ['admin-identity-providers'], queryFn: () => api.get<{ items: IdentityProviderDto[] }>(url) });
  const [editing, setEditing] = useState<IdentityProviderDto | 'new' | null>(null);
  return <div className="space-y-6">
    <Card className="space-y-4"><h2 className="text-lg font-semibold">{t('identity.title')}</h2>
      <p className="text-sm text-zinc-500">{t('identity.adminHint')}</p>
      <Button onClick={() => setEditing('new')}>{t('identity.new')}</Button>
      {list.error && <Notice kind="error">{list.error.message}</Notice>}
      {list.data?.items.map((p) => <div key={p.id} className="flex flex-wrap items-center justify-between gap-3 border-t py-3">
        <div><strong>{p.label}</strong> <span className="text-xs uppercase text-zinc-500">{p.protocol === 'saml' ? 'SAML' : 'OIDC'}</span><p className="break-all text-sm text-zinc-500">{p.issuer}</p><span className="text-sm">{t(p.enabled ? 'identity.enabled' : 'identity.disabled')}</span>
          <p className="text-sm">{t(p.protocol === 'saml' ? 'identity.noLogout' : p.enabled ? 'identity.logoutSetup' : 'identity.logoutInactive')}</p>
        </div>
        <Button onClick={() => setEditing(p)}>{t('identity.edit')}</Button>
      </div>)}
    </Card>
    {editing && <ProviderForm key={editing === 'new' ? 'new' : `${editing.id}:${editing.version}`} current={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void list.refetch(); void queryClient.invalidateQueries({ queryKey: keys.config }); }} />}
  </div>;
}
function ProviderForm({ current, onClose, onSaved }: { current: IdentityProviderDto | null; onClose: () => void; onSaved: () => void }) {
  const workspaces = useAdminWorkspaces(true);
  const [id] = useState(() => current?.id ?? newUuid());
  const [protocol, setProtocol] = useState<IdentityProtocol>(current?.protocol ?? 'oidc');
  const [ssoUrl, setSsoUrl] = useState(current?.ssoUrl ?? '');
  const [certificate, setCertificate] = useState(current?.certificate ?? '');
  const [label, setLabel] = useState(current?.label ?? '');
  const [issuer, setIssuer] = useState(current?.issuer ?? '');
  const [clientId, setClientId] = useState(current?.clientId ?? '');
  const [secret, setSecret] = useState('');
  const [workspaceId, setWorkspaceId] = useState(current?.workspaceId ?? '');
  const [enabled, setEnabled] = useState(current?.enabled ?? false);
  const [version, setVersion] = useState(current?.version ?? 0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saml = protocol === 'saml';
  const callback = current?.callbackUrl ?? (saml ? `${location.origin}/saml/${id}/acs` : `${location.origin}/api/auth/callback/oidc-${id}`);
  const entityId = current?.entityId ?? `${location.origin}/saml/${id}/metadata`;
  async function save(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError(null);
    try { await api.put(url, { id, opId: newOpId(), expectedVersion: version, label, protocol, issuer, workspaceId: workspaceId || null, enabled,
      ...(saml ? { ssoUrl, certificate } : { clientId, ...(secret ? { clientSecret: secret } : {}) }) }); setSecret(''); onSaved(); }
    catch (e) {
      setError((e as Error).message);
      if (e instanceof ApiError && e.code === 'version_conflict') {
        const latest = e.body.current as IdentityProviderDto | null;
        if (latest) setVersion(latest.version);
      }
    }
    finally { setBusy(false); }
  }
  return <Card><form onSubmit={save} className="space-y-4">
    <h3 className="font-semibold">{t(current ? 'identity.edit' : 'identity.new')}</h3>
    <Field label={t('identity.label')} hint={t('identity.labelHint')}><Input required maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} /></Field>
    <Field label={t('identity.protocol')} hint={t('identity.protocolHint')}><Select disabled={!!current} value={protocol} onChange={(e) => setProtocol(e.target.value as IdentityProtocol)}><option value="oidc">OpenID Connect</option><option value="saml">SAML 2.0</option></Select></Field>
    {saml ? <>
      <Field label={t('identity.samlIssuer')} hint={t('identity.samlIssuerHint')}><Input required readOnly={!!current} value={issuer} onChange={(e) => setIssuer(e.target.value)} /></Field>
      <Field label={t('identity.ssoUrl')} hint={t('identity.ssoUrlHint')}><Input type="url" required value={ssoUrl} onChange={(e) => setSsoUrl(e.target.value)} /></Field>
      <Field label={t('identity.certificate')} hint={t('identity.certificateHint')}><textarea required rows={6} spellCheck={false} value={certificate} onChange={(e) => setCertificate(e.target.value)} className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-900" /></Field>
    </> : <>
      <Field label={t('identity.issuer')} hint={t('identity.issuerHint')}><Input type="url" required readOnly={!!current} value={issuer} onChange={(e) => setIssuer(e.target.value)} /></Field>
      <Field label={t('identity.clientId')}><Input required readOnly={!!current} value={clientId} onChange={(e) => setClientId(e.target.value)} /></Field>
      <Field label={t('identity.secret')} hint={t(current ? 'identity.secretKeep' : 'identity.secretHint')}><Input type="password" autoComplete="new-password" required={!current} value={secret} onChange={(e) => setSecret(e.target.value)} /></Field>
    </>}
    <Field label={t('identity.scope')} hint={t('identity.scopeHint')}><Select disabled={!!current} value={workspaceId} onChange={(e) => setWorkspaceId(e.target.value)}><option value="">{t('identity.instance')}</option>{workspaces.data?.items.map((w) => <option value={w.id} key={w.id}>{w.name}</option>)}</Select></Field>
    {saml && <Field label={t('identity.entityId')} hint={t('identity.entityIdHint')}><Input readOnly value={entityId} onFocus={(e) => e.target.select()} /></Field>}
    {saml ? <p>{t('identity.noLogout')}</p> :
      <Field label={t('identity.logout')} hint={t('identity.logoutHelp')}><Input readOnly value={new URL('/api/oidc/' + id + '/logout', callback).href} onFocus={e => e.target.select()} /></Field>}
    <Field label={t(saml ? 'identity.acs' : 'identity.callback')} hint={t(saml ? 'identity.acsHint' : 'identity.callbackHint')}><Input readOnly value={callback} onFocus={(e) => e.target.select()} /></Field>
    <p className="text-sm">{t('identity.emergencyCheck')}</p>
    <label className="flex min-h-11 items-center gap-3"><input type="checkbox" className="size-5" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />{t('identity.enabled')}</label>
    {enabled && !current?.enabled && <>
      <label className="flex min-h-11 items-center gap-3"><input type="checkbox" required className="size-5 shrink-0" />{t('identity.localReview')}</label>
      <label className="flex min-h-11 items-center gap-3"><input type="checkbox" required className="size-5 shrink-0" />{t('identity.emergencyReview')}</label>
    </>}
    {error && <Notice kind="error">{error}</Notice>}
    <div className="flex gap-2"><Button type="submit" variant="primary" busy={busy}>{t('common.save')}</Button><Button type="button" disabled={busy} onClick={onClose}>{t('common.cancel')}</Button></div>
  </form></Card>;
}
