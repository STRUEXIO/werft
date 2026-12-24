import '../../i18n/deLazy.js';
import { useState } from 'react';
import { Sparkles } from 'lucide-react';
import type { AiFileDto, FileDto, ImportTasksResult } from '@werft/contracts';
import { formatDue, t } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { useRights } from '../../platform/rights.js';
import { toast } from '../../platform/toast.js';
import { queryClient } from '../../platform/queries.js';
import { Button, Input } from '../../ui/ui.js';
import { noteInJournal } from './aiJournalNote.js';
import { useAiStatus } from './useAi.js';

const fail = (x: unknown) => toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });

/**
 * ADR 0329: „Dateien verstehen“ – under the preview: summary, tasks from the document, or a question. Tasks are created
 * through the normal import and linked to the file; summaries can become a note. Both can be noted in the AI journal.
 */
export function AiFilePanel({ file }: { file: FileDto }) {
  const rights = useRights();
  const ai = useAiStatus(file.projectId, !rights.guest);
  const [busy, setBusy] = useState<'' | AiFileDto['mode'] | 'create' | 'note'>('');
  const [r, setR] = useState<AiFileDto | null>(null);
  const [question, setQuestion] = useState('');
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [noted, setNoted] = useState(false);
  if (!ai.data?.enabled || file.link) return null;
  async function run(mode: AiFileDto['mode']) {
    setBusy(mode);
    try {
      const x = await api.post<AiFileDto>(`/api/files/${file.id}/ai`, { mode, ...(mode === 'ask' ? { question } : {}) });
      setR(x);
      setNoted(false);
      setPicked(new Set(x.tasks.map((_, i) => i)));
    } catch (e) {
      fail(e);
    } finally {
      setBusy('');
    }
  }
  async function createTasks() {
    if (!r) return;
    const chosen = r.tasks.filter((_, i) => picked.has(i));
    if (!chosen.length) return;
    setBusy('create');
    try {
      const res = await api.post<ImportTasksResult>(`/api/projects/${file.projectId}/tasks/import`, {
        opId: newOpId(),
        source: 'text',
        memberMap: {},
        plan: { columns: [{ key: 'c', title: 'Offen' }], labels: [], members: [], tasks: chosen.map((x, i) => ({ key: `k${i}`, columnKey: 'c', title: x.title, description: x.note ?? '', dueDate: x.due, memberKeys: [] })) },
      });
      for (const task of res.items) await api.put(`/api/projects/${file.projectId}/links`, { opId: newOpId(), from: { kind: 'file', id: file.id }, to: { kind: 'task', id: task.id }, on: true }).catch(() => null);
      toast(t('ai.created', { n: res.items.length }), { kind: 'success' });
      void queryClient.invalidateQueries({ queryKey: ['p', file.projectId] });
      if (ai.data?.journal) void noteInJournal(file.projectId, r.resultId, { tasks: res.items.length });
      setR(null);
    } catch (e) {
      fail(e);
    } finally {
      setBusy('');
    }
  }
  async function saveNote() {
    if (!r) return;
    setBusy('note');
    try {
      const id = newUuid();
      await api.post(`/api/projects/${file.projectId}/pages`, { opId: newOpId(), id, title: t('aiFile.noteTitle', { name: file.name }), text: r.text });
      await api.put(`/api/projects/${file.projectId}/links`, { opId: newOpId(), from: { kind: 'file', id: file.id }, to: { kind: 'page', id }, on: true }).catch(() => null);
      toast(t('aiFile.noteSaved'), { kind: 'success' });
      if (ai.data?.journal && !noted) setNoted(await noteInJournal(file.projectId, r.resultId));
    } catch (e) {
      fail(e);
    } finally {
      setBusy('');
    }
  }
  return (
    <section className="mt-3 space-y-3 rounded-xl border border-violet-200 bg-violet-50/50 p-3 sm:p-4 dark:border-violet-900 dark:bg-violet-950/20" aria-label={t('aiFile.title')} data-ai-file="">
      <h3 className="flex items-center gap-2 text-sm font-semibold"><Sparkles className="size-4 text-violet-600" aria-hidden />{t('aiFile.title')}</h3>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" busy={busy === 'summary'} disabled={!!busy} onClick={() => void run('summary')} data-ai-file-run="summary">{t('aiFile.summary')}</Button>
        {rights.edit && <Button variant="secondary" busy={busy === 'tasks'} disabled={!!busy} onClick={() => void run('tasks')} data-ai-file-run="tasks">{t('aiFile.tasks')}</Button>}
      </div>
      <form className="flex gap-2" onSubmit={(e) => (e.preventDefault(), question.trim().length >= 3 && void run('ask'))}>
        <Input value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={1000} placeholder={t('aiFile.askPlaceholder')} aria-label={t('aiFile.ask')} className="min-w-0 flex-1" />
        <Button type="submit" variant="secondary" busy={busy === 'ask'} disabled={!!busy || question.trim().length < 3} data-ai-file-run="ask">{t('aiFile.ask')}</Button>
      </form>
      {r && (
        <div className="space-y-3 rounded-lg bg-white p-3 text-sm dark:bg-zinc-950" data-ai-file-result={r.mode}>
          {r.truncated && <p className="text-xs text-amber-700 dark:text-amber-300">{t('aiFile.truncated')}</p>}
          {r.mode !== 'tasks' ? (
            <div className="whitespace-pre-line leading-relaxed">{r.text}</div>
          ) : (
            <ul className="space-y-1">
              {r.tasks.map((x, i) => (
                <li key={i}>
                  <label className="flex items-start gap-2">
                    <input type="checkbox" className="mt-1" checked={picked.has(i)} onChange={(e) => setPicked((p) => { const n = new Set(p); if (e.target.checked) n.add(i); else n.delete(i); return n; })} />
                    <span><span className="font-medium">{x.title}</span>{x.due && <span className="text-zinc-500"> · {formatDue(x.due)}</span>}{x.note && <span className="block text-xs text-zinc-500">{x.note}</span>}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {r.mode === 'tasks' && <Button variant="primary" busy={busy === 'create'} disabled={!picked.size} onClick={() => void createTasks()} data-ai-file-create="">{t('aiFile.create', { n: picked.size })}</Button>}
            {r.mode === 'summary' && rights.edit && <Button variant="secondary" busy={busy === 'note'} onClick={() => void saveNote()} data-ai-file-note="">{t('aiFile.saveNote')}</Button>}
            {r.mode === 'summary' && ai.data.journal && !noted && <Button variant="ghost" onClick={() => void noteInJournal(file.projectId, r.resultId).then(setNoted)} data-ai-file-journal="">{t('aiNote.toJournal')}</Button>}
            <span className="text-xs text-zinc-500">{t('aiNote.via', { host: r.host, model: r.model })}</span>
          </div>
          {r.mode === 'tasks' && ai.data.journal && <p className="text-xs text-zinc-500">{t('aiFile.willNote')}</p>}
        </div>
      )}
    </section>
  );
}
