import { queryClient,keys } from '../../platform/queries.js';
import { outbox } from '../../platform/sync.js';
import { toast } from '../../platform/toast.js';
import { t } from '../../i18n/index.js';

// Only acknowledgement handlers belong in startup; folder interaction stays in the lazy file tool.
for (const kind of ['file','folder'] as const) outbox.register(`folderMove.${kind}`, {
  done: entry => { void queryClient.invalidateQueries({queryKey:keys.project(entry.projectId)}); },
  fail: (entry,error) => {
    void queryClient.invalidateQueries({queryKey:keys.project(entry.projectId)});
    toast(error instanceof Error?error.message:t('error.generic'),{kind:'error'});
  },
});
