import '../../i18n/deLazy.js';
import { useState } from 'react';
import { Copy, Sparkles } from 'lucide-react';
import type { AiStatusDto, AiSummaryDto, AiTasksDto, ImportTasksResult, ProjectDto } from '@werft/contracts';
import { AiExtract } from './AiExtract.js';
import { AiReportDraft } from './AiReportDraft.js';
import { t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { copyText } from '../../platform/clipboard.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Notice } from '../../ui/ui.js';
import { ViewSwitch } from '../../ui/Tool.js';
import { modelOf } from './aiModel.js';

const fail = (x: unknown) => toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });

/** F15 (ADR 0294): AI assistant of a project – summary and task suggestions, with the endpoint named before sending */
export function AiSheet({ projectId, status, canCreate, project, onClose }: { projectId: string; status: AiStatusDto; canCreate: boolean; project: Pick<ProjectDto, 'version' | 'role'> | null; onClose: () => void }) {
  const [view, setView] = useState<'summary' | 'report' | 'tasks' | 'extract'>('summary');
  const [summary, setSummary] = useState<AiSummaryDto | null>(null);
  const [goal, setGoal] = useState('');
  const [ideas, setIdeas] = useState<AiTasksDto | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  async function summarize() {
    setBusy(true);
    try {
      setSummary(await api.post<AiSummaryDto>(`/api/projects/${projectId}/ai/summary`, {}));
    } catch (x) {
      fail(x);
    } finally {
      setBusy(false);
    }
  }
  async function suggest() {
    setBusy(true);
    try {
      const r = await api.post<AiTasksDto>(`/api/projects/${projectId}/ai/tasks`, { goal: goal.trim() });
      setIdeas(r);
      setPicked(new Set(r.tasks.map((_, i) => i)));
    } catch (x) {
      fail(x);
    } finally {
      setBusy(false);
    }
  }
  async function create() {
    if (!ideas) return;
    const chosen = ideas.tasks.filter((_, i) => picked.has(i));
    if (!chosen.length) return;
    setBusy(true);
    try {
      const r = await api.post<ImportTasksResult>(`/api/projects/${projectId}/tasks/import`, {
        opId: newOpId(),
        source: 'text',
        plan: { columns: [{ key: 'c', title: 'Offen' }], labels: [], members: [], tasks: chosen.map((x, i) => ({ key: `k${i}`, columnKey: 'c', title: x.title, description: x.note ?? '' })) },
      });
      toast(t('ai.created', { n: r.items.length }), { kind: 'success' });
      setIdeas(null);
      setGoal('');
      void queryClient.invalidateQueries({ queryKey: ['p', projectId] });
    } catch (x) {
      fail(x);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet open onClose={onClose} title={t('ai.title')} wide tinted>
      <div className="space-y-4" data-ai-sheet="">
        {view !== 'extract' && <Notice kind="info"><span data-ai-host="">{t('ai.notice', { host: status.host ?? '', model: modelOf(status, view === 'summary' ? 'reading' : 'planning') })}</span></Notice>}
        <ViewSwitch label={t('ai.title')} value={view} onChange={setView} items={[{ id: 'summary' as const, label: t('ai.summary') }, { id: 'report' as const, label: t('aiReport.tab') }, ...(canCreate ? [{ id: 'tasks' as const, label: t('ai.tasks') }, { id: 'extract' as const, label: t('aiExtract.tab') }] : [])]} />
        {view === 'extract' ? (
          <AiExtract projectId={projectId} host={status.host ?? ''} />
        ) : view === 'report' ? (
          <div className="sheet-surface"><AiReportDraft projectId={projectId} project={project} /></div>
        ) : view === 'summary' ? (
          <div className="sheet-surface space-y-3">
            <p className="text-sm text-zinc-500">{t('ai.summaryIntro')}</p>
            <Button variant="primary" busy={busy} onClick={() => void summarize()} data-ai-summarize=""><Sparkles className="size-4" aria-hidden />{t(summary ? 'ai.again' : 'ai.summarize')}</Button>
            {summary && (
              <div className="space-y-2" data-ai-summary="">
                <div className="whitespace-pre-wrap rounded-lg bg-zinc-50 p-3 text-sm dark:bg-zinc-900">{summary.text}</div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500">
                  <span>{t('ai.madeBy', { model: summary.model })}</span>
                  <Button variant="ghost" onClick={() => void copyText(summary.text).then((ok) => ok && toast(t('tokens.copied')))}><Copy className="size-4" aria-hidden />{t('ai.copy')}</Button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="sheet-surface space-y-3">
            <label className="block text-sm font-medium" htmlFor="ai-goal">{t('ai.goal')}</label>
            <textarea id="ai-goal" value={goal} onChange={(e) => setGoal(e.target.value)} rows={4} maxLength={4000} className="w-full rounded-lg border border-zinc-300 bg-white p-2 text-sm dark:border-zinc-700 dark:bg-zinc-900" placeholder={t('ai.goalPlaceholder')} data-ai-goal="" />
            <Button variant="primary" busy={busy} disabled={goal.trim().length < 10} onClick={() => void suggest()} data-ai-suggest=""><Sparkles className="size-4" aria-hidden />{t('ai.suggest')}</Button>
            {ideas && (
              <div className="space-y-2" data-ai-ideas="">
                <ul className="space-y-1">
                  {ideas.tasks.map((x, i) => (
                    <li key={i}>
                      <label className="flex min-h-11 items-start gap-2 text-sm">
                        <input type="checkbox" className="mt-1 size-4" checked={picked.has(i)} onChange={(e) => { const n = new Set(picked); if (e.target.checked) n.add(i); else n.delete(i); setPicked(n); }} />
                        <span><span className="block font-medium">{x.title}</span>{x.note && <span className="block text-xs text-zinc-500">{x.note}</span>}</span>
                      </label>
                    </li>
                  ))}
                </ul>
                <p className="text-xs text-zinc-500">{t('ai.check')}</p>
                <Button variant="primary" busy={busy} disabled={!picked.size} onClick={() => void create()} data-ai-create="">{t('ai.create', { n: picked.size })}</Button>
              </div>
            )}
          </div>
        )}
      </div>
    </Sheet>
  );
}
