import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Copy, Sparkles } from 'lucide-react';
import type { AiReportDto, AiWeeklyDto, ProjectDto } from '@werft/contracts';
import { t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { copyText } from '../../platform/clipboard.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Button, Field, Select } from '../../ui/ui.js';

/** F15 (ADR 0295): AI draft of the weekly status report – people edit, copy and decide on the project status */
export function AiReportDraft({ projectId, project }: { projectId: string; project: Pick<ProjectDto, 'version' | 'role'> | null }) {
  const [draft, setDraft] = useState<AiReportDto | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const fail = (x: unknown) => toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
  const wkKey = ['p', projectId, 'ai-weekly'];
  const weekly = useQuery({ queryKey: wkKey, queryFn: () => api.get<AiWeeklyDto>(`/api/projects/${projectId}/ai/weekly`) });
  async function setWeekly(v: string) {
    try {
      queryClient.setQueryData(wkKey, await api.put<AiWeeklyDto>(`/api/projects/${projectId}/ai/weekly`, { weekday: v ? Number(v) : null }));
      toast(t(v ? 'aiReport.weeklyOn' : 'aiReport.weeklyOff'));
    } catch (x) {
      fail(x);
    }
  }
  async function make() {
    setBusy(true);
    try {
      const r = await api.post<AiReportDto>(`/api/projects/${projectId}/ai/report`, {});
      setDraft(r);
      setText(r.text);
    } catch (x) {
      fail(x);
    } finally {
      setBusy(false);
    }
  }
  async function adopt() {
    if (!draft?.health || !project) return;
    setBusy(true);
    try {
      await api.patch(`/api/projects/${projectId}`, { opId: newOpId(), expectedVersion: project.version, patch: { health: { kind: draft.health, note: draft.note } } });
      toast(t('aiReport.adopted'), { kind: 'success' });
      void queryClient.invalidateQueries({ queryKey: ['p', projectId] });
    } catch (x) {
      fail(x);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-3" data-ai-report="">
      <p className="text-sm text-zinc-500">{t('aiReport.intro')}</p>
      <Button variant="primary" busy={busy} onClick={() => void make()} data-ai-report-make=""><Sparkles className="size-4" aria-hidden />{t(draft ? 'aiReport.again' : 'aiReport.make')}</Button>
      {draft && (
        <div className="space-y-2" data-ai-report-draft="">
          {draft.health && (
            <p className="text-sm" data-ai-report-health={draft.health}>
              {t('aiReport.suggested', { health: t(`health.${draft.health}` as MessageKey) })}
              {draft.note && <span className="text-zinc-500"> – {draft.note}</span>}
            </p>
          )}
          <label className="sr-only" htmlFor="ai-report-text">{t('aiReport.text')}</label>
          <textarea id="ai-report-text" value={text} onChange={(e) => setText(e.target.value)} rows={14} className="w-full rounded-lg border border-zinc-300 bg-white p-2 text-sm dark:border-zinc-700 dark:bg-zinc-900" data-ai-report-text="" />
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => void copyText(text).then((ok) => ok && toast(t('tokens.copied')))}><Copy className="size-4" aria-hidden />{t('aiReport.copy')}</Button>
            {project?.role === 'lead' && draft.health && <Button busy={busy} onClick={() => void adopt()} data-ai-report-adopt="">{t('aiReport.adopt')}</Button>}
          </div>
          <p className="text-xs text-zinc-500">{t('ai.madeBy', { model: draft.model })}</p>
        </div>
      )}
      {weekly.data?.mail && (
        <Field label={t('aiReport.weekly')} hint={t('aiReport.weeklyHint')}>
          <Select value={weekly.data.weekday ? String(weekly.data.weekday) : ''} onChange={(e) => void setWeekly(e.target.value)} data-ai-weekly="">
            <option value="">{t('aiReport.weeklyNone')}</option>
            {[1, 2, 3, 4, 5].map((d) => <option key={d} value={d}>{t(`avail.day.${['mon', 'tue', 'wed', 'thu', 'fri'][d - 1]}` as MessageKey)}</option>)}
          </Select>
        </Field>
      )}
    </div>
  );
}
