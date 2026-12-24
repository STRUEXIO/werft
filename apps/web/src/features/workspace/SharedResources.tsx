import '../../i18n/deLazy.js';
import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ResourceKind, SharedResourceDto } from '@werft/contracts';
import { t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Button, Card, Input, Select } from '../../ui/ui.js';

/** Werte gespiegelt (keine Laufzeit-Importe aus contracts in Lazy-Teilen) */
const KINDS: ResourceKind[] = ['room', 'material', 'vehicle', 'other'];
const fail = (x: unknown) => toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });

/**
 * Ressourcen der Arbeitsgruppe (G09, ADR 0096): Räume, Fahrzeuge oder Technik, die mehrere Projekte buchen. Hier
 * nur anlegen, ändern, archivieren – gebucht wird im Projekt. Die Liste nennt nur, wie viele Buchungen anstehen.
 */
export function SharedResources({ workspaceId }: { workspaceId: string }) {
  const key = ['ws', workspaceId, 'resources'];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<{ items: SharedResourceDto[] }>(`/api/workspaces/${workspaceId}/resources`) });
  const [f, setF] = useState({ name: '', kind: 'room' as ResourceKind, units: '1', buffer: '0' });
  const reload = () => void queryClient.invalidateQueries({ queryKey: key });
  async function create(e: FormEvent) {
    e.preventDefault();
    try {
      await api.post(`/api/workspaces/${workspaceId}/resources`, { opId: newOpId(), id: newUuid(), name: f.name.trim(), kind: f.kind, units: Number(f.units) || 1, bufferMinutes: Number(f.buffer) || 0 });
      setF({ ...f, name: '' });
      reload();
    } catch (x) {
      fail(x);
    }
  }
  async function archive(r: SharedResourceDto) {
    try {
      await api.patch(`/api/workspaces/${workspaceId}/resources/${r.id}`, { opId: newOpId(), expectedVersion: r.version, patch: { archived: !r.archived } });
      reload();
    } catch (x) {
      fail(x);
    }
  }
  return (
    <Card className="space-y-4" data-shared-resources="">
      <h2 className="text-lg font-semibold">{t('sres.title')}</h2>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('sres.intro')}</p>
      <form onSubmit={(e) => void create(e)} className="grid grid-cols-2 gap-2 sm:grid-cols-[minmax(0,1fr)_9rem_6rem_7rem_auto]" data-sres-form="">
        <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required maxLength={200} placeholder={t('sres.name')} aria-label={t('sres.name')} className="col-span-2 sm:col-span-1" />
        <Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as ResourceKind })} aria-label={t('sres.kind')}>
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {t(`res.kind.${k}` as MessageKey)}
            </option>
          ))}
        </Select>
        <Input type="number" min={1} max={10000} value={f.units} onChange={(e) => setF({ ...f, units: e.target.value })} aria-label={t('sres.units')} />
        <Input type="number" min={0} max={1440} value={f.buffer} onChange={(e) => setF({ ...f, buffer: e.target.value })} aria-label={t('sres.buffer')} />
        <Button type="submit" disabled={!f.name.trim()}>
          {t('sres.add')}
        </Button>
      </form>
      {q.data && q.data.items.length > 0 && (
        <ul className="divide-y divide-zinc-100 text-sm dark:divide-zinc-800">
          {q.data.items.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-2 py-2" data-sres={r.name}>
              <span className="min-w-0 flex-1">
                <span className={`font-medium ${r.archived ? 'text-zinc-400 line-through' : ''}`}>{r.name}</span>
                <span className="block text-xs text-zinc-500">
                  {[t(`res.kind.${r.kind}` as MessageKey), r.units > 1 ? t('res.units', { n: r.units }) : t('res.exclusive'), r.bufferMinutes ? t('res.buffer', { n: r.bufferMinutes }) : null, t('sres.upcoming', { n: r.upcoming })].filter(Boolean).join(' · ')}
                </span>
              </span>
              <Button variant="ghost" onClick={() => void archive(r)}>
                {r.archived ? t('sres.restore') : t('sres.archive')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
