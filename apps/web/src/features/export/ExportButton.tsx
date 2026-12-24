import '../../i18n/deLazy.js';
import { Download } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { openViewExport } from '../../platform/viewExport.js';

/** 0.201.0: “Export View...” in the head of a tool (files, events, assignments, people, budget) */
export function ExportButton() {
  return (
    <button type="button" onClick={() => openViewExport()} aria-label={t('export.view')} title={t('export.view')} data-export-button="" className="grid size-11 shrink-0 place-items-center rounded-lg text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800">
      <Download className="size-4" aria-hidden />
    </button>
  );
}
