import { downloadRecord } from './fileRecord.js';
import '../../i18n/deLazy.js';
import { useNavigate } from '@tanstack/react-router';
import type { ProjectDto } from '@werft/contracts';
import { t, locale } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { keys, queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { ConfirmDialog } from '../../ui/Dialog.js';

/**
 * ADR 0125: “Into the Trash” – predicts what will happen: for everyone except the line immediately disappeared,
 * just read, releases/forms/rules rest; restore via Lobby › Trash until deletion day.
 */
export function TrashDialog({ project, onClose }: { project: ProjectDto; onClose: () => void }) {
  const navigate = useNavigate();
  async function go() {
    try {
      const r = await api.post<{ purgeOn: string }>(`/api/projects/${project.id}/trash`, { opId: newOpId(), expectedVersion: project.version });
      void queryClient.invalidateQueries({ queryKey: keys.projectCards(project.workspaceId) });
      void queryClient.invalidateQueries({ queryKey: ['trash', project.workspaceId] });
      toast(t('trash.done', { name: project.name, day: new Date(`${r.purgeOn}T12:00:00`).toLocaleDateString(locale) }), { kind: 'success' });
      await navigate({ to: '/', search: { w: project.workspaceId } });
    } catch (err) {
      toast(err instanceof ApiError ? err.message : t('error.generic'), { kind: 'error' });
    }
  }
  return (
    <ConfirmDialog open onClose={onClose} title={t('trash.title', { name: project.name })} confirm={t('trash.confirm')} onConfirm={() => void go()} danger>
      <p>{t('trash.intro')}</p>
      <p>{t('trash.recordHint')}</p>
      <button type="button" className="min-h-11 font-medium underline" onClick={() => void downloadRecord(project.id)}>{t('trash.record')}</button>
      <ul className="list-disc space-y-1 pl-4" data-trash-effects="">
        <li>{t('trash.e.hidden')}</li>
        <li>{t('trash.e.read')}</li>
        <li>{t('trash.e.paused')}</li>
        <li>{t('trash.e.purge')}</li>
      </ul>
      <p className="text-zinc-500">{t('trash.restoreHint')}</p>
    </ConfirmDialog>
  );
}
