import '../../i18n/deLazy.js';
import { useEffect, useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { TimeBillingDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Button, Field, Input, Select } from '../../ui/ui.js';
import { Section } from '../../ui/Tool.js';

type Billing = TimeBillingDto & { suggestions: { customers: string[]; costCenters: string[] } };

/** F12 (ADR 0288): customer, cost centre and billable flag – the lead edits, members read */
export function TimeBilling({ pid, lead }: { pid: string; lead: boolean }) {
  const key = ['time-billing', pid];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<Billing>(`/api/projects/${pid}/time-billing`) });
  const [customer, setCustomer] = useState('');
  const [cost, setCost] = useState('');
  const [billable, setBillable] = useState(false);
  // ADR 0344: hour budget per month and warning threshold
  const [quota, setQuota] = useState('');
  const [alert, setAlert] = useState('80');
  const [busy, setBusy] = useState(false);
  const ids = useId();
  useEffect(() => {
    if (q.data) {
      setCustomer(q.data.customer ?? '');
      setCost(q.data.costCenter ?? '');
      setBillable(q.data.billable);
      setQuota(q.data.quotaHours === null ? '' : String(q.data.quotaHours).replace('.', ','));
      setAlert(String(q.data.quotaAlert));
    }
  }, [q.data]);
  const d = q.data;
  if (!d) return null;
  if (!lead && !d.customer && !d.costCenter) return null;
  const quotaHours = quota.trim() ? Math.round(Number(quota.replace(',', '.')) * 4) / 4 : null;
  const quotaBad = quotaHours !== null && (!Number.isFinite(quotaHours) || quotaHours < 0.5);
  const changed = customer.trim() !== (d.customer ?? '') || cost.trim() !== (d.costCenter ?? '') || billable !== d.billable || quotaHours !== d.quotaHours || Number(alert) !== d.quotaAlert;
  async function save() {
    setBusy(true);
    try {
      await api.put(`/api/projects/${pid}/time-billing`, { opId: newOpId(), customer: customer.trim() || null, costCenter: cost.trim() || null, billable, quotaHours, quotaAlert: Number(alert) });
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'time'] });
      toast(t('billing.saved'));
      void queryClient.invalidateQueries({ queryKey: key });
    } catch (x) {
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Section title={t('billing.title')} data-time-billing="">
      {lead ? (
        <form className="grid gap-3 sm:grid-cols-2 sm:items-end lg:grid-cols-[1fr_1fr_auto]" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <Field label={t('billing.customer')}>
            <Input value={customer} maxLength={120} list={`${ids}-c`} onChange={(e) => setCustomer(e.target.value)} data-billing-customer="" />
          </Field>
          <datalist id={`${ids}-c`}>{d.suggestions.customers.map((c) => <option key={c} value={c} />)}</datalist>
          <Field label={t('billing.costCenter')}>
            <Input value={cost} maxLength={60} list={`${ids}-k`} onChange={(e) => setCost(e.target.value)} data-billing-cost="" />
          </Field>
          <datalist id={`${ids}-k`}>{d.suggestions.costCenters.map((c) => <option key={c} value={c} />)}</datalist>
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" className="size-4" checked={billable} onChange={(e) => setBillable(e.target.checked)} data-billing-billable="" />
            {t('billing.billable')}
          </label>
          <Field label={t('quota.hours')} hint={t('quota.hoursHint')}>
            <Input value={quota} inputMode="decimal" placeholder={t('quota.none')} onChange={(e) => setQuota(e.target.value)} data-billing-quota="" />
          </Field>
          <Field label={t('quota.alertLabel')}>
            <Select value={alert} onChange={(e) => setAlert(e.target.value)} disabled={!quota.trim()} data-billing-alert="">
              {[50, 60, 70, 75, 80, 85, 90, 95, 100].map((n) => (
                <option key={n} value={n}>{n} %</option>
              ))}
            </Select>
          </Field>
          <Button type="submit" variant="primary" busy={busy} disabled={!changed || quotaBad}>{t('common.save')}</Button>
        </form>
      ) : (
        <p className="text-sm">
          {t('billing.readonly', { customer: d.customer ?? '—', costCenter: d.costCenter ?? '—', billable: t(d.billable ? 'billing.yes' : 'billing.no') })}
          {d.quotaHours !== null && ` · ${t('quota.readonly', { n: String(d.quotaHours).replace('.', ',') })}`}
        </p>
      )}
      <p className="mt-2 text-xs text-zinc-500">{t('billing.hint')}</p>
    </Section>
  );
}
