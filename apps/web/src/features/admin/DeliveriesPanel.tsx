import '../../i18n/deLazy.js';
import { useState, type FormEvent } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { DELIVERY_CHANNELS, DELIVERY_STATUSES, MAIL_KINDS, type DeliveryChannel, type DeliveryEntryDto, type DeliveryPageDto, type DeliveryStatus } from '@werft/contracts';
import { locale, t, type MessageKey } from '../../i18n/index.js';
import { api } from '../../platform/api.js';
import { Button, Card, Field, Input, Notice, Select } from '../../ui/ui.js';
import { useSaveLimits, useStorage } from './AdminLimits.js';

/** human label of a delivery kind: mail kinds have their own words, webhook rows show the event */
const kindLabel = (e: DeliveryEntryDto) => ((MAIL_KINDS as readonly string[]).includes(e.kind) ? t(`delivery.kind.${e.kind}` as MessageKey) : e.kind);

/**
 * ADR 0300: delivery log – instance (`/api/admin/deliveries`), one workspace, or the own mails (`/api/me/deliveries`,
 * `own`). Filters by period, channel, outcome and recipient; pages backwards; CSV/JSON export (recorded in the audit
 * log). The instance view also holds retention and the subject switch.
 */
export function DeliveriesPanel({ base, settings, own }: { base: string; settings?: boolean; own?: boolean }) {
  const [filter, setFilter] = useState<{ from: string; to: string; channel: '' | DeliveryChannel; status: '' | DeliveryStatus; recipient: string }>({ from: '', to: '', channel: '', status: '', recipient: '' });
  const [applied, setApplied] = useState(filter);
  const params = (extra: Record<string, string> = {}) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...applied, ...extra })) if (v) p.set(k, v);
    return p.toString();
  };
  const q = useInfiniteQuery({
    queryKey: ['deliveries', base, applied],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => api.get<DeliveryPageDto>(`${base}?${params(pageParam ? { before: String(pageParam) } : {})}`),
    getNextPageParam: (last) => last.next ?? undefined,
    // eingereihte Mails gehen meist binnen Sekunden raus – so lange nachsehen
    refetchInterval: (query) => (query.state.data?.pages[0]?.items.some((i) => i.status === 'queued') ? 4000 : false),
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setApplied(filter);
  };
  const list = (
    <>
      {q.error && <Notice kind="error">{q.error.message}</Notice>}
      {!q.isPending && !items.length && <p className="text-sm text-zinc-500">{t('delivery.empty')}</p>}
      <ul className="divide-y divide-zinc-100 text-sm dark:divide-zinc-800">
        {items.map((e) => <Row key={e.id} e={e} own={own} />)}
      </ul>
      {q.hasNextPage && <Button className="mt-3" busy={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{t('audit.more')}</Button>}
    </>
  );
  if (own) return <div className="space-y-3" data-deliveries="own"><p className="text-sm text-zinc-500">{t('delivery.introOwn', { days: q.data?.pages[0]?.retentionDays ?? '…' })}</p>{list}</div>;
  return (
    <div className="space-y-6" data-deliveries="">
      <Card>
        <h2 className="text-lg font-semibold">{t('delivery.title')}</h2>
        <p className="mt-1 text-sm text-zinc-500">{t(settings ? 'delivery.introInstance' : 'delivery.introWorkspace', { days: q.data?.pages[0]?.retentionDays ?? '…' })}</p>
        <form onSubmit={submit} className="mt-4 grid gap-3 sm:grid-cols-3">
          <Field label={t('audit.from')}><Input type="date" value={filter.from} onChange={(e) => setFilter({ ...filter, from: e.target.value })} /></Field>
          <Field label={t('audit.to')}><Input type="date" value={filter.to} onChange={(e) => setFilter({ ...filter, to: e.target.value })} /></Field>
          <Field label={t('delivery.recipient')}><Input value={filter.recipient} placeholder="name@firma.de" onChange={(e) => setFilter({ ...filter, recipient: e.target.value })} /></Field>
          <Field label={t('delivery.channel')}>
            <Select value={filter.channel} onChange={(e) => setFilter({ ...filter, channel: e.target.value as DeliveryChannel | '' })}>
              <option value="">{t('audit.all')}</option>
              {DELIVERY_CHANNELS.map((c) => <option key={c} value={c}>{t(`delivery.channel.${c}` as MessageKey)}</option>)}
            </Select>
          </Field>
          <Field label={t('delivery.status')}>
            <Select value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value as DeliveryStatus | '' })}>
              <option value="">{t('audit.all')}</option>
              {DELIVERY_STATUSES.map((s) => <option key={s} value={s}>{t(`delivery.status.${s}` as MessageKey)}</option>)}
            </Select>
          </Field>
          <div className="flex flex-wrap items-end gap-2 sm:col-span-3">
            <Button type="submit" variant="primary">{t('audit.apply')}</Button>
            <a className="inline-flex min-h-11 items-center rounded-lg border border-zinc-300 px-3 text-sm dark:border-zinc-700" href={`${base}/export?${params()}`} download>{t('audit.exportCsv')}</a>
            <a className="inline-flex min-h-11 items-center rounded-lg border border-zinc-300 px-3 text-sm dark:border-zinc-700" href={`${base}/export?${params({ format: 'json' })}`} download>{t('audit.exportJson')}</a>
          </div>
        </form>
      </Card>
      <Card>{list}</Card>
      {settings && <DeliverySettings />}
    </div>
  );
}

const STATUS_TONE: Record<DeliveryStatus, string> = {
  sent: 'text-emerald-700 dark:text-emerald-400',
  failed: 'text-red-700 dark:text-red-400',
  queued: 'text-zinc-600 dark:text-zinc-400',
  skipped: 'text-zinc-600 dark:text-zinc-400',
  logged: 'text-amber-700 dark:text-amber-400',
};

function Row({ e, own }: { e: DeliveryEntryDto; own?: boolean }) {
  const where = [e.workspaceName, e.projectName].filter(Boolean).join(' › ');
  const by = e.trigger === 'person' ? (e.actorEmail ?? t('delivery.trigger.person')) : t(`delivery.trigger.${e.trigger}` as MessageKey);
  return (
    <li className="space-y-1 py-2" data-delivery={e.kind} data-delivery-status={e.status}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="tabular-nums text-zinc-500">{new Date(e.at).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'medium' })}</span>
        <span className="rounded bg-zinc-100 px-2 text-xs dark:bg-zinc-800">{t(`delivery.channel.${e.channel}` as MessageKey)}</span>
        <span className="font-medium">{kindLabel(e)}</span>
        {!own && <span>{t('delivery.to', { to: e.recipient })}</span>}
        <span className={STATUS_TONE[e.status]}>{t(`delivery.status.${e.status}` as MessageKey)}{e.attempts > 1 ? ` · ${t('delivery.attempts', { n: e.attempts })}` : ''}</span>
      </div>
      <div className="flex flex-wrap gap-x-3 text-xs text-zinc-500">
        {where && <span>{where}</span>}
        {!own && <span>{t('delivery.by', { by })}</span>}
        {e.subject && <span>„{e.subject}“</span>}
        {e.error && <span className="text-red-700 dark:text-red-400">{e.error}</span>}
      </div>
    </li>
  );
}

function DeliverySettings() {
  const s = useStorage().data;
  const save = useSaveLimits();
  const [days, setDays] = useState<string | null>(null);
  const [subjects, setSubjects] = useState<boolean | null>(null);
  if (!s) return null;
  const d = s.deliveries;
  const value = days ?? (d.instanceDays ? String(d.instanceDays) : '');
  const n = value.trim() === '' ? null : Number(value);
  const ok = n === null || (Number.isInteger(n) && n >= 7 && n <= 3650);
  return (
    <Card>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (ok) void save.save(s.version, { deliveryDays: n }); }} data-delivery-settings="">
        <h2 className="text-lg font-semibold">{t('delivery.settings')}</h2>
        <p className="text-sm text-zinc-500">{t('delivery.retentionNow', { days: d.effectiveDays, entries: d.entries, server: d.serverDays })}</p>
        <Field label={t('audit.retentionDays')} hint={t('delivery.retentionHint')} error={ok ? undefined : t('delivery.retentionInvalid')}>
          <Input type="number" min={7} max={3650} className="max-w-40" value={value} placeholder={String(d.serverDays)} onChange={(e) => setDays(e.target.value)} />
        </Field>
        <Button type="submit" variant="primary" busy={save.busy} disabled={!ok || n === (d.instanceDays ?? null)}>{t('common.save')}</Button>
      </form>
      <div className="mt-6 space-y-2 border-t border-zinc-100 pt-4 dark:border-zinc-800">
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" className="mt-1 size-4" checked={subjects ?? d.subjects} disabled={d.subjectsSource === 'environment' || save.busy} onChange={(e) => { const v = e.target.checked; setSubjects(v); void save.save(s.version, { deliverySubjects: v }); }} data-delivery-subjects="" />
          <span>
            <span className="font-medium">{t('delivery.subjects')}</span>
            <span className="block text-zinc-500">{d.subjectsSource === 'environment' ? t('delivery.subjectsEnv') : t('delivery.subjectsHint')}</span>
          </span>
        </label>
      </div>
      {save.error && <Notice kind="error">{save.error}</Notice>}
    </Card>
  );
}
