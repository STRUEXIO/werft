import '../../i18n/deLazy.js';
import { useEffect, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { SECURITY_ALERTS, type SecurityAlert, type SecurityAlertsDto, type SecurityAlertsSettings } from '@werft/contracts';
import { t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Button, Card, Field, Input, Notice } from '../../ui/ui.js';

const KEY = ['admin', 'security-alerts'];

/** ADR 0302: security alerts by mail – events, threshold, further recipients, test mail (environment variables win) */
export function SecurityAlertsCard() {
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<SecurityAlertsDto>('/api/admin/security-alerts') });
  const d = q.data;
  const [s, setS] = useState<SecurityAlertsSettings | null>(null);
  const [extra, setExtra] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (d) {
      setS(d.settings);
      setExtra(d.settings.extraRecipients.join(', '));
    }
  }, [d]);
  if (!d || !s) return null;
  const envOn = d.enabledSource === 'environment';
  const envTo = d.recipientsSource === 'environment';
  const toggle = (e: SecurityAlert) => setS({ ...s, events: s.events.includes(e) ? s.events.filter((x) => x !== e) : [...s.events, e] });
  async function run(fn: () => Promise<unknown>, ok: string) {
    setBusy(true);
    try {
      await fn();
      void queryClient.invalidateQueries({ queryKey: KEY });
      toast(ok, { kind: 'success' });
    } catch (x) {
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  function save(e: FormEvent) {
    e.preventDefault();
    const extraRecipients = envTo ? d!.settings.extraRecipients : extra.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
    void run(() => api.put('/api/admin/security-alerts', { opId: newOpId(), expectedVersion: d!.version, settings: { ...s!, extraRecipients } }), t('alerts.saved'));
  }
  return (
    <Card>
      <form className="space-y-4" onSubmit={save} data-security-alerts={s.enabled ? 'on' : 'off'}>
        <div>
          <h2 className="text-lg font-semibold">{t('alerts.title')}</h2>
          <p className="text-sm text-zinc-500">{t('alerts.intro')}</p>
        </div>
        {!d.mailConfigured && <Notice kind="info">{t('alerts.noMail')}</Notice>}
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" className="mt-1 size-4" checked={s.enabled} disabled={envOn} onChange={(e) => setS({ ...s, enabled: e.target.checked })} data-alerts-enabled="" />
          <span>
            <span className="font-medium">{t('alerts.enabled')}</span>
            {envOn && <span className="block text-zinc-500">{t('alerts.envOn')}</span>}
          </span>
        </label>
        <fieldset className="space-y-2" disabled={!s.enabled}>
          <legend className="text-sm font-medium">{t('alerts.events')}</legend>
          {SECURITY_ALERTS.map((e) => (
            <label key={e} className="flex items-start gap-3 text-sm">
              <input type="checkbox" className="mt-1 size-4" checked={s.events.includes(e)} onChange={() => toggle(e)} data-alert-event={e} />
              <span>
                <span>{t(`alerts.event.${e}` as MessageKey)}</span>
                <span className="block text-zinc-500">{t(`alerts.eventHint.${e}` as MessageKey)}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('alerts.threshold')} hint={t('alerts.thresholdHint')}>
            <Input type="number" min={3} max={1000} className="max-w-32" value={s.failedThreshold} onChange={(e) => setS({ ...s, failedThreshold: Math.max(3, Number(e.target.value) || 3) })} data-alerts-threshold="" />
          </Field>
          <Field label={t('alerts.extra')} hint={envTo ? t('alerts.envTo') : t('alerts.extraHint')}>
            <Input value={extra} disabled={envTo} placeholder="security@firma.de" onChange={(e) => setExtra(e.target.value)} data-alerts-extra="" />
          </Field>
        </div>
        <p className="text-sm text-zinc-500" data-alerts-admins="">{t('alerts.admins', { list: d.admins.join(', ') || '–' })}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" busy={busy}>{t('common.save')}</Button>
          <Button type="button" disabled={busy} onClick={() => void run(() => api.post('/api/admin/security-alerts/test', { opId: newOpId() }), t('alerts.testSent'))}>{t('alerts.test')}</Button>
        </div>
      </form>
    </Card>
  );
}
