import { useState } from 'react';
import { newOpId } from '../../platform/api.js';
import { outbox } from '../../platform/sync.js';
import { useOutboxEntries } from '../../platform/outbox.js';
import { queryClient, keys } from '../../platform/queries.js';
import { Notice } from '../../ui/ui.js';
import { t } from '../../i18n/index.js';
/** Gemeinsam für Personenaktionen; Fehler behalten die Eingaben, Nachladen aktualisiert die Konfliktbasis. */
export function useUserAction(userId: string) {
 const [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [error, setError] = useState(false);
 const base = '/api/admin/users/' + encodeURIComponent(userId);
 const pending = useOutboxEntries(outbox, 'settings').some(e => e.url === base || e.url.startsWith(base + '/'));
 async function run(path: string, method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', body: Record<string, unknown>, success = t('admin.saved')) {
   if (busy || pending) return false;
   setBusy(true); setMessage('');
   try { const opId = newOpId(); await outbox.enqueue({ opId, kind: 'settings.save', projectId: 'settings', method, url: base + path, body: { ...body, opId } }); setError(false); setMessage(success); return true; }
   catch (e) { setError(true); setMessage((e as Error).message); return false; }
   finally { setBusy(false); void queryClient.invalidateQueries({ queryKey: ['admin'] }); void queryClient.invalidateQueries({ queryKey: keys.me }); }
 }
 return { run, busy: busy || pending, feedback: message ? <Notice kind={error ? 'error' : 'success'}>{message}</Notice> : null };
}
