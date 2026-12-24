import '../../i18n/deLazy.js';
import { useState } from 'react';
import { Sparkles } from 'lucide-react';
import { EVENT_AGENDA_MAX, type AiAgendaDto, type EventAgendaItem, type ProjectEventDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, ApiError, newUuid } from '../../platform/api.js';
import { toast } from '../../platform/toast.js';
import { Button } from '../../ui/ui.js';
import { useAiStatus } from './useAi.js';

/** Times for the proposed points: from the event's start, one after the other (only when the event has a time) */
export function agendaTimes(start: string | null, minutes: (number | null)[]): (string | null)[] {
  if (!start) return minutes.map(() => null);
  let [h, m] = start.split(':').map(Number) as [number, number];
  return minutes.map((n) => {
    if (h >= 24) return null;
    const at = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    const total = h * 60 + m + (n ?? 15);
    h = Math.floor(total / 60);
    m = total % 60;
    return at;
  });
}

/** ADR 0329: “Agenda with AI” – proposed points from what is open in the project; the person picks and adds them */
export function AiAgenda({ event: e, onApply }: { event: ProjectEventDto; onApply: (items: EventAgendaItem[]) => Promise<boolean> }) {
  const ai = useAiStatus(e.projectId, true);
  const [busy, setBusy] = useState(false);
  const [r, setR] = useState<AiAgendaDto | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  if (!ai.data?.enabled) return null;
  async function run() {
    setBusy(true);
    try {
      const x = await api.post<AiAgendaDto>(`/api/projects/${e.projectId}/ai/agenda`, { eventId: e.id });
      setR(x);
      setPicked(new Set(x.items.map((_, i) => i)));
    } catch (err) {
      toast(err instanceof ApiError ? err.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  async function apply() {
    if (!r) return;
    const chosen = r.items.filter((_, i) => picked.has(i)).slice(0, Math.max(0, EVENT_AGENDA_MAX - e.agenda.length));
    const times = agendaTimes(e.agenda.length || e.allDay ? null : e.startTime, chosen.map((x) => x.minutes));
    if (await onApply(chosen.map((x, i) => ({ id: newUuid(), time: times[i] ?? null, title: x.title })))) setR(null);
  }
  if (!r)
    return (
      <Button variant="secondary" busy={busy} onClick={() => void run()} data-ai-agenda-run="">
        <Sparkles className="size-4" aria-hidden /> {t('aiAgenda.run')}
      </Button>
    );
  return (
    <div className="space-y-2 rounded-xl border border-violet-200 bg-violet-50/60 p-3 dark:border-violet-900 dark:bg-violet-950/30" data-ai-agenda="">
      <p className="text-xs font-semibold tracking-wide text-violet-700 uppercase dark:text-violet-300">{t('aiAgenda.title')}</p>
      <ol className="space-y-1 text-sm">
        {r.items.map((x, i) => (
          <li key={i}>
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={picked.has(i)} onChange={(ev) => setPicked((p) => { const n = new Set(p); if (ev.target.checked) n.add(i); else n.delete(i); return n; })} />
              <span>
                <span className="font-medium">{x.title}</span>
                {x.minutes && <span className="text-zinc-500"> · {t('aiAgenda.minutes', { n: x.minutes })}</span>}
                {(x.note || x.ref) && <span className="block text-xs text-zinc-500">{[x.note, x.ref ? t('aiAgenda.about', { title: x.ref.title }) : ''].filter(Boolean).join(' · ')}</span>}
              </span>
            </label>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" disabled={!picked.size} onClick={() => void apply()} data-ai-agenda-apply="">{t('aiAgenda.apply', { n: picked.size })}</Button>
        <Button variant="ghost" onClick={() => setR(null)}>{t('common.cancel')}</Button>
      </div>
    </div>
  );
}
