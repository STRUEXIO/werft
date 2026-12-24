import '../../i18n/deLazy.js';
import { useState, type FormEvent } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { AUDIT_GROUPS, type AuditEntryDto, type AuditGroup, type AuditPageDto } from '@werft/contracts';
import { locale, t } from '../../i18n/index.js';
import { api } from '../../platform/api.js';
import { Button, Card, Field, Input, Notice, Select } from '../../ui/ui.js';
import { useSaveLimits, useStorage } from './AdminLimits.js';
import { SecurityAlertsCard } from './SecurityAlertsCard.js';

const GROUP_OF: [AuditGroup, RegExp][] = [
  ['auth', /^(auth|mail)\./],
  ['export', /^export\./],
  ['approvals', /^approval\./],
  ['finance', /^(time\.(rate|billing)|budget\.)/],
  ['settings', /^(identity|instance|admin|appearance|user|automation|workspace\.(create|update))/],
  ['data', /^(project\.(create|workspace|purge|trash|untrash|duplicate)|workspace\.purge|task\.import|pages\.import|intake\.retention)/],
  ['access', /./],
];
const groupOf = (a: string) => GROUP_OF.find(([, r]) => r.test(a))![0];

/**
 * ADR 0281: audit log – instance (`/api/admin/audit`) or one workspace. Filters by period, area and person; pages
 * backwards; exports CSV (Excel) or JSON lines with the same filters. Every export is recorded itself.
 */
export function AuditPanel({ base, retention }: { base: string; retention?: boolean }) {
  const [filter, setFilter] = useState<{ from: string; to: string; group: '' | AuditGroup; actor: string }>({ from: '', to: '', group: '', actor: '' });
  const [applied, setApplied] = useState(filter);
  const params = (extra: Record<string, string> = {}) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...applied, ...extra })) if (v) p.set(k, v);
    return p.toString();
  };
  const q = useInfiniteQuery({
    queryKey: ['audit', base, applied],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => api.get<AuditPageDto>(`${base}?${params(pageParam ? { before: String(pageParam) } : {})}`),
    getNextPageParam: (last) => last.next ?? undefined,
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setApplied(filter);
  };
  return (
    <div className="space-y-6" data-audit="">
      <Card>
        <h2 className="text-lg font-semibold">{t('audit.title')}</h2>
        <p className="mt-1 text-sm text-zinc-500">{t(retention ? 'audit.introInstance' : 'audit.introWorkspace', { days: q.data?.pages[0]?.retentionDays ?? '…' })}</p>
        <form onSubmit={submit} className="mt-4 grid gap-3 sm:grid-cols-4">
          <Field label={t('audit.from')}><Input type="date" value={filter.from} onChange={(e) => setFilter({ ...filter, from: e.target.value })} /></Field>
          <Field label={t('audit.to')}><Input type="date" value={filter.to} onChange={(e) => setFilter({ ...filter, to: e.target.value })} /></Field>
          <Field label={t('audit.group')}>
            <Select value={filter.group} onChange={(e) => setFilter({ ...filter, group: e.target.value as AuditGroup | '' })}>
              <option value="">{t('audit.all')}</option>
              {AUDIT_GROUPS.map((g) => <option key={g} value={g}>{t(`audit.group.${g}` as 'audit.group.auth')}</option>)}
            </Select>
          </Field>
          <Field label={t('audit.actor')}><Input value={filter.actor} placeholder="name@firma.de" onChange={(e) => setFilter({ ...filter, actor: e.target.value })} /></Field>
          <div className="flex flex-wrap gap-2 sm:col-span-4">
            <Button type="submit" variant="primary">{t('audit.apply')}</Button>
            <a className="inline-flex min-h-11 items-center rounded-lg border border-zinc-300 px-3 text-sm dark:border-zinc-700" href={`${base}/export?${params()}`} download>{t('audit.exportCsv')}</a>
            <a className="inline-flex min-h-11 items-center rounded-lg border border-zinc-300 px-3 text-sm dark:border-zinc-700" href={`${base}/export?${params({ format: 'json' })}`} download>{t('audit.exportJson')}</a>
          </div>
        </form>
      </Card>
      <Card>
        {q.error && <Notice kind="error">{q.error.message}</Notice>}
        {!q.isPending && !items.length && <p className="text-sm text-zinc-500">{t('audit.empty')}</p>}
        <ul className="divide-y divide-zinc-100 text-sm dark:divide-zinc-800">
          {items.map((e) => <Row key={e.id} e={e} />)}
        </ul>
        {q.hasNextPage && <Button className="mt-3" busy={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{t('audit.more')}</Button>}
      </Card>
      {retention && <SecurityAlertsCard />}
      {retention && <AuditRetention />}
    </div>
  );
}

function Row({ e }: { e: AuditEntryDto }) {
  const [open, setOpen] = useState(false);
  const where = [e.workspaceName, e.projectName].filter(Boolean).join(' › ');
  return (
    <li className="py-2" data-audit-action={e.action}>
      <button type="button" className="flex w-full flex-wrap items-baseline gap-x-3 gap-y-1 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="tabular-nums text-zinc-500">{new Date(e.at).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'medium' })}</span>
        <span className="rounded bg-zinc-100 px-2 text-xs dark:bg-zinc-800">{t(`audit.group.${groupOf(e.action)}` as 'audit.group.auth')}</span>
        <code className="font-medium">{e.action}</code>
        <span>{e.actorEmail ?? t('audit.system')}</span>
        {where && <span className="text-zinc-500">{where}</span>}
        <span className="text-xs text-zinc-500">{[e.via, e.ip].filter(Boolean).join(' · ')}</span>
      </button>
      {open && <pre className="mt-2 overflow-x-auto rounded bg-zinc-50 p-2 text-xs dark:bg-zinc-900">{JSON.stringify({ target: e.target, detail: e.detail }, null, 2)}</pre>}
    </li>
  );
}

function AuditRetention() {
  const s = useStorage().data;
  const save = useSaveLimits();
  const [days, setDays] = useState<string | null>(null);
  if (!s) return null;
  const value = days ?? (s.audit.instanceDays ? String(s.audit.instanceDays) : '');
  const n = value.trim() === '' ? null : Number(value);
  const ok = n === null || (Number.isInteger(n) && n >= 30 && n <= 3650);
  return (
    <Card>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (ok) void save.save(s.version, { auditDays: n }); }}>
        <h2 className="text-lg font-semibold">{t('audit.retention')}</h2>
        <p className="text-sm text-zinc-500">{t('audit.retentionNow', { days: s.audit.effectiveDays, entries: s.audit.entries, server: s.audit.serverDays })}</p>
        <Field label={t('audit.retentionDays')} hint={t('audit.retentionHint')} error={ok ? undefined : t('audit.retentionInvalid')}>
          <Input type="number" min={30} max={3650} className="max-w-40" value={value} placeholder={String(s.audit.serverDays)} onChange={(e) => setDays(e.target.value)} />
        </Field>
        {save.error && <Notice kind="error">{save.error}</Notice>}
        <Button type="submit" variant="primary" busy={save.busy} disabled={!ok || n === (s.audit.instanceDays ?? null)}>{t('common.save')}</Button>
      </form>
    </Card>
  );
}
