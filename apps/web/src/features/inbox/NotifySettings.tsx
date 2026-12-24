import '../../i18n/deLazy.js';
import { useEffect, useState } from 'react';
import { BellRing, Smartphone, X } from 'lucide-react';
import { DIGEST_MODES, type NotifyPrefsDto } from '@werft/contracts';
import { formatWhen, t, type MessageKey } from '../../i18n/index.js';
import { api, newOpId } from '../../platform/api.js';
import { keys, queryClient, useNotifyPrefs } from '../../platform/queries.js';
import { currentSubscription, disablePush, enablePush, permission, pushSupport } from '../../platform/push.js';
import { toast } from '../../platform/toast.js';
import { Button, Notice } from '../../ui/ui.js';
import { NotificationRules } from './NotificationRules.js';
import { setNotifyPrefs } from './notifyActions.js';

/**
 * „Benachrichtigungen einstellen“ (P23) – im Eingang, kein eigener Ort (Insel-Prinzip): E-Mail-Zusammenfassung,
 * Push auf diesem Gerät und Liste der Geräte.
 */
export function NotifySettings() {
  const q = useNotifyPrefs();
  const p = q.data;
  if (!p) return <p className="text-sm text-zinc-500">{t('common.loading')}</p>;
  return (
    <div className="space-y-6">
      {p.adminSet && <Notice>{t('notify.adminSet', { when: formatWhen(p.adminSet.at), by: p.adminSet.by ?? t('notify.adminUnknown') })}</Notice>}
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{t('notify.digest')}</legend>
        <p className="text-sm text-zinc-500">{t('notify.digestHint')}</p>
        {DIGEST_MODES.map((m) => (
          <label key={m} className="flex min-h-11 items-center gap-3 text-sm">
            <input type="radio" name="digest" checked={p.digest === m} onChange={() => setNotifyPrefs(p, { digest: m })} className="size-4 accent-[var(--color-accent)]" />
            {t(`notify.digest.${m}` as MessageKey)}
          </label>
        ))}
        {!p.mailEnabled && <Notice>{t('notify.noMail')}</Notice>}
      </fieldset>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{t('notify.push')}</legend>
        <p className="text-sm text-zinc-500">{t('notify.pushHint')}</p>
        <ThisDevice prefs={p} />
        {p.devices.length > 0 && (
          <>
            <Devices prefs={p} />
          </>
        )}
      </fieldset>
      <NotificationRules data={p} />
    </div>
  );
}

function ThisDevice({ prefs }: { prefs: NotifyPrefsDto }) {
  const support = pushSupport();
  const [endpoint, setEndpoint] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void currentSubscription()
      .then((s) => setEndpoint(s?.endpoint ?? null))
      .catch(() => setEndpoint(null));
  }, [prefs.devices.length]);
  if (support === 'install') return <Notice>{t('notify.install')}</Notice>;
  if (support === 'unsupported') return <p className="text-sm text-zinc-500">{t('notify.unsupported')}</p>;
  if (endpoint === undefined) return null;
  // Auf diesem Gerät an, wenn das Abo besteht (der Server kennt den Endpunkt; wir zeigen ihn nicht)
  const on = !!endpoint && prefs.devices.length > 0;
  async function enable() {
    setBusy(true);
    try {
      const r = await enablePush(prefs.vapidKey);
      queryClient.setQueryData(keys.notifyPrefs, r);
      setEndpoint((await currentSubscription())?.endpoint ?? null);
    } catch (e) {
      if (permission() === 'denied' || (e as Error).message === 'denied') toast(t('notify.denied'), { kind: 'error', ms: 10_000 });
      else toast(t('notify.failed', { message: (e as Error).message }), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  async function disable() {
    setBusy(true);
    const r = await disablePush();
    if (r) queryClient.setQueryData(keys.notifyPrefs, r);
    else void queryClient.invalidateQueries({ queryKey: keys.notifyPrefs });
    setEndpoint(null);
    setBusy(false);
  }
  return on ? (
    <div className="flex flex-wrap items-center gap-3 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-100">
      <BellRing className="size-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">{t('notify.enabledHere')}</span>
      <Button variant="secondary" onClick={() => void disable()} busy={busy}>
        {t('notify.disable')}
      </Button>
    </div>
  ) : (
    <div className="space-y-2">
      {permission() === 'denied' && <Notice kind="error">{t('notify.denied')}</Notice>}
      <Button onClick={() => void enable()} busy={busy} disabled={permission() === 'denied'}>
        <BellRing className="size-4" aria-hidden />
        {t('notify.enable')}
      </Button>
    </div>
  );
}

function Devices({ prefs }: { prefs: NotifyPrefsDto }) {
  async function remove(id: string) {
    const opId = newOpId();
    try {
      queryClient.setQueryData(keys.notifyPrefs, await api.post<NotifyPrefsDto>('/api/me/push/remove', { opId, id }));
    } catch (e) {
      toast((e as Error).message, { kind: 'error' });
    }
  }
  return (
    <div className="space-y-1 pt-2">
      <h3 className="text-sm font-medium">{t('notify.devices')}</h3>
      <ul className="space-y-1">
        {prefs.devices.map((d) => (
          <li key={d.id} className="flex min-h-11 items-center gap-3 text-sm">
            <Smartphone className="size-4 shrink-0 text-zinc-500" aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block truncate">{d.label}</span>
              <span className="block text-xs text-zinc-500">{d.lastUsedAt ? t('notify.lastUsed', { when: formatWhen(d.lastUsedAt) }) : t('notify.never')}</span>
            </span>
            <button
              type="button"
              aria-label={t('notify.removeDevice', { label: d.label })}
              onClick={() => void remove(d.id)}
              className="grid size-11 place-items-center rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
            >
              <X className="size-4" aria-hidden />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
