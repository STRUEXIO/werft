import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ShieldAlert } from 'lucide-react';
import type { AdminProjectDto, EmergencyAccessDto } from '@werft/contracts';
import { formatWhen, t } from '../../i18n/index.js';
import { api, newOpId } from '../../platform/api.js';
import { keys, queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Card, Notice } from '../../ui/ui.js';

/**
 * Projekte des Workspaces und Notfallzugriff (Paket P10, ADR 0013). Admins sehen hier nur Namen und Leitung – keine
 * Inhalte. Beitreten ohne Einladung geht nur mit Begründung; das steht im Protokoll unten, im Projektverlauf und in
 * einer Benachrichtigung an die bisherige Projektleitung. Bewusst ohne Ausgangskorb: ein Notfallzugriff soll nicht
 * unbemerkt später nachgesendet werden.
 */
export function EmergencyCard({ workspaceId }: { workspaceId: string }) {
  const navigate = useNavigate();
  const projects = useQuery({ queryKey: ['ws', workspaceId, 'all-projects'], queryFn: () => api.get<{ items: AdminProjectDto[] }>(`/api/workspaces/${workspaceId}/all-projects`) });
  const log = useQuery({ queryKey: ['ws', workspaceId, 'emergency-log'], queryFn: () => api.get<{ items: EmergencyAccessDto[] }>(`/api/workspaces/${workspaceId}/emergency-log`) });
  const [target, setTarget] = useState<AdminProjectDto | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function enter() {
    if (!target) return;
    setBusy(true);
    setError(null);
    try {
      await api.post(`/api/projects/${target.id}/emergency-access`, { opId: newOpId(), reason: reason.trim() });
      void queryClient.invalidateQueries({ queryKey: ['ws', workspaceId] });
      void queryClient.invalidateQueries({ queryKey: keys.me });
      toast(t('emergency.done', { name: target.name }));
      void navigate({ to: '/p/$projectId', params: { projectId: target.id } });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="space-y-3">
      <h2 className="text-lg font-semibold">{t('emergency.title')}</h2>
      <p className="text-sm text-zinc-500">{t('emergency.intro')}</p>
      <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
        {(projects.data?.items ?? []).map((p) => (
          <li key={p.id} className="flex flex-wrap items-center gap-3 py-2">
            <span aria-hidden className="size-3 shrink-0 rounded-full" style={{ background: p.color ?? 'var(--color-accent)' }} />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">
                {p.name} {p.archived && <span className="text-sm font-normal text-zinc-500">({t('emergency.archived')})</span>}
              </span>
              <span className="block text-xs text-zinc-500">
                {p.leads.length ? t('emergency.leads', { names: p.leads.join(', '), n: p.members }) : t('emergency.noLead', { n: p.members })}
              </span>
            </span>
            {p.joined ? (
              <span className="text-sm text-zinc-500">{t('emergency.joined')}</span>
            ) : (
              <Button
                variant="ghost"
                onClick={() => {
                  setTarget(p);
                  setReason('');
                  setError(null);
                }}
              >
                <ShieldAlert className="size-4" aria-hidden /> {t('emergency.enter')}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {(log.data?.items.length ?? 0) > 0 && (
        <div className="space-y-2 border-t border-zinc-100 pt-3 dark:border-zinc-800">
          <h3 className="text-sm font-semibold">{t('emergency.log')}</h3>
          <ul className="space-y-2 text-sm" aria-label={t('emergency.log')}>
            {log.data!.items.map((e) => (
              <li key={e.id}>
                <span className="font-medium">{e.userName}</span> → {e.projectName} <span className="text-zinc-500">· {formatWhen(e.createdAt)}</span>
                <span className="block text-zinc-600 dark:text-zinc-400">„{e.reason}“</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <Sheet open={!!target} onClose={() => setTarget(null)} title={t('emergency.dialog', { name: target?.name ?? '' })}>
        <div className="space-y-4">
          <Notice kind="info">{t('emergency.warning')}</Notice>
          <label className="block space-y-2">
            <span className="text-sm font-medium">{t('emergency.reason')}</span>
            <textarea
              value={reason}
              rows={3}
              maxLength={500}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t('emergency.reasonPlaceholder')}
              className="w-full rounded-lg border border-zinc-300 bg-white p-3 text-sm dark:border-zinc-700 dark:bg-zinc-900"
            />
          </label>
          {error && <Notice kind="error">{error}</Notice>}
          <div className="flex gap-2">
            <Button variant="primary" busy={busy} disabled={reason.trim().length < 10} onClick={() => void enter()}>
              {t('emergency.confirm')}
            </Button>
            <Button variant="ghost" onClick={() => setTarget(null)}>
              {t('common.cancel')}
            </Button>
          </div>
        </div>
      </Sheet>
    </Card>
  );
}
