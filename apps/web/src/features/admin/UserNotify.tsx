import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bell } from 'lucide-react';
import { DIGEST_MODES, type DigestMode, type NotifyPrefsDto } from '@werft/contracts';
import { formatWhen, t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { ContentGroup } from '../../ui/ContentGroup.js';
import { LoadError, ViewSkeleton } from '../../ui/Skeleton.js';
import { Notice } from '../../ui/ui.js';
import { NotificationRules } from '../inbox/NotificationRules.js';

/**
 * ADR 0219: Benachrichtigungen einer Person in der Instanzverwaltung einstellen – Zusammenfassung und Kanäle je Anlass,
 * z. B. für Menschen, die selten in Werft sind und sich von Mails gestört fühlen. Geräte bleiben privat; die Person
 * sieht in ihren Einstellungen, dass eine Admin angepasst hat, und kann alles selbst wieder ändern.
 */
export function UserNotify({ userId, name }: { userId: string; name: string }) {
  const url = `/api/admin/users/${encodeURIComponent(userId)}/notify`;
  const queryKey = ['admin', 'userNotify', userId] as const;
  const q = useQuery({ queryKey, queryFn: () => api.get<NotifyPrefsDto>(url) });
  const [busy, setBusy] = useState(false), [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  if (q.isError) return <LoadError onRetry={() => void q.refetch()} />;
  const p = q.data;
  if (!p) return <ViewSkeleton kind="cards" />;
  async function setDigest(digest: DigestMode) {
    setBusy(true); setMessage(null);
    const before = p!;
    queryClient.setQueryData<NotifyPrefsDto>(queryKey, { ...before, digest });
    try {
      queryClient.setQueryData(queryKey, await api.patch<NotifyPrefsDto>(url, { opId: newOpId(), expectedVersion: p!.version, patch: { digest } }));
      setMessage({ error: false, text: t('admin.saved') });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'version_conflict') { queryClient.setQueryData(queryKey, e.body.current as NotifyPrefsDto); setMessage({ error: true, text: t('ws.conflict') }); }
      else { queryClient.setQueryData(queryKey, before); setMessage({ error: true, text: (e as Error).message }); }
    } finally { setBusy(false); }
  }
  return <div className="space-y-4" data-user-notify={userId}>
    <Notice>{t('admin.notifyHint', { name })}</Notice>
    {p.adminSet && <p className="text-xs text-zinc-500">{t('admin.notifyLast', { when: formatWhen(p.adminSet.at), by: p.adminSet.by ?? t('notify.adminUnknown') })}</p>}
    <ContentGroup title={t('notify.digest')} icon={Bell} level={3}>
      <fieldset aria-busy={busy} className="space-y-1">
        <legend className="sr-only">{t('notify.digest')}</legend>
        {DIGEST_MODES.map((m) => <label key={m} className="flex min-h-11 items-center gap-3 text-sm">
          <input type="radio" name={`digest-${userId}`} checked={p.digest === m} onChange={() => { if (!busy) void setDigest(m); }} className="size-4 accent-[var(--color-accent)]" />
          {t(`notify.digest.${m}` as MessageKey)}
        </label>)}
      </fieldset>
      {!p.mailEnabled && <Notice>{t('notify.noMail')}</Notice>}
      {message && <Notice kind={message.error ? 'error' : 'success'}>{message.text}</Notice>}
    </ContentGroup>
    <NotificationRules data={p} target={{ url, queryKey }} />
  </div>;
}
