import { useEffect, useId, useState } from 'react';
import type { KabaImportPreviewDto, KabaImportResult, ProjectSnapshotDto, TaskListDto } from '@werft/contracts';
import '../../i18n/deLazy.js';
import { locale, t, type MessageKey } from '../../i18n/index.js';
import { ApiError, newOpId } from '../../platform/api.js';
import { keys, queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { FileDrop } from '../../ui/FileDrop.js';
import { Button, Notice, Select } from '../../ui/ui.js';
import { areaChain, pathText } from '../areas/areaPath.js';
import { closeTaskImport } from './store.js';

/** What the package leaves out or Werft changes – one line each in the preview */
const LOSS: Record<string, MessageKey> = {
  rules: 'kaba.loss.rules',
  gates: 'kaba.loss.gates',
  'custom-fields': 'kaba.loss.fields',
  approvals: 'kaba.loss.approvals',
  guests: 'kaba.loss.guests',
  'share-links': 'kaba.loss.links',
  forms: 'kaba.loss.forms',
  'time-entries': 'kaba.loss.time',
  series: 'kaba.loss.series',
  participants: 'kaba.loss.participants',
  'cover-images': 'kaba.loss.covers',
  'owner-as-assignee': 'kaba.loss.owner',
  'completed-at': 'kaba.loss.completedAt',
  'comment-authors': 'kaba.loss.commentAuthors',
};

/**
 * ADR 0273: KaBa project package (.zip from KaBa „Exportieren … › Projektpaket“) into this project. Preview from the
 * server (counts, columns, people, losses), explicit person mapping and confirmation, then one import.
 */
export function KabaImport({ snapshot, lists, initialListId, initialFile }: { snapshot: ProjectSnapshotDto; lists: TaskListDto[]; initialListId: string; initialFile?: File }) {
  const id = useId();
  const projectId = snapshot.project.id;
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<KabaImportPreviewDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [listId, setListId] = useState(initialListId);
  const [useColumns, setUseColumns] = useState(true);
  const [map, setMap] = useState<Record<string, string>>({});
  const [confirmed, setConfirmed] = useState(false);
  const list = lists.find((l) => l.id === listId);
  const members = snapshot.members.filter((m) => m.role !== 'guest');

  const send = async (qs: string, f: File) => {
    const r = await fetch(`/api/projects/${projectId}/tasks/import/kaba?${qs}`, { method: 'POST', headers: { 'content-type': 'application/zip', 'x-werft-upload': '1' }, body: f });
    const data = await r.json();
    if (!r.ok) throw new ApiError(r.status, data);
    return data;
  };

  async function pick(f: File | null) {
    setFile(f);
    setPreview(null);
    setError(null);
    setConfirmed(false);
    if (!f) return;
    setBusy(true);
    try {
      const p = (await send('preview=1', f)) as KabaImportPreviewDto;
      setPreview(p);
      setMap(Object.fromEntries(p.people.filter((x) => x.suggestedUserId).map((x) => [x.key, x.suggestedUserId!])));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('error.generic'));
    } finally {
      setBusy(false);
    }
  }

  async function run() {
    if (!file || !preview || !list || !confirmed) return;
    setBusy(true);
    setError(null);
    try {
      const memberMap = Object.fromEntries(preview.people.map((p) => [p.key, map[p.key] || null]));
      const options = { opId: newOpId(), listId, useSourceColumns: useColumns, memberMap, confirmed: true };
      const r = (await send(`options=${encodeURIComponent(JSON.stringify(options))}`, file)) as KabaImportResult;
      void queryClient.invalidateQueries({ queryKey: keys.snapshot(projectId) });
      toast(t('kaba.done', { n: r.tasks, files: r.files, comments: r.comments }));
      closeTaskImport();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('error.generic'));
    } finally {
      setBusy(false);
    }
  }

  // abgelegtes oder gewähltes Paket aus der Aufgabenliste gleich prüfen
  useEffect(() => {
    if (initialFile) void pick(initialFile);
  }, [initialFile]); // eslint-disable-line react-hooks/exhaustive-deps

  const c = preview?.counts;
  const size = (b: number) => (b < 1024 * 1024 ? `${new Intl.NumberFormat(locale).format(Math.max(1, Math.round(b / 1024)))} KB` : `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(b / 1024 / 1024)} MB`);
  return (
    <div className="space-y-4" data-kaba-import="">
      <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('kaba.hint')}</p>
      <FileDrop label={t('kaba.file')} accept=".zip,application/zip" disabled={busy} onFiles={(files) => void pick(files[0] ?? null)} inputProps={{ 'data-kaba-file': '' }} />
      {file && <p className="break-all text-sm font-medium">{file.name}</p>}
      {busy && !preview && <p className="text-sm text-zinc-500">{t('kaba.reading')}</p>}
      {error && <Notice kind="error">{error}</Notice>}
      {preview && c && (
        <>
          <section aria-label={t('imp.preview')} className="space-y-2" data-kaba-preview="">
            <h3 className="text-sm font-semibold">{t('kaba.previewTitle', { title: preview.board.title })}</h3>
            {preview.alreadyImported && <Notice kind="error">{t('kaba.already', { date: new Date(preview.alreadyImported.at).toLocaleDateString(locale) })}</Notice>}
            <ul className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
              <li>{t('kaba.count.cards', { n: c.cards })}</li>
              <li>{t('kaba.count.columns', { n: c.columns })}</li>
              <li>{t('kaba.count.labels', { n: c.labels })}</li>
              <li>{t('kaba.count.checklist', { n: c.checklistItems })}</li>
              <li>{t('kaba.count.comments', { n: c.comments })}</li>
              <li>{t('kaba.count.files', { n: c.files, size: size(preview.bytes) })}</li>
              <li>{t('kaba.count.links', { n: c.dependencies + c.relations })}</li>
              {c.archivedCards > 0 && <li className="text-zinc-500">{t('kaba.count.archived', { n: c.archivedCards })}</li>}
            </ul>
          </section>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-2 text-sm font-medium">
              <label htmlFor={`${id}-list`}>{t('imp.list')}</label>
              <Select id={`${id}-list`} value={list ? listId : ''} onChange={(e) => setListId(e.target.value)}>
                {!list && (
                  <option value="" disabled>
                    {t('imp.list')}
                  </option>
                )}
                {lists.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name ?? t('list.default')} · {l.areaId ? pathText(areaChain(snapshot.areas, l.areaId)) : t('areas.general')}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1 size-4" checked={useColumns} onChange={(e) => setUseColumns(e.target.checked)} />
            <span>
              {t('kaba.useColumns')}
              <span className="block text-xs text-zinc-500">{preview.columns.map((x) => `${x.name} (${x.cards})`).join(' · ')}</span>
            </span>
          </label>

          {preview.people.length > 0 && (
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">{t('imp.people')}</legend>
              <p className="text-xs text-zinc-500">{t('kaba.peopleHint')}</p>
              {preview.people.map((p) => (
                <label key={p.key} className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="min-w-32 flex-1 truncate">
                    {p.name}
                    {p.email && <span className="block truncate text-xs text-zinc-500">{p.email}</span>}
                  </span>
                  <Select aria-label={p.name} className="min-w-48 flex-1" value={map[p.key] ?? ''} onChange={(e) => setMap((x) => ({ ...x, [p.key]: e.target.value }))}>
                    <option value="">{t('kaba.keepName')}</option>
                    {members.map((m) => (
                      <option key={m.userId} value={m.userId}>
                        {m.name}
                      </option>
                    ))}
                  </Select>
                </label>
              ))}
            </fieldset>
          )}

          <section className="space-y-1 rounded-xl bg-zinc-100 p-3 text-sm dark:bg-zinc-800" data-kaba-losses="">
            <h3 className="font-semibold">{t('kaba.lossTitle')}</h3>
            <ul className="list-inside list-disc text-zinc-700 dark:text-zinc-300">
              {preview.excluded.map((x) => {
                const [key, n] = x.split(':');
                if (key === 'missing-files') return <li key={x}>{t('kaba.loss.missingFiles', { n: Number(n) })}</li>;
                if (key === 'comments-of-deleted-users') return <li key={x}>{t('kaba.loss.deletedComments', { n: Number(n) })}</li>;
                return LOSS[key!] ? <li key={x}>{t(LOSS[key!]!)}</li> : null;
              })}
              <li>{t('kaba.loss.noAccess')}</li>
            </ul>
            <label className="mt-2 flex items-start gap-2">
              <input type="checkbox" className="mt-1 size-4" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} data-kaba-confirm="" />
              <span>{t('kaba.confirm')}</span>
            </label>
          </section>
        </>
      )}
      <p className="text-xs text-zinc-500">{t('kaba.sourceStays')}</p>
      <div className="flex justify-end gap-2 pb-[env(safe-area-inset-bottom)]">
        <Button type="button" variant="ghost" onClick={closeTaskImport}>
          {t('common.cancel')}
        </Button>
        <Button type="button" variant="primary" busy={busy && !!preview} disabled={!preview || !list || !confirmed || !!preview.alreadyImported || busy} onClick={() => void run()} data-kaba-submit="">
          {preview ? t('kaba.submit', { n: preview.counts.cards }) : t('kaba.submit0')}
        </Button>
      </div>
    </div>
  );
}
