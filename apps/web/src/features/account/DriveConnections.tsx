import '../../i18n/deLazy.js';
import { Cloud } from 'lucide-react';
import { formatWhen, t } from '../../i18n/index.js';
import { api } from '../../platform/api.js';
import { toast } from '../../platform/toast.js';
import { DetailSection } from '../../ui/DetailSection.js';
import { Button } from '../../ui/ui.js';
import { DriveConnect } from '../files/DriveConnect.js';
import { errorText, kindLabel, refreshDrives, useMyDrives } from '../files/drives.js';

/**
 * ADR 0363: own connections to external storage services. Werft opens linked files with these accounts – only for
 * this person, never for anyone else. Removing a connection leaves the links in the projects in place.
 */
export function DriveConnections() {
  const q = useMyDrives();
  const d = q.data;
  if (!d || (!d.services.length && !d.accounts.length)) return null;
  async function remove(id: string, name: string) {
    try {
      await api.post(`/api/me/drives/accounts/${id}/remove`, {});
      refreshDrives();
      toast(t('drives.removed', { name }));
    } catch (x) {
      toast(errorText(x), { kind: 'error' });
    }
  }
  const connected = new Set(d.accounts.map((a) => a.serviceId));
  return (
    <DetailSection id="profile-drives" title={t('drives.profileTitle')} icon={Cloud}>
      <p className="text-sm text-zinc-500">{t('drives.profileIntro')}</p>
      <ul className="space-y-2" data-drive-connections="">
        {d.accounts.map((a) => {
          const s = d.services.find((x) => x.id === a.serviceId);
          return (
            <li key={a.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-zinc-200 px-3 py-2 dark:border-zinc-700" data-drive-connection={a.state}>
              <span className="min-w-0 flex-1 text-sm">
                <span className="font-medium">{s?.name ?? a.label}</span> <span className="text-zinc-500">{s ? `(${kindLabel(s.kind)})` : ''}</span>
                <span className="block text-xs text-zinc-500">
                  {a.account}
                  {a.lastUsedAt ? ` · ${t('drives.lastUsed', { when: formatWhen(a.lastUsedAt) })}` : ''}
                </span>
                {a.state !== 'ok' && <span className="block text-xs font-medium text-red-700 dark:text-red-400">{a.error ?? t('drives.reauth')}</span>}
              </span>
              {a.state !== 'ok' && s && <DriveConnect service={s} reconnect />}
              <Button variant="ghost" onClick={() => void remove(a.id, s?.name ?? a.label)}>
                {t('drives.disconnect')}
              </Button>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap gap-2">
        {d.services
          .filter((s) => !connected.has(s.id))
          .map((s) => (
            <DriveConnect key={s.id} service={s} />
          ))}
      </div>
    </DetailSection>
  );
}
