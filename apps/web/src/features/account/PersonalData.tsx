import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, ShieldAlert } from 'lucide-react';
import type { DeletionPreviewDto } from '@werft/contracts';
import { t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { Button, Field, Input, Notice } from '../../ui/ui.js';
import { Sheet } from '../../ui/Sheet.js';

/**
 * F14 (ADR 0287): rights of data subjects – download all data, delete the account. `base` is `/api/me` for the
 * person themself or `/api/admin/users/<id>` for the user administration.
 */
export function PersonalData({ base, email, self, onDeleted }: { base: string; email: string; self: boolean; onDeleted: () => void }) {
  const [deleting, setDeleting] = useState(false);
  return (
    <div className="space-y-3" data-personal-data="">
      <p className="text-sm text-zinc-500">{t(self ? 'privacy.exportHint' : 'privacy.exportHintAdmin')}</p>
      <a href={`${base}/data-export`} download className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-zinc-300 px-3 text-sm font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800" data-data-export="">
        <Download className="size-4" aria-hidden />
        {t('privacy.export')}
      </a>
      <div className="border-t border-zinc-200 pt-3 dark:border-zinc-800">
        <p className="text-sm text-zinc-500">{t(self ? 'privacy.deleteHint' : 'privacy.deleteHintAdmin')}</p>
        <Button className="mt-2" onClick={() => setDeleting(true)} data-account-delete="">
          <ShieldAlert className="size-4" aria-hidden />
          {t(self ? 'privacy.deleteOwn' : 'privacy.delete')}
        </Button>
      </div>
      {deleting && <DeleteSheet base={base} email={email} self={self} onClose={() => setDeleting(false)} onDeleted={onDeleted} />}
    </div>
  );
}

function DeleteSheet({ base, email, self, onClose, onDeleted }: { base: string; email: string; self: boolean; onClose: () => void; onDeleted: () => void }) {
  const q = useQuery({ queryKey: ['deletion', base], queryFn: () => api.get<DeletionPreviewDto>(`${base}/deletion`), staleTime: 0 });
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const d = q.data;
  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await api.post(`${base}/deletion`, { opId: newOpId(), confirmEmail: confirm });
      onDeleted();
    } catch (x) {
      setError(x instanceof ApiError ? x.message : t('error.generic'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet open onClose={onClose} title={t(self ? 'privacy.deleteOwn' : 'privacy.delete')}>
      {q.isError ? <Notice kind="error">{q.error instanceof ApiError ? q.error.message : t('error.generic')}</Notice> : !d ? <p className="text-sm text-zinc-500">{t('common.loading')}</p> : (
        <div className="space-y-4" data-deletion-preview="">
          {d.blockers.length > 0 ? (
            <Notice kind="error">
              <p className="font-medium">{t('privacy.blocked')}</p>
              <ul className="mt-1 list-disc pl-4 text-sm">
                {d.blockers.map((b) => <li key={b.kind} data-blocker={b.kind}>{t(`privacy.blocker.${b.kind}` as MessageKey, { names: b.names.join(', ') })}</li>)}
              </ul>
            </Notice>
          ) : (
            <>
              <p className="text-sm">{t(self ? 'privacy.consequencesOwn' : 'privacy.consequences', { name: d.name })}</p>
              <ul className="list-disc space-y-1 pl-4 text-sm">
                <li>{t('privacy.goes', { workspaces: d.counts.workspaces, projects: d.counts.projects })}</li>
                {d.counts.privateAreas > 0 && <li>{t('privacy.goesPrivate', { n: d.counts.privateAreas })}</li>}
                {d.counts.timeEntries > 0 && <li>{t('privacy.goesTime', { n: d.counts.timeEntries })}</li>}
                <li>{t('privacy.stays', { tasks: d.counts.tasksCreated, comments: d.counts.comments })}</li>
              </ul>
              <Notice>{t('privacy.exportFirst')}</Notice>
              <Field label={t(self ? 'privacy.confirmOwn' : 'privacy.confirm', { email })}>
                <Input type="email" autoComplete="off" value={confirm} onChange={(e) => setConfirm(e.target.value)} data-confirm-email="" />
              </Field>
              {error && <Notice kind="error">{error}</Notice>}
              <div className="flex flex-wrap gap-2">
                <Button variant="danger" busy={busy} disabled={confirm.trim().toLowerCase() !== email.toLowerCase()} onClick={() => void remove()}>{t('privacy.deleteNow')}</Button>
                <Button onClick={onClose}>{t('common.cancel')}</Button>
              </div>
            </>
          )}
        </div>
      )}
    </Sheet>
  );
}
