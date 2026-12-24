import '../../i18n/deLazy.js';
import { useQuery } from '@tanstack/react-query';
import type { ProjectEventDto, TaskDto } from '@werft/contracts';
import { CalendarClock } from 'lucide-react';
import { useState } from 'react';
import { t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { upsertTask } from '../../platform/realtime.js';
import { useRights } from '../../platform/rights.js';
import { toast } from '../../platform/toast.js';
import { Button } from '../../ui/ui.js';

/**
 * ADR 0114: Fälligkeit an einen Termin gebunden – sichtbar als kleines Etikett im Arbeitsstand („3 Tage vor „Workshop“ –
 * wandert mit dem Termin“), mit „Bindung lösen“. Den Termintitel zeigt nur, wer den Termin sieht.
 */
export function BindingNote({ task }: { task: TaskDto }) {
  const b = task.binding;
  const rights = useRights();
  const [busy, setBusy] = useState(false);
  const ev = useQuery({ queryKey: ['p', task.projectId, 'event', b?.eventId], queryFn: () => api.get<ProjectEventDto>(`/api/events/${b!.eventId}`), enabled: !!b, retry: false, staleTime: 60_000 });
  if (!b) return null;
  const n = Math.abs(b.offset);
  const title = ev.data?.title;
  const text =
    b.offset === 0 && title
      ? t('binding.on', { event: title })
      : t(title ? 'binding.label' : 'binding.labelHidden', { n, unit: t(b.unit === 'workdays' ? 'binding.workdays' : 'binding.days'), dir: t(b.offset < 0 ? 'binding.before' : 'binding.after'), event: title ?? '' });
  async function release() {
    setBusy(true);
    try {
      upsertTask(task.projectId, await api.put<TaskDto>(`/api/tasks/${task.id}/binding`, { opId: newOpId(), expectedVersion: task.version, eventId: null }));
      toast(t('binding.releasedDone'));
    } catch (e) {
      toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <p className="flex flex-wrap items-center gap-2 px-1 text-xs text-sky-800 dark:text-sky-300" data-task-binding={b.eventId}>
      <CalendarClock className="size-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">{text}</span>
      {rights.edit && (
        <Button variant="ghost" busy={busy} onClick={() => void release()} data-binding-release="">
          {t('binding.release')}
        </Button>
      )}
    </p>
  );
}
