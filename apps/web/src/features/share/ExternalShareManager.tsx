import type { ExternalAccessDto } from '@werft/contracts';
import { useProjectSnapshot } from '../../platform/queries.js';
import { t } from '../../i18n/index.js';
import { Sheet } from '../../ui/Sheet.js';
import { Notice } from '../../ui/ui.js';
import { ShareDialog } from './ShareDialog.js';

/** Reuse the same dialog from the central overview, without a second permission editor. */
export default function ExternalShareManager({ item, onClose }: { item: ExternalAccessDto; onClose: () => void }) {
  const project = useProjectSnapshot(item.project!.id);
  if (!project.data || !item.targetId || !item.kind) return <Sheet open onClose={onClose} title={t('share.menu')}><Notice kind={project.isError?'error':'info'}>{t(project.isError?'error.generic':'common.loading')}</Notice></Sheet>;
  return <ShareDialog open onClose={onClose} project={project.data.project} kind={item.kind} targetId={item.targetId} title={item.targetTitle??item.scope}/>;
}
