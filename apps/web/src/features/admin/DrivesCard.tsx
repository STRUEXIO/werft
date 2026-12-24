import '../../i18n/deLazy.js';
import { useState, type FormEvent, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Cloud, Copy, Plus } from 'lucide-react';
import { DRIVE_KINDS, type DriveAccountDto, type DriveKind, type DriveServiceConfig, type DriveServiceDto } from '@werft/contracts';
import { t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { copyText } from '../../platform/clipboard.js';
import { queryClient, useAdminWorkspaces } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Card, Field, Input, Notice, Select } from '../../ui/ui.js';
import { connectOAuth, kindLabel } from '../files/drives.js';

/**
 * ADR 0363: external storage services in the administration – OneDrive/SharePoint, OpenCloud, Nextcloud and any
 * WebDAV (Seafile through SeafDAV). People connect their own accounts; service accounts serve the team.
 */
const KEY = ['admin', 'drives'] as const;
const err = (x: unknown) => (x instanceof ApiError ? x.message : t('error.generic'));

export function DrivesCard() {
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<{ items: DriveServiceDto[] }>('/api/admin/drives') });
  const [editing, setEditing] = useState<DriveServiceDto | 'new' | null>(null);
  const items = q.data?.items ?? [];
  const current = editing && editing !== 'new' ? (items.find((s) => s.id === editing.id) ?? editing) : editing;
  return (
    <Card>
      <div className="space-y-4" data-drives-admin="">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <Cloud className="size-5" aria-hidden /> {t('drives.adminTitle')}
          </h2>
          <p className="text-sm text-zinc-500">{t('drives.adminIntro')}</p>
        </div>
        {items.length > 0 && (
          <ul className="space-y-2">
            {items.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-zinc-200 px-3 py-2 dark:border-zinc-700" data-drive-service={s.kind}>
                <span className="min-w-0 flex-1 text-sm">
                  <span className="font-medium">{s.name}</span> <span className="text-zinc-500">({kindLabel(s.kind)})</span>
                  <span className="block text-xs text-zinc-500">
                    {s.enabled ? t('drives.counts', { personal: s.accounts, service: s.serviceAccounts }) : t('drives.disabled')}
                  </span>
                </span>
                <Button onClick={() => setEditing(s)}>{t('drives.edit')}</Button>
              </li>
            ))}
          </ul>
        )}
        <Button onClick={() => setEditing('new')} data-drive-new="">
          <Plus className="size-4" aria-hidden /> {t('drives.new')}
        </Button>
      </div>
      {current && <ServiceSheet key={current === 'new' ? 'new' : current.id} service={current === 'new' ? null : current} onClose={() => setEditing(null)} onSaved={(s) => setEditing(s)} />}
    </Card>
  );
}

function Check({ checked, onChange, label, hint, ...data }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string } & { [k: `data-${string}`]: string }) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" className="mt-1 size-4" checked={checked} onChange={(e) => onChange(e.target.checked)} {...data} />
      <span>
        {label}
        {hint && <span className="block text-xs text-zinc-500">{hint}</span>}
      </span>
    </label>
  );
}

function Workspaces({ value, onChange, label }: { value: string[] | null; onChange: (v: string[] | null) => void; label: string }) {
  const ws = useAdminWorkspaces(true).data?.items ?? [];
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">{label}</legend>
      <Check checked={value === null} onChange={(all) => onChange(all ? null : [])} label={t('drives.allWorkspaces')} />
      {value !== null && (
        <div className="grid gap-1 pl-6 sm:grid-cols-2">
          {ws.map((w) => (
            <Check key={w.id} checked={value.includes(w.id)} onChange={(on) => onChange(on ? [...value, w.id] : value.filter((x) => x !== w.id))} label={w.name} />
          ))}
        </div>
      )}
    </fieldset>
  );
}

function CopyLine({ value }: { value: string }) {
  return (
    <span className="mt-1 flex items-center gap-2">
      <code className="min-w-0 flex-1 rounded bg-zinc-100 px-2 py-1 text-xs break-all dark:bg-zinc-800" data-drive-redirect="">{value}</code>
      <Button variant="ghost" aria-label={t('ms.copy')} onClick={() => void copyText(value).then((ok) => ok && toast(t('tokens.copied')))}>
        <Copy className="size-4" aria-hidden />
      </Button>
    </span>
  );
}

function ServiceSheet({ service, onClose, onSaved }: { service: DriveServiceDto | null; onClose: () => void; onSaved: (s: DriveServiceDto) => void }) {
  const [kind, setKind] = useState<DriveKind>(service?.kind ?? 'opencloud');
  const [name, setName] = useState(service?.name ?? '');
  const [enabled, setEnabled] = useState(service?.enabled ?? true);
  const [cfg, setCfg] = useState<DriveServiceConfig>(service?.config ?? { signIn: 'password', allowCopy: true });
  const [secret, setSecret] = useState('');
  const [workspaces, setWorkspaces] = useState<string[] | null>(service?.workspaceIds ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (patch: Partial<DriveServiceConfig>) => setCfg((c) => ({ ...c, ...patch }));
  const onedrive = kind === 'onedrive';
  const signIn = onedrive ? 'oauth' : kind === 'opencloud' ? cfg.signIn : 'password';

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const config: DriveServiceConfig = {
      signIn,
      ...(onedrive ? {} : { baseUrl: cfg.baseUrl?.trim() || undefined, internal: !!cfg.internal }),
      ...(signIn === 'oauth' ? { clientId: cfg.useMicrosoftApp && onedrive ? undefined : cfg.clientId?.trim() || undefined } : {}),
      ...(onedrive ? { useMicrosoftApp: !!cfg.useMicrosoftApp, tenant: cfg.tenant?.trim() || 'common', sharePoint: !!cfg.sharePoint, write: !!cfg.write } : {}),
      ...(kind === 'opencloud' && signIn === 'oauth' ? { issuer: cfg.issuer?.trim() || undefined } : {}),
      allowCopy: !!cfg.allowCopy,
      allowGuests: !!cfg.allowGuests,
    };
    const body = { opId: newOpId(), kind, name: name.trim(), enabled, config, workspaceIds: workspaces, ...(secret ? { clientSecret: secret } : {}), ...(service ? { expectedVersion: service.version } : {}) };
    try {
      const saved = service ? await api.put<DriveServiceDto>(`/api/admin/drives/${service.id}`, body) : await api.post<DriveServiceDto>('/api/admin/drives', body);
      setSecret('');
      void queryClient.invalidateQueries({ queryKey: KEY });
      toast(t('drives.saved'));
      onSaved(saved);
    } catch (x) {
      setError(x instanceof ApiError && x.body.fieldErrors ? Object.values(x.body.fieldErrors).flat().join(' ') || x.message : err(x));
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (!service || !window.confirm(t('drives.removeConfirm', { name: service.name }))) return;
    try {
      await api.post(`/api/admin/drives/${service.id}/remove`, { opId: newOpId() });
      void queryClient.invalidateQueries({ queryKey: KEY });
      onClose();
    } catch (x) {
      toast(err(x), { kind: 'error' });
    }
  }
  const hint = (k: string) => t(`drives.hint.${k}` as MessageKey);
  return (
    <Sheet open wide onClose={onClose} title={service ? service.name : t('drives.new')}>
      <form onSubmit={save} className="space-y-4" data-drive-form={kind}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('drives.kindLabel')}>
            <Select className="w-full" value={kind} disabled={!!service} onChange={(e) => {
              const k = e.target.value as DriveKind;
              setKind(k);
              set({ signIn: k === 'onedrive' ? 'oauth' : 'password' });
            }} data-drive-kind="">
              {DRIVE_KINDS.map((k) => (
                <option key={k} value={k}>{kindLabel(k)}</option>
              ))}
            </Select>
          </Field>
          <Field label={t('drives.name')}>
            <Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} placeholder={kindLabel(kind)} data-drive-name="" />
          </Field>
        </div>
        <p className="text-xs text-zinc-500">{hint(kind)}</p>
        {!onedrive && (
          <Field label={kind === 'webdav' ? t('drives.davUrl') : t('drives.serverUrl')} hint={kind === 'webdav' ? hint('davUrl') : undefined}>
            <Input value={cfg.baseUrl ?? ''} onChange={(e) => set({ baseUrl: e.target.value })} inputMode="url" placeholder="https://" required data-drive-url="" />
          </Field>
        )}
        {kind === 'opencloud' && (
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t('drives.signInLabel')}</legend>
            <label className="flex items-start gap-2 text-sm">
              <input type="radio" className="mt-1" checked={signIn === 'password'} onChange={() => set({ signIn: 'password' })} data-drive-signin="password" />
              <span>{t('drives.signIn.password')}<span className="block text-xs text-zinc-500">{hint('appToken')}</span></span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input type="radio" className="mt-1" checked={signIn === 'oauth'} onChange={() => set({ signIn: 'oauth' })} data-drive-signin="oauth" />
              <span>{t('drives.signIn.oidc')}<span className="block text-xs text-zinc-500">{hint('oidc')}</span></span>
            </label>
          </fieldset>
        )}
        {onedrive && (
          <Check
            checked={!!cfg.useMicrosoftApp}
            onChange={(v) => set({ useMicrosoftApp: v })}
            label={t('drives.useMicrosoftApp')}
            hint={service && !service.microsoftAppReady ? t('drives.microsoftAppMissing') : hint('microsoftApp')}
            data-drive-msapp=""
          />
        )}
        {signIn === 'oauth' && (
          <div className="grid gap-3 sm:grid-cols-2">
            {kind === 'opencloud' && (
              <Field label={t('drives.issuer')} hint={hint('issuer')}>
                <Input value={cfg.issuer ?? ''} onChange={(e) => set({ issuer: e.target.value })} inputMode="url" placeholder={cfg.baseUrl || 'https://'} data-drive-issuer="" />
              </Field>
            )}
            {onedrive && (
              <Field label={t('ms.tenant')} hint={hint('tenant')}>
                <Input value={cfg.tenant ?? 'common'} onChange={(e) => set({ tenant: e.target.value })} data-drive-tenant="" />
              </Field>
            )}
            {!(onedrive && cfg.useMicrosoftApp) && (
              <>
                <Field label={t('drives.clientId')}>
                  <Input value={cfg.clientId ?? ''} onChange={(e) => set({ clientId: e.target.value })} required data-drive-client="" />
                </Field>
                <Field label={t('drives.clientSecret')} hint={service?.hasSecret ? t('ms.secretKept') : kind === 'opencloud' ? hint('publicClient') : undefined}>
                  <Input type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} required={onedrive && !service?.hasSecret} data-drive-secret="" />
                </Field>
              </>
            )}
          </div>
        )}
        {signIn === 'oauth' && (
          <div className="text-sm">
            {t('drives.redirectHint')}
            <CopyLine value={service?.redirectUri ?? `${window.location.origin}/api/me/drives/oauth/callback`} />
          </div>
        )}
        <div className="space-y-2">
          {onedrive && <Check checked={!!cfg.sharePoint} onChange={(v) => set({ sharePoint: v })} label={t('drives.sharePoint')} hint={hint('sharePoint')} />}
          {onedrive && <Check checked={!!cfg.write} onChange={(v) => set({ write: v })} label={t('drives.write')} hint={hint('write')} />}
          {!onedrive && <Check checked={!!cfg.internal} onChange={(v) => set({ internal: v })} label={t('drives.internal')} hint={hint('internal')} data-drive-internal="" />}
          <Check checked={!!cfg.allowCopy} onChange={(v) => set({ allowCopy: v })} label={t('drives.allowCopy')} hint={hint('allowCopy')} />
          <Check checked={!!cfg.allowGuests} onChange={(v) => set({ allowGuests: v })} label={t('drives.allowGuests')} hint={hint('allowGuests')} />
          <Check checked={enabled} onChange={setEnabled} label={t('drives.enabled')} />
        </div>
        <Workspaces value={workspaces} onChange={setWorkspaces} label={t('drives.workspaces')} />
        {error && <Notice kind="error">{error}</Notice>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" busy={busy} data-drive-save="">{t('common.save')}</Button>
          {service && <Button variant="danger" onClick={() => void remove()}>{t('drives.remove')}</Button>}
          <Button onClick={onClose}>{t('common.close')}</Button>
        </div>
      </form>
      {service && <ServiceAccounts service={service} />}
    </Sheet>
  );
}

const rootsText = (roots: { label: string; ref: string }[]) => roots.map((r) => `${r.label} | ${r.ref}`).join('\n');
function parseRoots(text: string): { label: string; ref: string }[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const i = l.indexOf('|');
      return i < 0 ? { label: l, ref: l } : { label: l.slice(0, i).trim() || l.slice(i + 1).trim(), ref: l.slice(i + 1).trim() };
    });
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-6 space-y-3 border-t border-zinc-200 pt-4 dark:border-zinc-800">
      <h3 className="font-semibold">{title}</h3>
      {children}
    </section>
  );
}

/** Service accounts: Microsoft app access, a signed-in technical account, or user name + app password */
function ServiceAccounts({ service }: { service: DriveServiceDto }) {
  const key = ['admin', 'drives', service.id, 'accounts'];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<{ items: DriveAccountDto[] }>(`/api/admin/drives/${service.id}/accounts`) });
  const methods = service.kind === 'onedrive' ? (['app', 'oauth'] as const) : service.kind === 'opencloud' && service.config.signIn === 'oauth' ? (['password', 'oauth'] as const) : (['password'] as const);
  const [method, setMethod] = useState<'app' | 'oauth' | 'password'>(methods[0]);
  const [label, setLabel] = useState('');
  const [user, setUser] = useState('');
  const [pass, setPass] = useState('');
  const [roots, setRoots] = useState('');
  const [workspaces, setWorkspaces] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [edit, setEdit] = useState<DriveAccountDto | null>(null);
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: key });
    void queryClient.invalidateQueries({ queryKey: KEY });
  };
  async function add(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const parsed = parseRoots(roots);
      if (method === 'oauth') {
        await connectOAuth(service.id, { label: label.trim(), roots: parsed, workspaceIds: workspaces });
      } else {
        await api.post(`/api/admin/drives/${service.id}/accounts`, { opId: newOpId(), label: label.trim(), method, ...(method === 'password' ? { username: user.trim(), password: pass } : {}), roots: parsed, workspaceIds: workspaces });
        toast(t('drives.accountAdded'));
      }
      setLabel('');
      setUser('');
      setPass('');
      setRoots('');
      refresh();
    } catch (x) {
      setError(x instanceof ApiError && x.body.fieldErrors ? Object.values(x.body.fieldErrors).flat().join(' ') || x.message : err(x));
    } finally {
      setBusy(false);
    }
  }
  async function remove(a: DriveAccountDto) {
    if (!window.confirm(t('drives.removeAccountConfirm', { name: a.label }))) return;
    try {
      await api.post(`/api/admin/drive-accounts/${a.id}/remove`, { opId: newOpId() });
      refresh();
    } catch (x) {
      toast(err(x), { kind: 'error' });
    }
  }
  async function saveEdit(e: FormEvent) {
    e.preventDefault();
    if (!edit) return;
    try {
      await api.put(`/api/admin/drive-accounts/${edit.id}`, { opId: newOpId(), label: edit.label, roots: edit.roots ?? [], workspaceIds: edit.workspaceIds ?? null });
      setEdit(null);
      refresh();
    } catch (x) {
      toast(err(x), { kind: 'error' });
    }
  }
  return (
    <Section title={t('drives.serviceAccounts')}>
      <p className="text-sm text-zinc-500">{t('drives.serviceAccountsIntro')}</p>
      <ul className="space-y-2" data-drive-service-accounts="">
        {(q.data?.items ?? []).map((a) => (
          <li key={a.id} className="space-y-2 rounded-lg border border-zinc-200 px-3 py-2 text-sm dark:border-zinc-700">
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1">
                <span className="font-medium">{a.label}</span> <span className="text-zinc-500">· {a.account}</span>
                {!!a.roots?.length && <span className="block text-xs text-zinc-500">{a.roots.map((r) => r.label).join(', ')}</span>}
                {a.state !== 'ok' && <span className="block text-xs font-medium text-red-700 dark:text-red-400">{a.error ?? t('drives.reauth')}</span>}
              </span>
              <Button variant="ghost" onClick={() => setEdit(edit?.id === a.id ? null : a)}>{t('drives.edit')}</Button>
              <Button variant="ghost" onClick={() => void remove(a)}>{t('drives.remove')}</Button>
            </div>
            {edit?.id === a.id && (
              <form onSubmit={saveEdit} className="space-y-3">
                <Field label={t('drives.accountLabel')}><Input value={edit.label} onChange={(e) => setEdit({ ...edit, label: e.target.value })} required /></Field>
                <Field label={t('drives.roots')} hint={t(`drives.rootsHint.${service.kind}` as MessageKey)}>
                  <textarea className="min-h-20 w-full rounded-lg border border-zinc-300 bg-white p-2 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-900" value={rootsText(edit.roots ?? [])} onChange={(e) => setEdit({ ...edit, roots: parseRoots(e.target.value) })} />
                </Field>
                <Workspaces value={edit.workspaceIds ?? null} onChange={(v) => setEdit({ ...edit, workspaceIds: v })} label={t('drives.workspacesAccount')} />
                <Button type="submit" variant="primary">{t('common.save')}</Button>
              </form>
            )}
          </li>
        ))}
      </ul>
      <form onSubmit={add} className="space-y-3 rounded-lg bg-zinc-50 p-3 dark:bg-zinc-900" data-drive-account-form="">
        <p className="text-sm font-medium">{t('drives.addServiceAccount')}</p>
        {methods.length > 1 && (
          <fieldset className="space-y-1">
            {methods.map((m) => (
              <label key={m} className="flex items-start gap-2 text-sm">
                <input type="radio" className="mt-1" checked={method === m} onChange={() => setMethod(m)} data-drive-method={m} />
                <span>{t(`drives.method.${m}` as MessageKey)}<span className="block text-xs text-zinc-500">{t(`drives.methodHint.${m}` as MessageKey)}</span></span>
              </label>
            ))}
          </fieldset>
        )}
        <Field label={t('drives.accountLabel')}><Input value={label} onChange={(e) => setLabel(e.target.value)} required maxLength={80} placeholder={t('drives.accountLabelHint')} data-drive-account-label="" /></Field>
        {method === 'password' && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('drives.username')}><Input value={user} onChange={(e) => setUser(e.target.value)} autoComplete="off" required data-drive-account-user="" /></Field>
            <Field label={t('drives.appPassword')}><Input type="password" value={pass} onChange={(e) => setPass(e.target.value)} autoComplete="off" required data-drive-account-pass="" /></Field>
          </div>
        )}
        <Field label={t('drives.roots')} hint={t(`drives.rootsHint.${service.kind}` as MessageKey)}>
          <textarea className="min-h-20 w-full rounded-lg border border-zinc-300 bg-white p-2 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-900" value={roots} onChange={(e) => setRoots(e.target.value)} required={method === 'app'} data-drive-account-roots="" />
        </Field>
        <Workspaces value={workspaces} onChange={setWorkspaces} label={t('drives.workspacesAccount')} />
        {error && <Notice kind="error">{error}</Notice>}
        <Button type="submit" variant="primary" busy={busy} data-drive-account-add="">{method === 'oauth' ? t('drives.signInAccount') : t('drives.addAccount')}</Button>
      </form>
    </Section>
  );
}
