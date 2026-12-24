import '../../i18n/deLazy.js';
import { useState, type FormEvent } from 'react';
import type { DriveKind, DriveSignIn } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, newOpId } from '../../platform/api.js';
import { toast } from '../../platform/toast.js';
import { Button, Input, Notice } from '../../ui/ui.js';
import { connectOAuth, errorText, kindLabel, refreshDrives } from './drives.js';

type Service = { id: string; kind: DriveKind; name: string; signIn: DriveSignIn };

/** ADR 0363: connect an own account – the provider's sign-in page, or user name and app password */
export function DriveConnect({ service, onDone, reconnect }: { service: Service; onDone?: () => void; reconnect?: boolean }) {
  const [open, setOpen] = useState(false);
  const [user, setUser] = useState('');
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const label = reconnect ? t('drives.reconnect') : t('drives.connectTo', { name: service.name });
  if (service.signIn === 'oauth')
    return (
      <Button
        busy={busy}
        data-drive-connect={service.id}
        onClick={() => {
          setBusy(true);
          void connectOAuth(service.id).finally(() => {
            setBusy(false);
            onDone?.();
          });
        }}
      >
        {label}
      </Button>
    );
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.post(`/api/me/drives/${service.id}/password`, { opId: newOpId(), username: user.trim(), password: pass });
      setPass('');
      setOpen(false);
      refreshDrives();
      toast(t('drives.connected', { name: service.name }));
      onDone?.();
    } catch (x) {
      setError(errorText(x));
    } finally {
      setBusy(false);
    }
  }
  if (!open)
    return (
      <Button onClick={() => setOpen(true)} data-drive-connect={service.id}>
        {label}
      </Button>
    );
  return (
    <form onSubmit={submit} className="w-full space-y-3 rounded-lg border border-zinc-200 p-3 dark:border-zinc-700" data-drive-password="">
      <p className="text-sm font-medium">{t('drives.connectTo', { name: service.name })}</p>
      <p className="text-xs text-zinc-500">{t(service.kind === 'opencloud' ? 'drives.appTokenHint.opencloud' : service.kind === 'nextcloud' ? 'drives.appTokenHint.nextcloud' : 'drives.appTokenHint.webdav', { kind: kindLabel(service.kind) })}</p>
      <label className="block space-y-1">
        <span className="text-sm">{t('drives.username')}</span>
        <Input value={user} onChange={(e) => setUser(e.target.value)} autoComplete="username" required autoFocus data-drive-user="" />
      </label>
      <label className="block space-y-1">
        <span className="text-sm">{t('drives.appPassword')}</span>
        <Input type="password" value={pass} onChange={(e) => setPass(e.target.value)} autoComplete="off" required data-drive-pass="" />
      </label>
      {error && <Notice kind="error">{error}</Notice>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" busy={busy}>
          {t('drives.connect')}
        </Button>
        <Button type="button" onClick={() => setOpen(false)}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  );
}
