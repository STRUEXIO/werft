import type { AiJournalNoteDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api } from '../../platform/api.js';
import { toast } from '../../platform/toast.js';

/**
 * ADR 0329: a result was taken over – note it in the AI journal when the project keeps one. The server builds the
 * entry from its own stored result; nothing happens when the journal is off or not everyone may see it.
 */
export async function noteInJournal(projectId: string, resultId: string, extra: { tasks?: number } = {}, quiet = false) {
  try {
    const r = await api.post<AiJournalNoteDto>(`/api/projects/${projectId}/ai/results/${resultId}/journal`, extra);
    if (r.written && !quiet) toast(t('aiNote.written'));
    return r.written;
  } catch {
    return false;
  }
}
