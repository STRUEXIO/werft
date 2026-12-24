import '../../i18n/deLazy.js';
import { useState } from 'react';
import { Sparkles } from 'lucide-react';
import type { AiExtractDto, ImportTasksResult, IntakeTasksResult } from '@werft/contracts';
import { formatDue, t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { safeListHandled } from '../../platform/derive.js';
import { Button, Notice } from '../../ui/ui.js';

const fail = (x: unknown) => toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });

/** ADR 0309: tasks from any text (mail, notes, minutes) – a preview; only what the person ticks is created */
export function AiExtract({ projectId, host, initial, linkTo, intakeId, onDone }: {
  projectId: string;
  host: string;
  initial?: string;
  /** 0.307: created tasks are linked to this note */
  linkTo?: { kind: 'page'; id: string };
  /** ADR 0315: suggestions from this intake item (the server reads its incoming messages); tasks land in its area */
  intakeId?: string;
  onDone?: () => void;
}) {
  const [text, setText] = useState(initial ?? '');
  const [found, setFound] = useState<AiExtractDto | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [people, setPeople] = useState(true);
  const [busy, setBusy] = useState(false);
  async function read() {
    setBusy(true);
    try {
      const r = intakeId ? await api.post<AiExtractDto>(`/api/intake/${intakeId}/ai/extract`, {}) : await api.post<AiExtractDto>(`/api/projects/${projectId}/ai/extract`, { text: text.trim() });
      setFound(r);
      // ADR 0369: what the project already has stays unticked – it can still be picked on purpose
      setPicked(new Set(r.tasks.flatMap((x, i) => (x.existing ? [] : [i]))));
    } catch (x) {
      fail(x);
    } finally {
      setBusy(false);
    }
  }
  // ADR 0369 (0.371.3): never start on its own – every AI call costs; the person starts it with the button
  /** ADR 0315: from an intake item – one operation like „Aufgabe anlegen“ (its area, linked, history, audience check) */
  async function createFromIntake(chosen: AiExtractDto['tasks'], safeList = false, allowWider = false): Promise<void> {
    setBusy(true);
    try {
      const r = await api.post<IntakeTasksResult>(`/api/intake/${intakeId}/tasks/batch`, {
        opId: newOpId(),
        tasks: chosen.map((x) => ({ title: x.title, description: x.note, dueDate: x.due, ...(people && x.assigneeId ? { assigneeIds: [x.assigneeId] } : {}) })),
        ...(safeList ? { safeList } : {}),
        ...(allowWider ? { allowWider } : {}),
      });
      toast(r.unassigned ? t('aiExtract.someUnassigned', { n: r.items.length, m: r.unassigned }) : t('ai.created', { n: r.items.length }), { kind: r.unassigned ? 'info' : 'success' });
      setFound(null);
      void queryClient.invalidateQueries({ queryKey: ['p', projectId] });
      onDone?.();
    } catch (x) {
      if (x instanceof ApiError && x.code === 'wider_audience') {
        if (window.confirm(`${x.message}\n\n${t('aiExtract.widerConfirm')}`)) return createFromIntake(chosen, safeList, true);
      } else if (!safeListHandled(x, () => void createFromIntake(chosen, true, allowWider))) fail(x);
    } finally {
      setBusy(false);
    }
  }
  async function create() {
    if (!found) return;
    const chosen = found.tasks.filter((_, i) => picked.has(i));
    if (!chosen.length) return;
    if (intakeId) return createFromIntake(chosen);
    const ids = people ? [...new Set(chosen.map((x) => x.assigneeId).filter((x): x is string => !!x))] : [];
    setBusy(true);
    try {
      const r = await api.post<ImportTasksResult>(`/api/projects/${projectId}/tasks/import`, {
        opId: newOpId(),
        source: 'ai',
        memberMap: Object.fromEntries(ids.map((id) => [id, id])),
        plan: {
          columns: [{ key: 'c', title: 'Offen' }],
          labels: [],
          members: ids.map((id) => ({ key: id, name: found.tasks.find((x) => x.assigneeId === id)?.assigneeName ?? id })),
          tasks: chosen.map((x, i) => ({ key: `k${i}`, columnKey: 'c', title: x.title, description: x.note ?? '', dueDate: x.due, memberKeys: people && x.assigneeId ? [x.assigneeId] : [] })),
        },
      });
      let unlinked = 0;
      if (linkTo) {
        for (const task of r.items) {
          await api.put(`/api/projects/${projectId}/links`, { opId: newOpId(), from: linkTo, to: { kind: 'task', id: task.id }, on: true }).catch(() => (unlinked += 1));
        }
      }
      toast(unlinked ? t('aiExtract.someUnlinked', { n: r.items.length, m: unlinked }) : t('ai.created', { n: r.items.length }), { kind: unlinked ? 'info' : 'success' });
      setFound(null);
      setText('');
      void queryClient.invalidateQueries({ queryKey: ['p', projectId] });
      onDone?.();
    } catch (x) {
      fail(x);
    } finally {
      setBusy(false);
    }
  }
  const anyPerson = !!found?.tasks.some((x) => x.assigneeId);
  return (
    <div className="sheet-surface space-y-3" data-ai-extract="">
      <Notice kind="info"><span data-ai-host="">{t(intakeId ? 'aiExtract.introIntake' : 'aiExtract.intro', { host })}</span></Notice>
      {!intakeId && (
        <>
          <label className="block text-sm font-medium" htmlFor="ai-extract-text">{t('aiExtract.label')}</label>
          <textarea id="ai-extract-text" value={text} onChange={(e) => setText(e.target.value)} rows={8} maxLength={75_000} className="w-full rounded-lg border border-zinc-300 bg-white p-2 text-sm dark:border-zinc-700 dark:bg-zinc-900" placeholder={t('aiExtract.placeholder')} data-ai-extract-text="" />
        </>
      )}
      <Button variant={intakeId && found ? 'secondary' : 'primary'} busy={busy && !found} disabled={!intakeId && text.trim().length < 10} onClick={() => void read()} data-ai-extract-run=""><Sparkles className={`size-4 ${busy && !found ? 'animate-pulse' : ''}`} aria-hidden />{t(busy && !found ? 'aiExtract.reading' : intakeId && found ? 'aiTriage.again' : 'aiExtract.run')}</Button>
      {/* the AI can take a while on long texts – say that it works (the button alone only looked disabled) */}
      {busy && !found && <p className="text-sm text-zinc-600 dark:text-zinc-400" role="status" data-ai-extract-busy="">{t('aiExtract.readingHint')}</p>}
      {found && (
        <div className="space-y-2" data-ai-found="">
          <ul className="space-y-1">
            {found.tasks.map((x, i) => (
              <li key={i}>
                <label className="flex min-h-11 items-start gap-2 text-sm">
                  <input type="checkbox" className="mt-1 size-4" checked={picked.has(i)} onChange={(e) => { const n = new Set(picked); if (e.target.checked) n.add(i); else n.delete(i); setPicked(n); }} />
                  <span>
                    <span className="block font-medium">{x.title}</span>
                    {(x.due || x.assigneeName) && (
                      <span className="block text-xs text-zinc-600 dark:text-zinc-300">
                        {[x.due ? t('aiExtract.due', { day: formatDue(x.due) }) : '', x.assigneeName && people ? x.assigneeName : ''].filter(Boolean).join(' · ')}
                      </span>
                    )}
                    {x.note && <span className="block text-xs text-zinc-500">{x.note}</span>}
                    {x.existing && (
                      <span className="mt-0.5 block text-xs text-amber-800 dark:text-amber-300" data-ai-existing="">
                        {t(x.existing.done ? 'aiExtract.existingDone' : 'aiExtract.existing', { title: x.existing.title })}
                      </span>
                    )}
                  </span>
                </label>
              </li>
            ))}
          </ul>
          {anyPerson && (
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" className="size-4" checked={people} onChange={(e) => setPeople(e.target.checked)} data-ai-extract-people="" />
              {t('aiExtract.people')}
            </label>
          )}
          {found.cut && <Notice kind="info"><span data-ai-extract-cut="">{t('aiExtract.cut')}</span></Notice>}
          {found.tasks.some((x) => x.existing) && <p className="text-xs text-zinc-600 dark:text-zinc-400" data-ai-existing-hint="">{t('aiExtract.existingHint')}</p>}
          <p className="text-xs text-zinc-500">{t('ai.check')}</p>
          <Button variant="primary" busy={busy} disabled={!picked.size} onClick={() => void create()} data-ai-extract-create="">{t('ai.create', { n: picked.size })}</Button>
        </div>
      )}
    </div>
  );
}
