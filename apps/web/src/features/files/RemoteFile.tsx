import '../../i18n/deLazy.js';
import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Cloud, Copy as CopyIcon, ExternalLink } from 'lucide-react';
import type { FileDto, FileUploadResultDto, RemoteStatusDto } from '@werft/contracts';
import { formatWhen, t } from '../../i18n/index.js';
import { api, newOpId } from '../../platform/api.js';
import { outbox } from '../../platform/sync.js';
import { copyText } from '../../platform/clipboard.js';
import { toast } from '../../platform/toast.js';
import { useRights } from '../../platform/rights.js';
import { useProjectSnapshot } from '../../platform/queries.js';
import { Button, Notice, Input, Select } from '../../ui/ui.js';
import { DriveConnect } from './DriveConnect.js';
import { errorText, kindLabel, useMyDrives } from './drives.js';

/**
 * ADR 0363: a linked file from an external storage service. Werft asks the service at the moment of opening – with the
 * viewer's own account (personal mode) or the team's service account (service mode) – and shows the current file.
 */
export default function RemotePanel({ file, children }: { file: FileDto; children?: (mime: string, name: string) => ReactNode }) {
  const remote = file.remote!;
  const rights = useRights();
  const [creating, setCreating] = useState(false);
  const status = useQuery({
    queryKey: ['p', file.projectId, 'remote', file.id],
    queryFn: ({ signal }) => api.get<RemoteStatusDto>(`/api/files/${file.id}/remote`, { signal }),
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
  });
  const s = status.isFetchedAfterMount && status.fetchStatus === 'idle' && status.isSuccess ? status.data : undefined;
  const original = s?.state === 'ok' && /^https?:\/\//i.test(s.webUrl ?? '') ? s.webUrl : null;
  const mine = useMyDrives(s?.state === 'no_account' || s?.state === 'reauth');
  const service = mine.data?.services.find((x) => x.id === remote.serviceId);
  const [busy, setBusy] = useState(false);
  async function copy() {
    setBusy(true);
    const opId = newOpId();
    try {
      await outbox.enqueue<FileUploadResultDto>({ opId, kind: 'file.external', projectId: file.projectId, method: 'POST', url: `/api/files/${file.id}/remote/copy`, body: { opId } });
      toast(t('drives.copied', { n: 1 }));
    } catch (x) {
      toast(errorText(x), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-3" data-remote-file={s?.state ?? 'loading'}>
      <div className="space-y-3 rounded-xl bg-zinc-50 px-4 py-3 text-sm dark:bg-zinc-900">
        <div className="flex items-center gap-2">
          <Cloud className="size-5 shrink-0 text-zinc-500" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="font-medium">{remote.serviceName || kindLabel(remote.kind)}</span>
            <span className="block text-xs text-zinc-500">{remote.mode === 'service' ? t('drives.modeService') : t('drives.modePersonal')}</span>
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          {s?.state === 'ok' && s.name && <span className="w-full break-all">{s.name}</span>}
          {original && (
            <a href={original} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-3 text-sm font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-950 dark:hover:bg-zinc-800" data-remote-open="">
              <ExternalLink className="size-4" aria-hidden /> {t('drives.openAt', { name: remote.serviceName || kindLabel(remote.kind) })}
            </a>
          )}
          {original && (remote.kind === 'nextcloud' || remote.kind === 'onedrive') && (
            <Button data-remote-return="" onClick={async () => {
              const url = `${location.origin}/p/${file.projectId}/dateien?datei=${file.id}`;
              if (await copyText(url)) toast(t('drives.returnCopied'), { kind: 'success' });
              else toast(url);
            }}>{t('drives.returnLink')}</Button>
          )}
          {s?.state === 'ok' && rights.edit && !rights.guest && !file.deletedAt && (
            <Button aria-expanded={creating} onClick={() => setCreating(!creating)} data-remote-task="">
              {t('fileComments.toTask')}
            </Button>
          )}
          {s?.state === 'ok' && s.canCopy && rights.edit && !rights.guest && (
            <Button busy={busy} onClick={() => void copy()} data-remote-copy="">
              <CopyIcon className="size-4" aria-hidden /> {t('drives.copyHere')}
            </Button>
          )}
        </div>
      </div>
      {creating && rights.edit && !rights.guest && !file.deletedAt &&
        <div hidden={s?.state !== 'ok'}><DocumentTask file={file} onClose={() => setCreating(false)} /></div>}
      {status.error && <Notice kind="error">{errorText(status.error)}</Notice>}
      {s?.state === 'ok' && s.changed && <p className="text-xs text-zinc-500" data-remote-changed="">{t('drives.changed', { when: s.modifiedAt ? formatWhen(s.modifiedAt) : '' })}</p>}
      {s?.state === 'no_account' && (
        <Notice kind="info" data-remote-state="no_account">
          <span className="block">{t('drives.noAccount', { name: remote.serviceName })}</span>
          {service && (
            <span className="mt-2 block">
              <DriveConnect service={service} onDone={() => void status.refetch()} />
            </span>
          )}
        </Notice>
      )}
      {s?.state === 'reauth' && (
        <Notice kind="error" data-remote-state="reauth">
          <span className="block">{t('drives.reauth')}</span>
          {service && (
            <span className="mt-2 block">
              <DriveConnect service={service} reconnect onDone={() => void status.refetch()} />
            </span>
          )}
        </Notice>
      )}
      {s?.state === 'no_access' && <Notice kind="error" data-remote-state="no_access">{remote.mode === 'service' ? t('drives.noAccessService') : t('drives.noAccess', { name: remote.serviceName })}</Notice>}
      {s?.state === 'missing' && <Notice kind="error" data-remote-state="missing">{t('drives.missing')}</Notice>}
      {s?.state === 'unavailable' && <Notice kind="error" data-remote-state="unavailable">{t('drives.unavailable')}</Notice>}
      {s?.state === 'ok' && (children?.(s.mime ?? remote.mime, s.name ?? file.name) ?? <p className="rounded-xl bg-zinc-50 p-8 text-center text-sm text-zinc-500 dark:bg-zinc-900">{t('drives.noPreview')}</p>)}
    </div>
  );
}

function DocumentTask({ file, onClose }: { file: FileDto; onClose: () => void }) {
  const lists = useProjectSnapshot(file.projectId).data?.lists ?? [];
  const [title, setTitle] = useState('');
  const [listId, setListId] = useState('');
  return (
    <form className="space-y-3" onSubmit={event => {
      event.preventDefault();
      if (!title.trim()) return;
      const opId = newOpId();
      void outbox.enqueue({ opId, projectId: file.projectId, kind: 'file.task', method: 'POST',
        url: `/api/files/${file.id}/task`, body: { opId, title: title.trim(), ...(listId ? { listId } : {}) },
      }).catch(() => {});
      onClose();
    }}>
      <label className="block text-sm font-medium">{t('talk.taskTitle')}
        <Input autoFocus required maxLength={500} value={title} onChange={event => setTitle(event.target.value)} />
      </label>
      {lists.length > 1 && <label className="block text-sm font-medium">{t('talk.taskList')}
        <Select className="w-full" value={listId} onChange={event => setListId(event.target.value)}>
          <option value="">{t('fileTask.autoList')}</option>
          {lists.map(list => <option key={list.id} value={list.id}>{list.name}</option>)}
        </Select>
      </label>}
      <Button type="submit" variant="primary" disabled={!title.trim()}>{t('talk.taskCreate')}</Button>
    </form>
  );
}
