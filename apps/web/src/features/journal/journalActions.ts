import { drafts } from '../../platform/drafts.js';
import { outbox } from '../../platform/sync.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { t } from '../../i18n/index.js';

export const journalKey = (pid: string) => ['p', pid, 'journal'] as const;
const reload = (pid: string) => {
  void queryClient.invalidateQueries({ queryKey: journalKey(pid) });
  void queryClient.invalidateQueries({ queryKey: ['p', pid, 'links'] });
};
outbox.register('journal.save', {
  done: (e) => { reload(e.projectId); const key = e.meta?.draftKey; if (typeof key === 'string') for (const part of ['id','title','body','kind','day','area']) drafts.clear(`${key}:${part}`); },
  fail: (e, err) => {
    reload(e.projectId);
    // Der vollständige Entwurf bleibt bis zur erfolgreichen Bestätigung erhalten.
    toast(t('sync.failed', { message: err instanceof Error ? err.message : t('task.failed') }), { kind: 'error' });
  },
});
