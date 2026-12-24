import '../../i18n/deLazy.js';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { NetworkDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Button, Card, Field, Input, Notice, Select } from '../../ui/ui.js';

const KEY = ['admin', 'network'] as const;
const HEADERS = [
  ['x-forwarded-for', 'X-Forwarded-For'],
  ['x-real-ip', 'X-Real-IP'],
  ['cf-connecting-ip', 'CF-Connecting-IP'],
] as const;

/** ADR 0285: which proxies may name the client address (rate limits, audit log) */
export function NetworkCard() {
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<NetworkDto>('/api/admin/network') });
  const d = q.data;
  const [trusted, setTrusted] = useState('');
  const [header, setHeader] = useState<NetworkDto['header']>('x-forwarded-for');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (d) {
      setTrusted(d.trusted);
      setHeader(d.header);
    }
  }, [d]);
  if (!d) return null;
  const locked = d.trustedOrigin === 'server' && d.headerOrigin === 'server';
  async function save(reset: boolean) {
    setBusy(true);
    try {
      const r = await api.put<NetworkDto>('/api/admin/network', { opId: newOpId(), trusted: reset ? null : trusted, header: reset ? null : header });
      queryClient.setQueryData(KEY, r);
      toast(t('network.saved'));
    } catch (x) {
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card>
      <div className="space-y-3" data-network={d.trustedOrigin}>
        <h2 className="text-lg font-semibold">{t('network.title')}</h2>
        <p className="text-sm text-zinc-500">{t('network.intro')}</p>
        <p className="text-sm" data-network-address={d.yourAddress ?? ''}>
          {t('network.check', {
            address: d.yourAddress ?? t('network.unknown'),
            peer: d.peer ?? t('network.unknown'),
            trusted: t(d.peerTrusted ? 'network.peerTrusted' : 'network.peerUntrusted'),
          })}
        </p>
        {d.peerTrusted && d.yourAddress === d.peer && <Notice>{t('network.warnSame')}</Notice>}
        {(d.trustedOrigin === 'server' || d.headerOrigin === 'server') && <Notice>{t('network.server')}</Notice>}
        <Field label={t('network.trusted')} hint={t('network.trustedHint')}>
          <Input value={trusted} disabled={d.trustedOrigin === 'server'} onChange={(e) => setTrusted(e.target.value)} data-network-trusted="" />
        </Field>
        <Field label={t('network.header')} hint={t('network.headerHint')}>
          <Select value={header} disabled={d.headerOrigin === 'server'} onChange={(e) => setHeader(e.target.value as NetworkDto['header'])}>
            {HEADERS.map(([v, label]) => (
              <option key={v} value={v}>{label}</option>
            ))}
          </Select>
        </Field>
        {!locked && (
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" busy={busy} onClick={() => void save(false)}>{t('network.save')}</Button>
            {(d.trustedOrigin === 'instance' || d.headerOrigin === 'instance') && <Button busy={busy} onClick={() => void save(true)}>{t('network.reset')}</Button>}
          </div>
        )}
      </div>
    </Card>
  );
}
