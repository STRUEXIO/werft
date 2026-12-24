import '../../i18n/deLazy.js';
import { useEffect, useState, type FormEvent } from 'react';
import type { FileDto, FileUploadResultDto, LinkTitleDto } from '@werft/contracts';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { useMe } from '../../platform/queries.js';
import { outbox } from '../../platform/sync.js';
import { t } from '../../i18n/index.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input, Notice } from '../../ui/ui.js';

/** Address typed by a person: add https:// when the scheme is missing; only http(s) is kept */
export function normalizeLink(raw: string): string | null {
  const v = raw.trim();
  if (!v) return null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(v) ? v : `https://${v}`);
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password || !u.hostname.includes('.')) return null;
    return u.toString();
  } catch {
    return null;
  }
}

export const linkHost = (url: string) => {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return url;
  }
};

/**
 * ADR 0306: add a link to the files, or change the address of one (a new version). Werft never opens or fetches the
 * address itself – the title is typed (the host is suggested). ADR 0318: when the instance allows fetching links, the
 * page's title is suggested as soon as the address looks complete (only while the name is untouched).
 */
export default function LinkSheet({ projectId, folderId, file, onClose, onSaved }: { projectId: string; folderId: string | null; file?: FileDto; onClose: () => void; onSaved?: (f: FileDto) => void }) {
  const [url, setUrl] = useState(file?.link ?? '');
  const [title, setTitle] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lookup = !!useMe().data?.linkLookup && !file;
  const [titleTouched, setTitleTouched] = useState(false);
  const [looking, setLooking] = useState(false);
  const target = normalizeLink(url);
  useEffect(() => {
    if (!lookup || titleTouched || !target) return;
    let live = true;
    const id = setTimeout(() => {
      setLooking(true);
      void api
        .post<LinkTitleDto>(`/api/projects/${projectId}/files/link-title`, { url: target })
        .then((r) => live && r.title && !titleTouched && setTitle(r.title))
        .catch(() => {})
        .finally(() => live && setLooking(false));
    }, 600);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [lookup, target, titleTouched, projectId]);
  async function save(e: FormEvent) {
    e.preventDefault();
    const target = normalizeLink(url);
    if (!target) return setError(t('fileLink.badUrl'));
    const name = title.trim() || linkHost(target);
    const opId = newOpId();
    setBusy(true);
    setError('');
    try {
      const r = await outbox.enqueue<FileUploadResultDto>({
        opId,
        kind: 'file.weblink',
        projectId,
        method: file ? 'PUT' : 'POST',
        url: file ? `/api/files/${file.id}/link` : `/api/projects/${projectId}/files/link`,
        body: file ? { opId, expectedVersion: file.version, url: target } : { opId, folderId, title: name, url: target },
      });
      onSaved?.(r.file);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'version_conflict' ? t('fileLink.conflict') : err instanceof Error ? err.message : t('error.generic'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet open onClose={onClose} title={file ? t('fileLink.edit') : t('fileLink.new')}>
      <form onSubmit={save} className="space-y-4" data-link-sheet="">
        <label className="block space-y-1">
          <span className="text-sm font-medium">{t('fileLink.url')}</span>
          <Input value={url} onChange={(e) => setUrl(e.target.value)} inputMode="url" autoComplete="url" placeholder="https://" maxLength={2000} autoFocus data-link-url="" />
        </label>
        {!file && (
          <label className="block space-y-1">
            <span className="text-sm font-medium">{t('fileLink.title')}</span>
            <Input value={title} onChange={(e) => (setTitle(e.target.value), setTitleTouched(true))} maxLength={200} placeholder={looking ? t('fileLink.looking') : target ? linkHost(target) : t('fileLink.titleHint')} data-link-title="" />
          </label>
        )}
        <p className="text-xs text-zinc-500">{t(file ? 'fileLink.editHint' : lookup ? 'fileLink.hintLookup' : 'fileLink.hint')}</p>
        {error && <Notice kind="error">{error}</Notice>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" busy={busy} disabled={!url.trim()}>
            {t('common.save')}
          </Button>
          <Button type="button" onClick={onClose}>
            {t('common.cancel')}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}
