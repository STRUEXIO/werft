import '../../i18n/deLazy.js';
import type { ProjectDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { ConfirmDialog } from '../../ui/Dialog.js';
import { setArchived } from './projectActions.js';

/**
 * ADR 0122: Archivieren mit klarer Wirkung – keine Mischung aus unsichtbar und weiterhin aktiv. Wiederherstellen jederzeit
 * (Hinweis im Projekt, Lobby › Archiv).
 */
export function ArchiveDialog({ project, onClose }: { project: ProjectDto; onClose: () => void }) {
  return (
    <ConfirmDialog open onClose={onClose} title={t('archive.title', { name: project.name })} confirm={t('archive.confirm')} onConfirm={() => setArchived(project, true)}>
      <p>{t('archive.intro')}</p>
      <ul className="list-disc space-y-1 pl-4" data-archive-effects="">
        <li>{t('archive.e.read')}</li>
        <li>{t('archive.e.timer')}</li>
        <li>{t('archive.e.intake')}</li>
        <li>{t('archive.e.rules')}</li>
        <li>{t('archive.e.feed')}</li>
      </ul>
      <p className="text-zinc-500">{t('archive.restoreHint')}</p>
    </ConfirmDialog>
  );
}
