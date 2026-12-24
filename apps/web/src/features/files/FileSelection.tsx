import '../../i18n/deLazy.js';
import { useEffect, useRef, useState } from 'react';
import { useBottomBar } from '../../platform/bottomBars.js';
import { ArrowRightLeft, Download, FolderInput, Tag as TagIcon, Trash2, X } from 'lucide-react';
import { formatBytes } from '@werft/domain';
import type { BulkMovePreviewDto, BulkResultDto, FileDto, FolderDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { useRights } from '../../platform/rights.js';
import { toast } from '../../platform/toast.js';
import { ConfirmDialog } from '../../ui/Dialog.js';
import { Sheet } from '../../ui/Sheet.js';
import { TargetPicker, type TargetOption } from '../../ui/TargetPicker.js';
import { Button } from '../../ui/ui.js';
import { FileTransferSheet } from './FileTransfer.js';
import { resultText, TagSheet } from './FileTags.js';

/**
 * 0.153 (ADR 0155): Auswahl und Sammelaktionen der Ablage. Die Leiste steht unten über dem Inhalt (verdeckt keine
 * Zeile: Platz wird freigehalten), nennt die Anzahl und „Alle sichtbaren (n)“ – nie still mehr als geladen. Jede Aktion
 * prüft auf dem Server neu und meldet „n geändert, m nicht verändert“ mit Gründen.
 */
const reload = (pid: string) => {
  void queryClient.invalidateQueries({ queryKey: ['p', pid, 'files'] });
  void queryClient.invalidateQueries({ queryKey: ['p', pid, 'filequery'] });
  void queryClient.invalidateQueries({ queryKey: ['p', pid, 'filetrash'] });
};

export function SelectionBar({
  projectId,
  selected,
  visible,
  folderOptions,
  updating,
  onSelectAll,
  onClear,
}: {
  projectId: string;
  selected: FileDto[];
  /** geladene, sichtbare Dateien – „Alle sichtbaren auswählen“ benennt genau diesen Umfang */
  visible: number;
  folderOptions: (exclude?: string | null) => TargetOption[];
  /** T06 (0.158): neue Treffer kommen noch – Aktionen bis dahin gesperrt */
  updating?: boolean;
  onSelectAll: () => void;
  onClear: () => void;
}) {
  const rights = useRights();
  const [action, setAction] = useState<null | 'tags' | 'pick' | 'transfer' | 'trash'>(null);
  const [moveTo, setMoveTo] = useState<string | null | undefined>(undefined);
  const n = selected.length;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !action && moveTo === undefined && !document.querySelector('[role="dialog"]')) onClear();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [action, moveTo, onClear]);
  const ids = selected.map((f) => f.id);
  const bytes = selected.reduce((a, f) => a + f.size, 0);
  // R156-08: Hinweise liegen über der Leiste, nie darauf
  const barRef = useRef<HTMLDivElement>(null);
  useBottomBar(barRef);
  const btn = 'inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm font-medium hover:bg-white/10 disabled:opacity-40';
  return (
    <>
      <div className="h-24" aria-hidden />
      <div ref={barRef} role="toolbar" aria-label={t('fsel.bar', { n })} className="fixed inset-x-0 bottom-0 z-30 flex justify-center px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]" data-file-selection-bar={n}>
        <fieldset disabled={updating} aria-busy={updating || undefined} className="row-in flex min-w-0 max-w-full flex-wrap items-center gap-1 rounded-2xl bg-zinc-900 px-2 py-1 text-white shadow-xl dark:bg-zinc-100 dark:text-zinc-900">
          <span className="px-2 text-sm font-semibold tabular-nums" role="status">
            {t('fsel.count', { n })}
          </span>
          {n < visible && (
            <button type="button" className={btn} onClick={onSelectAll} data-fsel-all="">
              {t('fsel.all', { n: visible })}
            </button>
          )}
          {rights.edit && (
            <>
              <button type="button" className={btn} onClick={() => setAction('tags')} data-fsel-action="tags">
                <TagIcon className="size-4" aria-hidden /> <span className="max-sm:sr-only">{t('tags.title')}</span>
              </button>
              <button type="button" className={btn} onClick={() => setAction('pick')} data-fsel-action="move">
                <FolderInput className="size-4" aria-hidden /> <span className="max-sm:sr-only">{t('fsel.move')}</span>
              </button>
              {!rights.guest && (
                <button type="button" className={btn} onClick={() => setAction('transfer')} data-fsel-action="transfer">
                  <ArrowRightLeft className="size-4" aria-hidden /> <span className="max-sm:sr-only">{t('fsel.transfer')}</span>
                </button>
              )}
            </>
          )}
          <a className={`${btn} ${updating ? 'pointer-events-none opacity-40' : ''}`} aria-disabled={updating || undefined} href={`/api/projects/${projectId}/files/zip?ids=${ids.join(',')}`} download="Dateien.zip" data-fsel-action="zip">
            <Download className="size-4" aria-hidden /> <span className="max-sm:sr-only">{t('fsel.zip')}</span>
          </a>
          {rights.remove && (
            <button type="button" className={btn} onClick={() => setAction('trash')} data-fsel-action="trash">
              <Trash2 className="size-4" aria-hidden /> <span className="max-sm:sr-only">{t('fsel.trash')}</span>
            </button>
          )}
          <button type="button" className={`${btn} px-2`} onClick={onClear} aria-label={t('fsel.clear')} data-fsel-clear="">
            <X className="size-4" aria-hidden />
          </button>
        </fieldset>
      </div>
      {action === 'tags' && <TagSheet projectId={projectId} files={selected} onClose={() => setAction(null)} />}
      {action === 'pick' && (
        <TargetPicker
          title={t('fsel.moveTitle', { n })}
          options={folderOptions(n === 1 || selected.every((f) => f.folderId === selected[0]!.folderId) ? (selected[0]!.folderId ?? null) : undefined)}
          onPick={(id) => setMoveTo(id === '__root__' ? null : id)}
          onClose={() => setAction(null)}
        />
      )}
      {moveTo !== undefined && (
        <MoveConfirm
          projectId={projectId}
          fileIds={ids}
          folderId={moveTo}
          onClose={() => setMoveTo(undefined)}
          onDone={() => {
            setMoveTo(undefined);
            onClear();
          }}
        />
      )}
      {action === 'transfer' && (
        <FileTransferSheet
          projectId={projectId}
          files={selected}
          onClose={() => setAction(null)}
          onDone={() => {
            reload(projectId);
            onClear();
          }}
        />
      )}
      <ConfirmDialog
        open={action === 'trash'}
        onClose={() => setAction(null)}
        title={t('fsel.trashTitle', { n })}
        confirm={t('fsel.trash')}
        danger
        onConfirm={() => {
          void api.post<BulkResultDto>(`/api/projects/${projectId}/files/trash-many`, { opId: newOpId(), fileIds: ids }).then(
            (r) => {
              reload(projectId);
              onClear();
              toast(resultText(r), {
                action: {
                  label: t('fsel.undo'),
                  run: () => void api.post(`/api/projects/${projectId}/files/trash-many`, { opId: newOpId(), fileIds: ids, restore: true }).then(() => reload(projectId)),
                },
              });
            },
            (e: Error) => toast(e.message, { kind: 'error' }),
          );
        }}
      >
        <p>{t('fsel.trashText', { n, size: formatBytes(bytes) })}</p>
      </ConfirmDialog>
    </>
  );
}

/** Vorschau vor dem Verschieben: Zielpfad, Anzahl, freie Namen, Leserkreis mit ausdrücklicher Bestätigung */
function MoveConfirm({ projectId, fileIds, folderId, onClose, onDone }: { projectId: string; fileIds: string[]; folderId: string | null; onClose: () => void; onDone: () => void }) {
  const [p, setP] = useState<BulkMovePreviewDto | null>(null);
  const [wider, setWider] = useState(false);
  const [busy, setBusy] = useState(false);
  const [opId] = useState(newOpId);
  const load = () => void api.post<BulkMovePreviewDto>(`/api/projects/${projectId}/files/move`, { opId: newOpId(), fileIds, folderId, dryRun: true }).then(setP, (e: Error) => (toast(e.message, { kind: 'error' }), onClose()));
  useEffect(load, []); // eslint-disable-line react-hooks/exhaustive-deps
  const path = p ? (p.targetPath.length ? p.targetPath.join(' › ') : t('files.rootFolder')) : '';
  return (
    <Sheet open onClose={onClose} title={t('fsel.moveTitle', { n: fileIds.length })}>
      {!p ? (
        <p className="text-sm text-zinc-500">{t('common.loading')}</p>
      ) : (
        <div className="space-y-4 text-sm" data-fsel-move-preview="">
          <p>{t('fsel.movePreview', { n: p.move.length, path })}</p>
          {p.move.some((m) => m.newName) && (
            <ul className="space-y-0.5 text-amber-800 dark:text-amber-300">
              {p.move
                .filter((m) => m.newName)
                .map((m) => (
                  <li key={m.id} data-fsel-renamed={m.newName!}>
                    {t('fsel.renamed', { name: m.name, newName: m.newName! })}
                  </li>
                ))}
            </ul>
          )}
          {(p.unchanged > 0 || p.skipped.length > 0) && <p className="text-zinc-500">{[p.unchanged ? t('bulk.unchanged', { n: p.unchanged }) : '', p.skipped.length ? t('bulk.skipped', { n: p.skipped.length }) : ''].filter(Boolean).join(', ')}</p>}
          {p.wider && (
            <label className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-2 dark:border-amber-800 dark:bg-amber-950/40" data-fsel-wider="">
              <input type="checkbox" className="mt-0.5 size-5" checked={wider} onChange={(e) => setWider(e.target.checked)} />
              <span>{t('fsel.wider', { n: p.newReaders })}</span>
            </label>
          )}
          <Button
            variant="primary"
            busy={busy}
            disabled={!p.move.length || (p.wider && !wider)}
            data-fsel-move-confirm=""
            onClick={() => {
              setBusy(true);
              api.post<BulkResultDto>(`/api/projects/${projectId}/files/move`, { opId, fileIds, folderId, allowWider: wider, expectedPlan: p.planKey }).then(
                (r) => {
                  reload(projectId);
                  toast(t('fsel.moved', { text: resultText(r).replace(t('bulk.changed', { n: r.changed }), t('fsel.movedN', { n: r.changed })), path }), { kind: 'success' });
                  onDone();
                },
                (e) => {
                  setBusy(false);
                  toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
                  if (e instanceof ApiError && e.code === 'plan_changed') (setWider(false), load());
                },
              );
            }}
          >
            {t('fsel.moveConfirm', { n: p.move.length })}
          </Button>
        </div>
      )}
    </Sheet>
  );
}

export type { FolderDto };
