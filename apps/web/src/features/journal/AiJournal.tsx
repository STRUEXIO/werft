import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import type { AiJournalDto, AiJournalMode } from '@werft/contracts';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { toast } from '../../platform/toast.js';
import { t, type MessageKey } from '../../i18n/index.js';
import { Button, Field, Select } from '../../ui/ui.js';
import { Sheet } from '../../ui/Sheet.js';

const MODES: AiJournalMode[] = ['off', 'daily', 'weekly'];
const keyOf = (pid: string) => ['ai-journal', pid] as const;

/** ADR 0326: marks entries written by the AI journal */
export const AiJournalMark = () => (
  <span className="inline-flex items-center gap-1 rounded-full bg-violet-50 px-2 py-1 text-xs font-medium text-violet-700 dark:bg-violet-950 dark:text-violet-200" title={t('aiJournal.markHint')} data-ai-journal-mark="">
    <Sparkles className="size-3" aria-hidden />
    {t('aiJournal.mark')}
  </span>
);
export const AiAvatar = () => (
  <span className="grid size-6 place-items-center rounded-full bg-violet-100 text-violet-700 dark:bg-violet-900 dark:text-violet-200" aria-hidden>
    <Sparkles className="size-3.5" />
  </span>
);

/** ADR 0326: the project lead switches the AI journal on (daily or weekly) and can summarise right away */
export function AiJournalButton({ projectId, onWritten }: { projectId: string; onWritten: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: keyOf(projectId), queryFn: () => api.get<AiJournalDto>(`/api/projects/${projectId}/ai/journal`), staleTime: 60_000 });
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<'' | 'mode' | 'day' | 'week'>('');
  const d = q.data;
  if (!d?.allowed || !d.canManage) return null;
  const fail = (x: unknown) => toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
  async function setMode(mode: AiJournalMode, events = !!d?.events) {
    setBusy('mode');
    try {
      qc.setQueryData(keyOf(projectId), await api.put<AiJournalDto>(`/api/projects/${projectId}/ai/journal`, { opId: newOpId(), mode, events }));
    } catch (x) {
      fail(x);
    } finally {
      setBusy('');
    }
  }
  async function run(period: 'day' | 'week') {
    setBusy(period);
    try {
      const r = await api.post<{ written: boolean }>(`/api/projects/${projectId}/ai/journal/run`, { opId: newOpId(), period });
      toast(t(r.written ? 'aiJournal.written' : 'aiJournal.nothing'));
      if (r.written) {
        onWritten();
        setOpen(false);
      }
    } catch (x) {
      fail(x);
    } finally {
      setBusy('');
    }
  }
  return (
    <>
      <Button onClick={() => setOpen(true)} data-ai-journal-open="">
        <Sparkles className="size-4" aria-hidden />
        {d.mode === 'off' ? t(d.events ? 'aiJournal.button.events' : 'aiJournal.button') : t(`aiJournal.button.${d.mode}` as MessageKey)}
      </Button>
      {open && (
        <Sheet open onClose={() => setOpen(false)} title={t('aiJournal.title')}>
          <div className="space-y-4" data-ai-journal="">
            <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('aiJournal.intro')}</p>
            <Field label={t('aiJournal.mode')}>
              <Select value={d.mode} disabled={!!busy} onChange={(e) => void setMode(e.target.value as AiJournalMode)} data-ai-journal-mode="">
                {MODES.map((m) => (
                  <option key={m} value={m}>
                    {t(`aiJournal.mode.${m}` as MessageKey)}
                  </option>
                ))}
              </Select>
            </Field>
            <p className="text-xs text-zinc-500">{t(`aiJournal.modeHint.${d.mode}` as MessageKey)}</p>
            {/* ADR 0328: an entry right away for decisions and reached milestones */}
            <label className="flex items-start gap-2 rounded-xl border border-zinc-200 p-4 text-sm dark:border-zinc-700">
              <input type="checkbox" className="mt-1" disabled={!!busy} checked={d.events} onChange={(e) => void setMode(d.mode, e.target.checked)} data-ai-journal-events="" />
              <span>
                <span className="block font-medium">{t('aiJournal.events')}</span>
                <span className="block text-xs text-zinc-500">{t('aiJournal.eventsHint')}</span>
              </span>
            </label>
            <div className="space-y-2 rounded-xl border border-zinc-200 p-4 dark:border-zinc-700">
              <h3 className="text-sm font-semibold">{t('aiJournal.now')}</h3>
              <p className="text-xs text-zinc-500">{t('aiJournal.nowHint')}</p>
              <div className="flex flex-wrap gap-2">
                <Button busy={busy === 'day'} disabled={!!busy} onClick={() => void run('day')} data-ai-journal-run="day">
                  {t('aiJournal.now.day')}
                </Button>
                <Button busy={busy === 'week'} disabled={!!busy} onClick={() => void run('week')} data-ai-journal-run="week">
                  {t('aiJournal.now.week')}
                </Button>
              </div>
            </div>
            <p className="text-xs text-zinc-500">{t('aiJournal.privacy')}</p>
          </div>
        </Sheet>
      )}
    </>
  );
}
