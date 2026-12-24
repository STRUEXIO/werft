import '../../i18n/deLazy.js';
import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import type { MailPollResultDto, OperationsDto, PublicConfigDto, QuarantineReason } from '@werft/contracts';
import { formatWhen, t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { keys, queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Button, Card, Notice } from '../../ui/ui.js';
import { LoadError, ViewSkeleton } from '../../ui/Skeleton.js';

const KEY = ['admin', 'operations'] as const;
const recipe = (r: string) => t(`auto.r.${r}.name` as MessageKey);
const jobName = (k: string) => {
  const s = t(`ops.job.${k}` as MessageKey);
  return s.startsWith('ops.job.') ? k : s;
};
const reasonText = (r: QuarantineReason) => t(`ops.reason.${r}` as MessageKey);

/** Tatsächlich laufende Serverversion; beim Öffnen und nach einem Redeploy neu abrufbar. */
export function RuntimeVersionCard() {
  const config = useQuery({ queryKey: keys.config, queryFn: () => api.get<PublicConfigDto>('/api/config'), refetchOnMount: 'always', refetchInterval: 60_000 });
  return <Card>
    <section aria-labelledby="ops-version" data-ops-version="" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="ops-version" className="text-base font-semibold">{t('ops.version')}</h2>
        <Button variant="ghost" onClick={() => void config.refetch()} busy={config.isFetching}><RefreshCw size={16} aria-hidden />{t('ops.versionRefresh')}</Button>
      </div>
      {config.isError ? <LoadError onRetry={() => void config.refetch()} /> : config.isPending ? <p role="status">{t('common.loading')}</p> : <p data-runtime-version="" className="break-words text-2xl font-semibold tabular-nums">{t('ops.versionValue', { version: config.data.version })}</p>}
      <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('ops.versionHint')}</p>
    </section>
  </Card>;
}

/**
 * Betriebsansicht (ADR 0068): Zustand von Mail-Abruf, Quarantäne, Regeln und Aufträgen. Zeigt bewusst keine
 * Projektinhalte – nur Zähler, Zeiten, Arbeitsgruppen und Absender-Domains. Wer Einzelheiten braucht, geht als Mitglied
 * ins Projekt.
 */
export function OperationsPanel() {
  const data = useQuery({ queryKey: KEY, queryFn: () => api.get<OperationsDto>('/api/admin/operations'), refetchInterval: 60_000 });
  if (data.isPending) return <ViewSkeleton kind="cards" />;
  if (data.isError) return <Notice kind="error">{(data.error as Error).message}</Notice>;
  const d = data.data;
  return (
    <div className="space-y-4" data-operations="">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('ops.intro')}</p>
        <Button onClick={() => void data.refetch()} busy={data.isFetching}>
          <RefreshCw size={16} aria-hidden /> {t('ops.refresh')}
        </Button>
      </div>
      <MailCard d={d} />
      <QuarantineCard d={d} />
      <RulesCard d={d} />
      <JobsCard d={d} />
    </div>
  );
}

function Section({ title, state, children, id }: { title: string; state: 'ok' | 'warn' | 'off'; children: ReactNode; id: string }) {
  const badge = { ok: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200', warn: 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-100', off: 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300' }[state];
  return (
    <Card>
      <section aria-labelledby={`ops-${id}`} data-ops-section={id} data-state={state} className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id={`ops-${id}`} className="text-base font-semibold">
            {title}
          </h2>
          <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${badge}`}>{t(`ops.state.${state}` as MessageKey)}</span>
        </div>
        {children}
      </section>
    </Card>
  );
}

function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-zinc-500">{label}</dt>
      <dd className="break-words text-sm font-medium">{value}</dd>
    </div>
  );
}

function MailCard({ d }: { d: OperationsDto }) {
  const [busy, setBusy] = useState(false);
  const m = d.mail;
  if (!m.configured)
    return (
      <Section id="mail" title={t('ops.mail')} state="off">
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('ops.mailOff')}</p>
      </Section>
    );
  const poll = async () => {
    setBusy(true);
    try {
      const r = await api.post<MailPollResultDto>('/api/admin/operations/mail/poll', { opId: newOpId() });
      toast(r.ok ? t('ops.polled', { n: String(r.seen) }) : t('ops.pollFailed', { error: r.error ?? '' }), { kind: r.ok ? 'success' : 'error' });
      await queryClient.invalidateQueries({ queryKey: KEY });
    } catch (e) {
      toast(e instanceof ApiError ? e.message : String(e), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  };
  const last = m.lastPoll;
  const results = last ? Object.entries(last.results).map(([k, n]) => `${t(`ops.result.${k}` as MessageKey)}: ${n}`).join(' · ') : '';
  return (
    <Section id="mail" title={t('ops.mail')} state={last && !last.ok ? 'warn' : 'ok'}>
      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Stat label={t('ops.address')} value={m.address} />
        <Stat label={t('ops.server')} value={m.server} />
        <Stat label={t('ops.interval')} value={t('ops.everySeconds', { n: String(m.pollSeconds) })} />
        <Stat label={t('ops.lastPoll')} value={last ? `${formatWhen(last.at)} – ${last.ok ? t('ops.pollOk', { n: String(last.seen) }) : t('ops.pollError')}` : t('ops.never')} />
        {m.lastSuccessAt && (!last || !last.ok) && <Stat label={t('ops.lastSuccess')} value={formatWhen(m.lastSuccessAt)} />}
      </dl>
      {last && !last.ok && last.error && <Notice kind="error">{last.error}</Notice>}
      {results && <p className="text-sm text-zinc-600 dark:text-zinc-400">{results}</p>}
      <p className="text-xs text-zinc-500">{t('ops.mailHint')}</p>
      <Button onClick={() => void poll()} busy={busy}>
        {t('ops.pollNow')}
      </Button>
    </Section>
  );
}

function QuarantineCard({ d }: { d: OperationsDto }) {
  const q = d.quarantine;
  const [busy, setBusy] = useState<string | null>(null);
  const discard = async (id: string) => {
    setBusy(id);
    try {
      await api.del(`/api/admin/operations/quarantine/${id}`, { opId: newOpId() });
      await queryClient.invalidateQueries({ queryKey: KEY });
    } catch (e) {
      toast(e instanceof ApiError ? e.message : String(e), { kind: 'error' });
    } finally {
      setBusy(null);
    }
  };
  return (
    <Section id="quarantine" title={t('ops.quarantine')} state={q.total ? 'warn' : 'ok'}>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('ops.quarantineHint', { days: String(q.retentionDays) })}</p>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {(Object.keys(q.byReason) as QuarantineReason[]).map((r) => (
          <Stat key={r} label={reasonText(r)} value={q.byReason[r]} />
        ))}
      </dl>
      {q.items.length > 0 && (
        <ul className="divide-y divide-zinc-100 dark:divide-zinc-800" aria-label={t('ops.quarantineList')}>
          {q.items.map((i) => (
            <li key={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2" data-quarantine={i.id}>
              <div className="min-w-0 flex-1 text-sm">
                <span className="font-medium">{reasonText(i.reason)}</span>
                <span className="text-zinc-500"> · {formatWhen(i.at)}</span>
                {i.senderDomain && <span className="text-zinc-500"> · {t('ops.from', { domain: i.senderDomain })}</span>}
                {i.detail && <p className="break-words text-xs text-zinc-500">{i.detail}</p>}
              </div>
              <Button onClick={() => void discard(i.id)} busy={busy === i.id} aria-label={t('ops.discardOf', { when: formatWhen(i.at) })}>
                {t('ops.discard')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function RulesCard({ d }: { d: OperationsDto }) {
  const a = d.automations;
  return (
    <Section id="rules" title={t('ops.rules')} state={a.rules.error || a.runs.failed ? 'warn' : 'ok'}>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Stat label={t('ops.rulesActive')} value={a.rules.active} />
        <Stat label={t('ops.rulesPaused')} value={a.rules.paused} />
        <Stat label={t('ops.rulesError')} value={a.rules.error} />
        <Stat label={t('ops.runsDone')} value={a.runs.done} />
        <Stat label={t('ops.runsSkipped')} value={a.runs.skipped} />
        <Stat label={t('ops.runsFailed')} value={a.runs.failed} />
      </dl>
      {a.errorRules.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold">{t('ops.errorRules')}</h3>
          <ul className="mt-1 space-y-1 text-sm" data-error-rules="">
            {a.errorRules.map((r) => (
              <li key={r.id} className="break-words">
                <span className="font-medium">{r.workspace}</span> · {recipe(r.recipe)} · {formatWhen(r.since)}
                {r.problem && <span className="text-zinc-500"> – {r.problem}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {a.failedRuns.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold">{t('ops.failedRuns')}</h3>
          <ul className="mt-1 space-y-1 text-sm">
            {a.failedRuns.map((r) => (
              <li key={`${r.workspace}-${r.recipe}`} className="break-words">
                <span className="font-medium">{r.workspace}</span> · {recipe(r.recipe)} · {t('ops.times', { n: String(r.count) })} · {formatWhen(r.lastAt)}
              </li>
            ))}
          </ul>
        </div>
      )}
      {(a.errorRules.length > 0 || a.failedRuns.length > 0) && <p className="text-xs text-zinc-500">{t('ops.rulesHint')}</p>}
    </Section>
  );
}

function JobsCard({ d }: { d: OperationsDto }) {
  const j = d.jobs;
  return (
    <Section id="jobs" title={t('ops.jobs')} state={j.failed.length ? 'warn' : 'ok'}>
      <dl className="grid grid-cols-2 gap-3">
        <Stat label={t('ops.jobsPending')} value={j.pending} />
        <Stat label={t('ops.jobsRunning')} value={j.running} />
      </dl>
      {j.failed.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold">{t('ops.jobsFailed')}</h3>
          <ul className="mt-1 space-y-2 text-sm" data-failed-jobs="">
            {j.failed.map((f) => (
              <li key={f.kind} className="break-words">
                <span className="font-medium">{jobName(f.kind)}</span> · {t('ops.times', { n: String(f.count) })} · {formatWhen(f.lastAt)}
                {f.lastError && <p className="text-xs text-zinc-500">{f.lastError}</p>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Section>
  );
}
