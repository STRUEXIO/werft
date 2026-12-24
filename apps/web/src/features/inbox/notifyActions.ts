import type { DigestMode, NotifyPrefsDto, PushMode, ReminderDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { newOpId } from '../../platform/api.js';
import { keys, queryClient } from '../../platform/queries.js';
import { outbox } from '../../platform/sync.js';
import { toast } from '../../platform/toast.js';

/**
 * Schreibwege für Benachrichtigungen (P23) über den Ausgangskorb: Einstellungen und Erinnerungen wirken sofort und
 * überleben Funklöcher. Bei Konflikt oder Fehler gilt der Stand des Servers.
 */
const messageOf = (err: unknown) => (err instanceof Error ? err.message : t('task.failed'));

outbox.register('notify.prefs', {
  done: (_e, r) => queryClient.setQueryData(keys.notifyPrefs, r as NotifyPrefsDto),
  fail: (_e, err) => {
    void queryClient.invalidateQueries({ queryKey: keys.notifyPrefs });
    toast(t('sync.failed', { message: messageOf(err) }), { kind: 'error' });
  },
});

outbox.register('task.reminder', {
  done: (e, r) => queryClient.setQueryData(keys.reminder(e.projectId, (e.meta as { taskId: string }).taskId), r),
  fail: (e, err) => {
    void queryClient.invalidateQueries({ queryKey: keys.reminder(e.projectId, (e.meta as { taskId: string }).taskId) });
    toast(t('sync.failed', { message: messageOf(err) }), { kind: 'error' });
  },
});

export function setNotifyPrefs(prefs: NotifyPrefsDto, patch: { digest?: DigestMode; push?: PushMode }) {
  const opId = newOpId();
  queryClient.setQueryData<NotifyPrefsDto>(keys.notifyPrefs, (old) => (old ? { ...old, ...patch } : old));
  void outbox
    .enqueue({ opId, kind: 'notify.prefs', projectId: '', method: 'PATCH', url: '/api/me/notify', body: { opId, expectedVersion: prefs.version, patch } })
    .catch(() => {});
}

export function setReminder(projectId: string, taskId: string, at: Date | null) {
  const opId = newOpId();
  const temp: ReminderDto | null = at ? { id: `tmp-${opId}`, taskId, remindAt: at.toISOString() } : null;
  queryClient.setQueryData(keys.reminder(projectId, taskId), { reminder: temp });
  void outbox
    .enqueue({ opId, kind: 'task.reminder', projectId, method: 'PUT', url: `/api/tasks/${taskId}/reminder`, body: { opId, at: at ? at.toISOString() : null }, meta: { taskId } })
    .catch(() => {});
}

export { reminderPresets } from './presets.js';
