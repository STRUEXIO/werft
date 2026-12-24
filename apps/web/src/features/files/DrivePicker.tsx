import '../../i18n/deLazy.js';
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Cloud, FileText, Folder, Link2, Copy as CopyIcon } from 'lucide-react';
import type { DriveListDto, DriveRootDto, FileUploadResultDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { formatBytes } from '@werft/domain';
import { api, newOpId } from '../../platform/api.js';
import { outbox } from '../../platform/sync.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Notice, Select } from '../../ui/ui.js';
import { DriveConnect } from './DriveConnect.js';
import { errorText, kindLabel, rootLabel, useProjectDrives } from './drives.js';

/**
 * ADR 0363: choose files in an external storage service and link them (default) or copy them into the project.
 * Folders open, files are ticked; nothing is synchronised – a link always shows the current file at the service.
 */
export default function DrivePicker({ projectId, folderId, onClose }: { projectId: string; folderId: string | null; onClose: () => void }) {
  const drives = useProjectDrives(projectId);
  const accounts = useMemo(() => drives.data?.accounts ?? [], [drives.data]);
  const [accountId, setAccountId] = useState<string>('');
  const account = accounts.find((a) => a.id === accountId) ?? accounts[0];
  useEffect(() => {
    if (!accountId && accounts[0]) setAccountId(accounts[0].id);
  }, [accounts, accountId]);
  const roots = useQuery({
    queryKey: ['p', projectId, 'drives', account?.id, 'roots'],
    queryFn: ({ signal }) => api.get<{ items: DriveRootDto[] }>(`/api/projects/${projectId}/drives/${account!.id}/roots`, { signal }),
    enabled: !!account && account.state !== 'reauth',
    retry: false,
  });
  const [root, setRoot] = useState<string>('');
  const rootId = root || roots.data?.items[0]?.id || '';
  const [path, setPath] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => setPath([]), [rootId, account?.id]);
  const folder = path.at(-1)?.id ?? null;
  const items = useQuery({
    queryKey: ['p', projectId, 'drives', account?.id, 'items', rootId, folder],
    queryFn: ({ signal }) => api.get<DriveListDto>(`/api/projects/${projectId}/drives/${account!.id}/items?root=${encodeURIComponent(rootId)}${folder ? `&folder=${encodeURIComponent(folder)}` : ''}`, { signal }),
    enabled: !!account && !!rootId,
    retry: false,
  });
  const [picked, setPicked] = useState<Map<string, string>>(new Map());
  const [mode, setMode] = useState<'link' | 'copy'>('link');
  const [busy, setBusy] = useState(false);
  useEffect(() => setPicked(new Map()), [account?.id, rootId]);
  useEffect(() => {
    if (!account?.allowCopy) setMode('link');
  }, [account?.allowCopy]);

  async function add() {
    if (!account || !picked.size) return;
    setBusy(true);
    let ok = 0;
    const failed: string[] = [];
    for (const [item, name] of picked) {
      const opId = newOpId();
      try {
        await outbox.enqueue<FileUploadResultDto>({ opId, kind: 'file.external', projectId, method: 'POST', url: `/api/projects/${projectId}/files/external`, body: { opId, folderId, accountId: account.id, root: rootId, item, mode } });
        ok++;
      } catch (x) {
        failed.push(`${name}: ${errorText(x)}`);
      }
    }
    setBusy(false);
    if (ok) toast(t(mode === 'link' ? 'drives.linked' : 'drives.copied', { n: ok }));
    if (failed.length) toast(failed.slice(0, 3).join('\n'), { kind: 'error' });
    if (!failed.length) onClose();
  }

  const empty = drives.data && !accounts.length;
  return (
    <Sheet open onClose={onClose} title={t('drives.pickTitle')} wide>
      <div className="space-y-4" data-drive-picker="">
        {drives.data && !drives.data.allowed && <Notice kind="info">{t('drives.policyOff')}</Notice>}
        {empty && drives.data?.allowed && (
          <div className="space-y-3">
            <p className="text-sm text-zinc-500">{drives.data.connectable.length ? t('drives.connectFirst') : t('drives.noneSetUp')}</p>
            <div className="flex flex-wrap gap-2">
              {drives.data.connectable.map((s) => (
                <DriveConnect key={s.id} service={s} onDone={() => void drives.refetch()} />
              ))}
            </div>
          </div>
        )}
        {account && (
          <>
            <div className="flex flex-wrap items-end gap-3">
              {accounts.length > 1 && (
                <label className="space-y-1">
                  <span className="block text-sm font-medium">{t('drives.account')}</span>
                  <Select value={account.id} onChange={(e) => setAccountId(e.target.value)} data-drive-account="">
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.personal ? `${a.serviceName} – ${a.account}` : `${a.serviceName} – ${a.label} (${t('drives.serviceAccount')})`}
                      </option>
                    ))}
                  </Select>
                </label>
              )}
              {(roots.data?.items.length ?? 0) > 1 && (
                <label className="space-y-1">
                  <span className="block text-sm font-medium">{t('drives.area')}</span>
                  <Select value={rootId} onChange={(e) => setRoot(e.target.value)} data-drive-root="">
                    {roots.data!.items.map((r) => (
                      <option key={r.id} value={r.id}>
                        {rootLabel(r)}
                      </option>
                    ))}
                  </Select>
                </label>
              )}
            </div>
            <p className="flex items-center gap-2 text-xs text-zinc-500">
              <Cloud className="size-4" aria-hidden />
              {account.personal ? t('drives.personalHint', { kind: kindLabel(account.kind) }) : t('drives.serviceHint')}
            </p>
            {account.state === 'reauth' && (
              <Notice kind="error">
                {t('drives.reauth')}{' '}
                {drives.data && <DriveConnect service={{ id: account.serviceId, kind: account.kind, name: account.serviceName, signIn: account.signIn }} reconnect onDone={() => void drives.refetch()} />}
              </Notice>
            )}
            {roots.error && <Notice kind="error">{errorText(roots.error)}</Notice>}
            {rootId && (
              <nav aria-label={t('drives.path')} className="flex flex-wrap items-center gap-1 text-sm">
                <button type="button" className="rounded px-1 hover:underline" onClick={() => setPath([])}>
                  {rootLabel(roots.data?.items.find((r) => r.id === rootId) ?? { id: rootId, name: '', kind: 'folder' })}
                </button>
                {path.map((p, i) => (
                  <span key={p.id} className="flex items-center gap-1">
                    <ChevronRight className="size-3 text-zinc-400" aria-hidden />
                    <button type="button" className="rounded px-1 hover:underline" onClick={() => setPath(path.slice(0, i + 1))}>
                      {p.name}
                    </button>
                  </span>
                ))}
              </nav>
            )}
            {items.error && <Notice kind="error">{errorText(items.error)}</Notice>}
            {items.isLoading && <p className="text-sm text-zinc-500">{t('common.loading')}</p>}
            {items.data && (
              <ul className="max-h-[50vh] divide-y divide-zinc-100 overflow-y-auto rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-700" data-drive-items="">
                {!items.data.items.length && <li className="p-3 text-sm text-zinc-500">{t('drives.emptyFolder')}</li>}
                {items.data.items.map((it) =>
                  it.folder ? (
                    <li key={it.id}>
                      <button type="button" className="flex min-h-11 w-full items-center gap-3 px-3 text-left text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800" onClick={() => setPath([...path, { id: it.id, name: it.name }])} data-drive-folder={it.name}>
                        <Folder className="size-4 shrink-0 text-zinc-500" aria-hidden />
                        <span className="min-w-0 flex-1 truncate">{it.name}</span>
                        <ChevronRight className="size-4 text-zinc-400" aria-hidden />
                      </button>
                    </li>
                  ) : (
                    <li key={it.id}>
                      <label className="flex min-h-11 cursor-pointer items-center gap-3 px-3 text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800" data-drive-file={it.name}>
                        <input
                          type="checkbox"
                          className="size-4"
                          checked={picked.has(it.id)}
                          onChange={(e) => {
                            const next = new Map(picked);
                            if (e.target.checked) next.set(it.id, it.name);
                            else next.delete(it.id);
                            setPicked(next);
                          }}
                        />
                        <FileText className="size-4 shrink-0 text-zinc-500" aria-hidden />
                        <span className="min-w-0 flex-1 truncate">{it.name}</span>
                        {it.size !== null && <span className="shrink-0 text-xs text-zinc-500">{formatBytes(it.size)}</span>}
                      </label>
                    </li>
                  ),
                )}
              </ul>
            )}
            {items.data?.truncated && <p className="text-xs text-zinc-500">{t('drives.truncated')}</p>}
            {account.allowCopy && (
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">{t('drives.how')}</legend>
                <label className="flex items-start gap-2 text-sm">
                  <input type="radio" name="drive-mode" className="mt-1" checked={mode === 'link'} onChange={() => setMode('link')} data-drive-mode="link" />
                  <span>
                    <span className="flex items-center gap-1 font-medium">
                      <Link2 className="size-4" aria-hidden /> {t('drives.modeLink')}
                    </span>
                    <span className="block text-xs text-zinc-500">{t('drives.modeLinkHint')}</span>
                  </span>
                </label>
                <label className="flex items-start gap-2 text-sm">
                  <input type="radio" name="drive-mode" className="mt-1" checked={mode === 'copy'} onChange={() => setMode('copy')} data-drive-mode="copy" />
                  <span>
                    <span className="flex items-center gap-1 font-medium">
                      <CopyIcon className="size-4" aria-hidden /> {t('drives.modeCopy')}
                    </span>
                    <span className="block text-xs text-zinc-500">{t('drives.modeCopyHint')}</span>
                  </span>
                </label>
              </fieldset>
            )}
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" busy={busy} disabled={!picked.size} onClick={() => void add()} data-drive-add="">
                {t(mode === 'link' ? 'drives.addLink' : 'drives.addCopy', { n: picked.size })}
              </Button>
              <Button onClick={onClose}>{t('common.cancel')}</Button>
            </div>
            {!!drives.data?.connectable.length && (
              <div className="flex flex-wrap items-center gap-2 border-t border-zinc-100 pt-3 text-sm dark:border-zinc-800">
                <span className="text-zinc-500">{t('drives.more')}</span>
                {drives.data.connectable.map((s) => (
                  <DriveConnect key={s.id} service={s} onDone={() => void drives.refetch()} />
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
