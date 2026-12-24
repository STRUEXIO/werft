import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import type { FileDto, FileTransferPreviewDto, FileTransferResultDto, FolderDto, ProjectDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { useProjectCards } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Field, Notice, Select } from '../../ui/ui.js';

/**
 * 0.145 (ADR 0147): Datei in ein anderes Projekt verschieben. Erst Ziel (Projekt und optional Ordner), dann Vorschau –
 * was mitgeht, was blockiert, was nicht mehr funktioniert –, dann ausdrücklich bestätigen.
 */
export function FileTransferSheet({ projectId, file, files, onClose, onDone }: { projectId: string; file?: FileDto; files?: FileDto[]; onClose: () => void; onDone?: () => void }) {
  // 0.153 (ADR 0155): eine Datei oder eine Auswahl – derselbe Transfer, dieselbe Vorschau
  const list = files ?? (file ? [file] : []);
  const ids = list.map((f) => f.id);
  const navigate = useNavigate();
  const self = useQuery({ queryKey: ['p', projectId, 'self'], queryFn: () => api.get<ProjectDto>(`/api/projects/${projectId}`) });
  const cards = useProjectCards(self.data?.workspaceId ?? '', false);
  const targets = (cards.data?.items ?? []).filter((p) => p.id !== projectId && !p.template && !p.archived && p.role !== 'guest');
  const [target, setTarget] = useState('');
  const [parent, setParent] = useState('');
  const [wider, setWider] = useState(false);
  const [loss, setLoss] = useState(false);
  const [opId] = useState(newOpId);
  const [busy, setBusy] = useState(false);
  const tFolders = useQuery({ queryKey: ['transfer', target, 'folders'], queryFn: () => api.get<{ folders: FolderDto[] }>(`/api/projects/${target}/files`), enabled: !!target, retry: false });
  const preview = useQuery({
    queryKey: ['transfer', 'files', ids.join(','), target, parent],
    queryFn: () => api.post<FileTransferPreviewDto>(`/api/projects/${projectId}/files/transfer`, { opId: newOpId(), fileIds: ids, targetProjectId: target, targetFolderId: parent || null, dryRun: true }),
    enabled: !!target,
    retry: false,
    staleTime: 0,
  });
  const p = preview.data;
  const name = targets.find((x) => x.id === target)?.name ?? '';
  const lossy = !!p?.confirmLoss;
  async function go() {
    setBusy(true);
    try {
      const r = await api.post<FileTransferResultDto>(`/api/projects/${projectId}/files/transfer`, { opId, fileIds: ids, targetProjectId: target, targetFolderId: parent || null, allowWider: wider, allowLoss: loss, expectedPlan: p!.planKey });
      toast(t('fileTransfer.done', { n: r.moved, project: name }), { kind: 'success' });
      onDone?.();
      onClose();
      void navigate({ to: '/p/$projectId/dateien', params: { projectId: target }, search: { ...(parent ? { ordner: parent } : {}) } });
    } catch (err) {
      toast(err instanceof ApiError ? err.message : t('error.generic'), { kind: 'error' });
      if (err instanceof ApiError && err.code === 'plan_changed') (setWider(false), setLoss(false), void preview.refetch());
    } finally {
      setBusy(false);
    }
  }
  const line = (label: string, value: string | number, key?: string) => (
    <li className="flex gap-2" data-file-lost={key}>
      <span className="min-w-0 flex-1 text-zinc-600 dark:text-zinc-400">{label}</span>
      <span className="min-w-0 text-right">{value}</span>
    </li>
  );
  const folders = tFolders.data?.folders ?? [];
  return (
    <Sheet open onClose={onClose} title={list.length === 1 ? t('fileTransfer.title', { name: list[0]!.name }) : t('fileTransfer.titleMany', { n: list.length })}>
      <div className="space-y-4" data-file-transfer="">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t('transfer.project')}>
            <Select value={target} onChange={(e) => (setTarget(e.target.value), setParent(''), setWider(false), setLoss(false))} data-file-transfer-project="">
              <option value="">{t('transfer.pickProject')}</option>
              {targets.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </Select>
          </Field>
          {target && folders.length > 0 && (
            <Field label={t('fileTransfer.folder')}>
              <Select value={parent} onChange={(e) => (setParent(e.target.value), setWider(false))} data-file-transfer-folder="">
                <option value="">{t('fileTransfer.top')}</option>
                {folders.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
        </div>
        {cards.data && !targets.length && <Notice>{t('transfer.noTargets')}</Notice>}
        {preview.error && <Notice kind="error">{preview.error instanceof ApiError ? preview.error.message : t('error.generic')}</Notice>}
        {p && (
          <div className="space-y-3 text-sm" data-file-transfer-preview="">
            {p.blocked.length > 0 && (
              <Notice kind="error">
                {t('fileTransfer.blocked')}
                <ul className="mt-1 list-disc pl-4">
                  {p.blocked.map((b) => (
                    <li key={`${b.id}-${b.reason}`}>{t(`fileTransfer.reason.${b.reason}` as 'fileTransfer.reason.approval', { name: b.name })}</li>
                  ))}
                </ul>
              </Notice>
            )}
            <section>
              <h3 className="font-medium">{t('transfer.carried')}</h3>
              <ul className="space-y-0.5">
                {p.files.map((x) => (
                  <li key={x.id} className="flex gap-2" data-file-transfer-item={x.name}>
                    <span className="min-w-0 flex-1 truncate">{x.name}</span>
                    {x.newName && <span className="text-amber-700 dark:text-amber-400" data-file-new-name={x.newName}>{t('fileTransfer.renamed', { name: x.newName })}</span>}
                  </li>
                ))}
                {line(t('fileTransfer.versions'), p.carried.versions)}
                {p.carried.comments > 0 && line(t('fileTransfer.comments'), p.carried.comments)}
                {p.carried.marks > 0 && line(t('fileTransfer.marks'), p.carried.marks)}
                {/* 0.152 (ADR 0154): Tags – gleichnamige im Ziel werden zugeordnet (gleicher Name, bitte prüfen), andere neu angelegt */}
                {p.tags?.created.length ? (
                  <li className="flex gap-2" data-file-tags-created="">
                    {t('fileTransfer.tagsCreated', { names: p.tags.created.join(', ') })}
                  </li>
                ) : null}
                {p.tags?.mapped.length ? (
                  <li className="flex gap-2 text-amber-800 dark:text-amber-300" data-file-tags-mapped="">
                    {t('fileTransfer.tagsMapped', { names: p.tags.mapped.join(', ') })}
                  </li>
                ) : null}
                {p.tags?.notCarried?.length ? (
                  <li className="flex gap-2 text-amber-800 dark:text-amber-300" data-file-tags-not-carried="">
                    {t('fileTransfer.tagsNotCarried', { names: p.tags.notCarried.join(', ') })}
                  </li>
                ) : null}
              </ul>
            </section>
            <section>
              <h3 className="font-medium">{t('pageTransfer.lostTitle')}</h3>
              {!lossy ? (
                <p className="text-zinc-500">{t('transfer.nothingDropped')}</p>
              ) : (
                <ul className="space-y-0.5">
                  {p.lost.taskLinks > 0 && line(t('fileTransfer.taskLinks'), p.lost.taskLinks, 'tasks')}
                  {p.lost.relations > 0 && line(t('pageTransfer.relations'), p.lost.relations, 'relations')}
                  {p.lost.pins > 0 && line(t('pageTransfer.pins'), p.lost.pins, 'pins')}
                  {p.lost.shares > 0 && line(t('pageTransfer.shares'), p.lost.shares, 'shares')}
                  {p.lost.talkRefs > 0 && line(t('pageTransfer.talkRefs'), p.lost.talkRefs, 'talk')}
                  {p.lost.derivedTasks > 0 && line(t('fileTransfer.derived'), p.lost.derivedTasks, 'derived')}
                  {p.lost.pages > 0 && line(t('fileTransfer.pages'), p.lost.pages, 'pages')}
                </ul>
              )}
              {lossy && (
                <label className="mt-2 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-2 dark:border-amber-800 dark:bg-amber-950/40">
                  <input type="checkbox" className="mt-0.5 size-5" checked={loss} onChange={(e) => setLoss(e.target.checked)} data-file-transfer-allow-loss="" />
                  <span>{t('pageTransfer.allowLoss')}</span>
                </label>
              )}
            </section>
            <p className="text-xs text-zinc-500">{t('fileTransfer.keeps')}</p>
            {p.wider && (
              <label className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-2 dark:border-amber-800 dark:bg-amber-950/40" data-file-transfer-wider="">
                <input type="checkbox" className="mt-0.5 size-5" checked={wider} onChange={(e) => setWider(e.target.checked)} />
                <span>{t('fileTransfer.wider', { n: p.newReaders })}</span>
              </label>
            )}
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" busy={busy} disabled={!p || p.blocked.length > 0 || (p.wider && !wider) || (lossy && !loss)} onClick={() => void go()} data-file-transfer-confirm="">
            {t('fileTransfer.confirm')}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
