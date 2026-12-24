import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { MonitoringDto } from '@werft/contracts';
import { formatWhen, t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Button, Card, Notice } from '../../ui/ui.js';

const KEY = ['admin', 'monitoring'] as const;

/**
 * ADR 0283: monitoring access for Prometheus (or any scraper): create, rotate or switch off the token for /metrics.
 * The secret is shown once; WERFT_METRICS_TOKEN on the server wins and is shown read-only.
 */
export function MonitoringCard() {
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<MonitoringDto>('/api/admin/monitoring') });
  const [secret, setSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const d = q.data;
  if (!d) return null;
  async function call(path: 'token' | 'off') {
    if (path === 'off' && !window.confirm(t('monitoring.confirmOff'))) return;
    if (path === 'token' && d!.origin === 'instance' && !window.confirm(t('monitoring.confirmRotate'))) return;
    setBusy(true);
    try {
      const r = await api.post<MonitoringDto>(`/api/admin/monitoring/${path}`, { opId: newOpId() });
      setSecret(r.secret ?? null);
      queryClient.setQueryData(KEY, r);
    } catch (x) {
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  const scrape = `scrape_configs:\n  - job_name: werft\n    scheme: ${d.url.startsWith('https') ? 'https' : 'http'}\n    metrics_path: /metrics\n    authorization:\n      credentials: <Token>\n    static_configs:\n      - targets: ['${new URL(d.url).host}']`;
  return (
    <Card>
      <div className="space-y-3" data-monitoring={d.origin}>
        <h2 className="text-lg font-semibold">{t('monitoring.title')}</h2>
        <p className="text-sm text-zinc-500">{t('monitoring.intro')}</p>
        {d.origin === 'server' && <Notice>{t('monitoring.server')}</Notice>}
        {d.origin === 'off' && <p className="text-sm">{t('monitoring.off')}</p>}
        {d.origin === 'instance' && <p className="text-sm">{t('monitoring.on', { prefix: d.prefix ?? '', when: d.createdAt ? formatWhen(d.createdAt) : '' })}</p>}
        {secret && (
          <Notice kind="success">
            <span className="block text-sm font-medium">{t('monitoring.once')}</span>
            <code className="mt-1 block break-all text-xs" data-monitoring-secret="">{secret}</code>
          </Notice>
        )}
        {d.origin !== 'off' && (
          <details className="text-sm">
            <summary className="cursor-pointer">{t('monitoring.example')}</summary>
            <pre className="mt-2 overflow-x-auto rounded bg-zinc-50 p-2 text-xs dark:bg-zinc-900">{scrape}</pre>
            <p className="mt-1 text-xs text-zinc-500">{t('monitoring.alerts')}</p>
          </details>
        )}
        {d.origin !== 'server' && (
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" busy={busy} onClick={() => void call('token')}>{t(d.origin === 'instance' ? 'monitoring.rotate' : 'monitoring.create')}</Button>
            {d.origin === 'instance' && <Button busy={busy} onClick={() => void call('off')}>{t('monitoring.disable')}</Button>}
          </div>
        )}
      </div>
    </Card>
  );
}
