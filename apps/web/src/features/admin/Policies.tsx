import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatBytes } from '@werft/domain';
import { POLICY_KEYS, type Policies, type PoliciesDto, type PolicyKey, type WorkspaceOverviewDto } from '@werft/contracts';
import { formatWhen, t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Button, Card, Notice } from '../../ui/ui.js';

const label = (k: PolicyKey) => t(`policy.${k}` as 'policy.guests');
const hint = (k: PolicyKey) => t(`policy.${k}.hint` as 'policy.guests.hint');

/**
 * F7, ADR 0282: switch outward-facing features off – instance (`/api/admin/policies`) or one workspace
 * (`/api/workspaces/:id/policies`). A workspace can only be stricter: what the instance switched off stays off.
 */
export function PolicyEditor({ url, title, intro }: { url: string; title: string; intro: string }) {
  const q = useQuery({ queryKey: ['policies', url], queryFn: () => api.get<PoliciesDto>(url) });
  const [draft, setDraft] = useState<Policies | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const d = q.data;
  if (!d) return q.error ? <Notice kind="error">{q.error.message}</Notice> : null;
  const own = d.workspace ?? d.instance;
  const value = (k: PolicyKey) => (draft ? draft[k] !== false : own[k]);
  const changed = !!draft && POLICY_KEYS.some((k) => value(k) !== own[k]);
  async function save() {
    setBusy(true); setError(null);
    try {
      const policies = Object.fromEntries(POLICY_KEYS.filter((k) => !value(k)).map((k) => [k, false]));
      await api.put(url, { opId: newOpId(), expectedVersion: d!.version, policies });
      setDraft(null);
      toast(t('policy.saved'));
      void queryClient.invalidateQueries({ queryKey: ['policies'] });
      void queryClient.invalidateQueries({ queryKey: ['admin', 'workspace-overview'] });
    } catch (x) {
      setError(x instanceof ApiError && x.code === 'version_conflict' ? t('policy.conflict') : x instanceof Error ? x.message : t('error.generic'));
      void q.refetch();
    } finally { setBusy(false); }
  }
  return (
    <Card>
      <div className="space-y-3" data-policies={d.workspace ? 'workspace' : 'instance'}>
        <h2 className="text-lg font-semibold">{title}</h2>
        <p className="text-sm text-zinc-500">{intro}</p>
        <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
          {POLICY_KEYS.map((k) => {
            const locked = !!d.workspace && !d.instance[k];
            return (
              <li key={k} className="py-2">
                <label className="flex min-h-11 items-start gap-3">
                  <input type="checkbox" className="mt-1 size-5" checked={!locked && value(k)} disabled={locked || busy} onChange={(e) => setDraft({ ...Object.fromEntries(POLICY_KEYS.map((x) => [x, value(x)])), [k]: e.target.checked })} data-policy={k} />
                  <span>
                    <span className="block text-sm font-medium">{label(k)}</span>
                    <span className="block text-xs text-zinc-500">{locked ? t('policy.lockedByInstance') : hint(k)}</span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
        <p className="text-xs text-zinc-500">{t('policy.effectNote')}</p>
        {error && <Notice kind="error">{error}</Notice>}
        <div className="flex gap-2">
          <Button variant="primary" busy={busy} disabled={!changed} onClick={() => void save()}>{t('common.save')}</Button>
          {changed && <Button onClick={() => setDraft(null)}>{t('common.cancel')}</Button>}
        </div>
      </div>
    </Card>
  );
}

/** Console: every workspace with metadata (no content); policies per workspace */
export function WorkspaceConsole() {
  const q = useQuery({ queryKey: ['admin', 'workspace-overview'], queryFn: () => api.get<{ items: WorkspaceOverviewDto[] }>('/api/admin/workspace-overview') });
  const [open, setOpen] = useState<string | null>(null);
  if (!q.data) return q.error ? <Notice kind="error">{q.error.message}</Notice> : null;
  return (
    <Card>
      <h2 className="text-lg font-semibold">{t('console.title')}</h2>
      <p className="mt-1 text-sm text-zinc-500">{t('console.intro')}</p>
      <ul className="mt-3 divide-y divide-zinc-100 dark:divide-zinc-800" data-console="">
        {q.data.items.map((w) => {
          const off = POLICY_KEYS.filter((k) => !w.policies[k]);
          return (
            <li key={w.id} className="py-3" data-console-workspace={w.slug}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-medium">{w.name} {w.archivedAt && <span className="text-xs text-zinc-500">· {t('console.archived')}</span>}</span>
                <code className="text-xs text-zinc-500">{w.slug}</code>
              </div>
              <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                {t('console.counts', { members: w.members, suspended: w.suspended, guests: w.guests, projects: w.projects, storage: formatBytes(w.storageBytes) })}
                {' · '}
                {w.lastActivity ? t('console.lastActivity', { when: formatWhen(w.lastActivity) }) : t('console.noActivity')}
              </p>
              <p className="mt-1 text-xs text-zinc-500">{t('console.external', { shares: w.external.shareLinks, links: w.external.projectLinks, feeds: w.external.calendarFeeds, hooks: w.external.webhooks })}</p>
              <p className="mt-1 text-xs">
                {t('console.admins')}: {w.admins.length ? w.admins.map((a, i) => <span key={a.id}>{i > 0 && ', '}<a className="underline" href={`mailto:${a.email}`}>{a.name}</a></span>) : <span className="text-red-700 dark:text-red-400">{t('console.noAdmin')}</span>}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {off.map((k) => <span key={k} className="rounded bg-amber-100 px-2 text-xs text-amber-900 dark:bg-amber-900/40 dark:text-amber-100">{t('console.off', { what: label(k) })}</span>)}
                <Button onClick={() => setOpen(open === w.id ? null : w.id)} aria-expanded={open === w.id}>{t('console.policies')}</Button>
              </div>
              {open === w.id && <div className="mt-3"><PolicyEditor url={`/api/workspaces/${w.id}/policies`} title={t('policy.workspaceTitle', { name: w.name })} intro={t('policy.workspaceIntro')} /></div>}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
