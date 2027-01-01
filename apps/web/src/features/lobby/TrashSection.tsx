import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, Trash2 } from 'lucide-react';
import type { DeletePreviewDto, TrashedProjectDto } from '@werft/contracts';
import { t, type MessageKey, locale } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input, Notice } from '../../ui/ui.js';

/**
 * ADR 0125 (Review 0.111 U03 Level 3): Lobby Recycle Bin – only projects you manage. Restore, export, and
 * separately “Delete Final...” with preview of the episodes and typed name.
 */
const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric' });
const fail = (err: unknown) => toast(err instanceof ApiError ? err.message : t('error.generic'), { kind: 'error' });

export function TrashSection({ workspaceId }: { workspaceId: string }) {
  const [open, setOpen] = useState(false);
  const [purging, setPurging] = useState<TrashedProjectDto | null>(null);
  const q = useQuery({ queryKey: ['trash', workspaceId], queryFn: () => api.get<{ items: TrashedProjectDto[]; retentionDays: number }>(`/api/workspaces/${workspaceId}/trash`) });
  const items = q.data?.items ?? [];
  if (!items.length) return null;
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['trash', workspaceId] });
    void queryClient.invalidateQueries({ queryKey: ['ws', workspaceId] });
  };
  async function restore(p: TrashedProjectDto) {
    try {
      const r = await api.post<{ archived: boolean }>(`/api/projects/${p.id}/untrash`, { opId: newOpId() });
      toast(t(r.archived ? 'trash.restoredArchived' : 'trash.restored', { name: p.name }), { kind: 'success' });
    } catch (err) {
      fail(err);
    } finally {
      refresh();
    }
  }
  return (
    <section className="space-y-2" data-lobby-trash="">
      <button type="button" onClick={() => setOpen((x) => !x)} aria-expanded={open} className="flex min-h-11 items-center gap-2 text-sm font-medium text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200">
        <Trash2 className="size-4" aria-hidden /> {t('trash.section', { n: items.length })}
      </button>
      {open && (
        <>
          <p className="text-xs text-zinc-500">{t('trash.retention', { n: q.data!.retentionDays })}</p>
          <ul className="grid grid-cols-1 gap-2 lg:grid-cols-2">
            {items.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-zinc-200 px-3 py-2 dark:border-zinc-800" data-trashed-card={p.name}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{p.name}</span>
                  <span className="block text-xs text-zinc-500">{t('trash.until', { day: day(p.purgeOn) })}</span>
                </span>
                <Button variant="ghost" onClick={() => void restore(p)} data-untrash="">
                  {t('archive.restore')}
                </Button>
                <Button variant="ghost" onClick={() => setPurging(p)} className="text-red-700 dark:text-red-400" data-purge-open="">
                  {t('trash.purgeMenu')}
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
      {purging && <PurgeSheet workspaceId={workspaceId} project={purging} onClose={() => setPurging(null)} onDone={refresh} />}
    </section>
  );
}

export function PurgeSheet({ workspaceId, project, onClose, onDone }: { workspaceId: string; project: TrashedProjectDto; onClose: () => void; onDone: () => void }) {
  const preview = useQuery({ queryKey: ['trash', workspaceId, project.id, 'preview'], queryFn: () => api.get<DeletePreviewDto>(`/api/projects/${project.id}/delete-preview`), staleTime: 0 });
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [opId] = useState(newOpId);
  const p = preview.data;
  async function purge() {
    setBusy(true);
    try {
      await api.post(`/api/workspaces/${workspaceId}/trash/${project.id}/purge`, { opId, confirmName: name });
      toast(t('trash.purged', { name: project.name }), { kind: 'success' });
      onDone();
      onClose();
    } catch (err) {
      fail(err);
      setBusy(false);
    }
  }
  const rows = (group: Record<string, number>, prefix: string) =>
    Object.entries(group)
      .filter(([k, n]) => n > 0 && k !== 'bytes')
      .map(([k, n]) => (
        <li key={k} className="flex gap-2">
          <span className="min-w-0 flex-1 text-zinc-600 dark:text-zinc-400">{t(`${prefix}.${k}` as MessageKey)}</span>
          <span>{n}</span>
        </li>
      ));
  const running = p ? rows(p.running, 'trash.r') : [];
  return (
    <Sheet open onClose={onClose} title={t('trash.purgeTitle', { name: project.name })}>
      <div className="space-y-4 text-sm" data-purge="">
        <Notice kind="error">{t('trash.purgeWarn')}</Notice>
        {p && (
          <>
            <section data-purge-content="">
              <h3 className="font-medium">{t('trash.lost')}</h3>
              <ul className="space-y-0.5">
                {rows(p.content, 'trash.c')}
                {rows(p.people, 'trash.p')}
                {p.content.bytes > 0 && (
                  <li className="flex gap-2">
                    <span className="min-w-0 flex-1 text-zinc-600 dark:text-zinc-400">{t('trash.c.bytes')}</span>
                    <span>{(p.content.bytes / 1e6).toLocaleString(locale, { maximumFractionDigits: 1 })} MB</span>
                  </li>
                )}
              </ul>
            </section>
            {running.length > 0 && (
              <section data-purge-running="">
                <h3 className="font-medium">{t('trash.running')}</h3>
                <ul className="space-y-0.5">{running}</ul>
              </section>
            )}
          </>
        )}
        {p && (p.canExportJson === false ? <p>{t('trash.recordLimited')}</p> : <p>
          <a href={`/api/projects/${project.id}/export.json`} download className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-zinc-300 px-3 hover:bg-zinc-50 dark:border-zinc-700 dark:hover:bg-zinc-800" data-export="">
            <Download className="size-4" aria-hidden /> {t('trash.export')}
          </a>
        </p>)}
        {p && p.canExportJson !== false && <p className="text-xs text-zinc-500">{t('trash.exportHint')}</p>}
        <p>{t('trash.recordRestore')}</p>
        <label className="block space-y-1">
          <span>{t('trash.typeName', { name: project.name })}</span>
          <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" data-purge-name="" />
        </label>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="danger" busy={busy} disabled={name.trim() !== project.name.trim()} onClick={() => void purge()} data-purge-confirm="">
            {t('trash.purgeConfirm')}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
