import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Archive, Trash2 } from 'lucide-react';
import type { TrashedProjectDto } from '@werft/contracts';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { locale, t } from '../../i18n/index.js';
import { ConfirmDialog } from '../../ui/Dialog.js';
import { Button, Card, Notice } from '../../ui/ui.js';
import { Sheet } from '../../ui/Sheet.js';
import { BrandEditor } from '../admin/BrandEditor.js';
import { PurgeSheet } from '../lobby/TrashSection.js';

type Item = { id: string; name: string; role: string; version: number; state: 'active' | 'archived' | 'trashed'; purgeOn: string | null };
const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric' });
const fail = (err: unknown) => toast(err instanceof ApiError ? err.message : t('error.generic'), { kind: 'error' });

/**
 * Projekte der Arbeitsgruppe, in denen man Mitglied ist: Gestaltung, dazu (0.331) Zustand und für die Leitung
 * Archivieren, Wiederherstellen und Endgültig löschen – dieselben Wege wie in der Lobby. Die Liste lädt beim Öffnen
 * immer neu und wird mit Lobby-Aktionen gemeinsam aufgefrischt (Schlüssel unter ['ws', id]).
 */
export function DesignProjects({ workspaceId }: { workspaceId: string }) {
  const key = ['ws', workspaceId, 'design-projects'];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<{ items: Item[] }>(`/api/workspaces/${workspaceId}/design-projects`), staleTime: 0, refetchOnMount: 'always' });
  const [edit, setEdit] = useState<{ id: string; name: string } | null>(null);
  const [archiving, setArchiving] = useState<Item | null>(null);
  const [purging, setPurging] = useState<Item | null>(null);
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['ws', workspaceId] });
    void queryClient.invalidateQueries({ queryKey: ['trash', workspaceId] });
  };
  async function act(fn: () => Promise<unknown>, ok: string) {
    try {
      await fn();
      toast(ok, { kind: 'success' });
    } catch (err) {
      fail(err);
    } finally {
      refresh();
    }
  }
  const archive = (p: Item, archived: boolean) =>
    act(() => api.patch(`/api/projects/${p.id}`, { opId: newOpId(), expectedVersion: p.version, patch: { archived } }), t(archived ? 'wsProj.archived' : 'trash.restored', { name: p.name }));
  const untrash = (p: Item) =>
    act(async () => {
      const r = await api.post<{ archived: boolean }>(`/api/projects/${p.id}/untrash`, { opId: newOpId() });
      if (r.archived) toast(t('trash.restoredArchived', { name: p.name }));
    }, t('trash.restored', { name: p.name }));
  const items = q.data?.items ?? [];
  const groups = (['active', 'archived', 'trashed'] as const).map((s) => [s, items.filter((p) => p.state === s)] as const).filter(([, list]) => list.length > 0);
  return (
    <Card>
      <h2 className="text-lg font-semibold">{t('admin.projects')}</h2>
      <p className="my-3 text-sm text-zinc-500">{t('admin.projectsHint')}</p>
      {q.error && <Notice kind="error">{q.error.message}</Notice>}
      {groups.map(([state, list]) => (
        <section key={state} className="mt-4 first:mt-0" data-ws-projects={state}>
          {state !== 'active' && (
            <h3 className="flex items-center gap-2 text-sm font-medium text-zinc-500">
              {state === 'archived' ? <Archive className="size-4" aria-hidden /> : <Trash2 className="size-4" aria-hidden />}
              {t(state === 'archived' ? 'wsProj.archive' : 'wsProj.trash', { n: list.length })}
            </h3>
          )}
          <ul className="divide-y divide-zinc-200 dark:divide-zinc-700">
            {list.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-2 py-3" data-ws-project={p.name}>
                <span className={`min-w-0 flex-1 break-words ${state === 'active' ? '' : 'text-zinc-500'}`}>
                  <span className="block">{p.name}</span>
                  {state === 'archived' && <span className="block text-xs">{t('wsProj.readOnly')}</span>}
                  {state === 'trashed' && p.purgeOn && <span className="block text-xs">{t('trash.until', { day: day(p.purgeOn) })}</span>}
                </span>
                {p.role === 'lead' && state === 'active' && (
                  <>
                    <Button onClick={() => setEdit(p)}>{t('admin.appearance')}</Button>
                    <Button variant="ghost" onClick={() => setArchiving(p)} data-ws-archive="">{t('archive.confirm')}</Button>
                  </>
                )}
                {p.role === 'lead' && state === 'archived' && <Button variant="ghost" onClick={() => void archive(p, false)} data-ws-unarchive="">{t('archive.restore')}</Button>}
                {p.role === 'lead' && state === 'trashed' && (
                  <>
                    <Button variant="ghost" onClick={() => void untrash(p)} data-ws-untrash="">{t('archive.restore')}</Button>
                    <Button variant="ghost" className="text-red-700 dark:text-red-400" onClick={() => setPurging(p)} data-ws-purge="">{t('trash.purgeMenu')}</Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {edit && (
        <Sheet open onClose={() => setEdit(null)} title={edit.name}>
          <BrandEditor url={`/api/appearance/project/${edit.id}`} projectId={edit.id} />
        </Sheet>
      )}
      {archiving && (
        <ConfirmDialog open onClose={() => setArchiving(null)} title={t('archive.title', { name: archiving.name })} confirm={t('archive.confirm')} onConfirm={() => void archive(archiving, true)}>
          <p>{t('archive.intro')}</p>
          <ul className="list-disc space-y-1 pl-4">
            <li>{t('archive.e.read')}</li>
            <li>{t('archive.e.timer')}</li>
            <li>{t('archive.e.intake')}</li>
            <li>{t('archive.e.rules')}</li>
            <li>{t('archive.e.feed')}</li>
          </ul>
        </ConfirmDialog>
      )}
      {purging && <PurgeSheet workspaceId={workspaceId} project={{ id: purging.id, name: purging.name } as TrashedProjectDto} onClose={() => setPurging(null)} onDone={refresh} />}
    </Card>
  );
}
