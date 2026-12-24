import '../../i18n/deLazy.js';
import { NotebookPen } from 'lucide-react';
import { useProjectSnapshot } from '../../platform/queries.js';
import { useRights } from '../../platform/rights.js';
import { t } from '../../i18n/index.js';
import { MenuItem } from '../../ui/Menu.js';
import { Button } from '../../ui/ui.js';
import { captureJournal, type JournalSource } from './captureState.js';
/** Inhaltsaktion: nie zwischen Anhängen oder vorhandenen Verknüpfungen. */
export function JournalCapture({ source, menu = false }: { source: JournalSource; menu?: boolean }) {
  const rights = useRights(), q = useProjectSnapshot(source.projectId);
  if (!rights.edit || rights.guest || !q.data?.project.tools.includes('journal') || source.id.startsWith('tmp-')) return null;
  const content = <><NotebookPen className="size-4" aria-hidden />{t('journal.capture')}</>;
  return menu ? <MenuItem onSelect={() => setTimeout(() => captureJournal(source), 0)}>{content}</MenuItem>
    : <Button variant="ghost" onClick={() => captureJournal(source)}>{content}</Button>;
}
