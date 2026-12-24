import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Plus, Receipt, Wallet } from 'lucide-react';
import type { BudgetDto, TaskCostsDto, TaskDto } from '@werft/contracts';
import { t, locale } from '../../i18n/index.js';
import { api } from '../../platform/api.js';
import { rememberReturn } from '../../platform/returnPath.js';
import { useNavigate } from '@tanstack/react-router';
import { Button, Select } from '../../ui/ui.js';
import { setContentLink } from '../project/Linked.js';
import { CommitmentForm, ExpenseForm, key, money, parseEuro, reload } from './BudgetView.js';
import { api as apiClient, ApiError, newOpId } from '../../platform/api.js';
import { toast } from '../../platform/toast.js';
import { Input } from '../../ui/ui.js';

/**
 * ADR 0116 (Nachprüfung 0.111 F05): Kosten an der Aufgabe. Dieselben Positionen und Summen wie im Budget (eine Position
 * an zwei Aufgaben zählt nie doppelt – es sind die Summen der Position). Zusage/Ausgabe „für diese Aufgabe“ verknüpft
 * Position und Aufgabe in derselben Operation. Nur für Budget-Berechtigte eingebunden (Server: sonst 404).
 */
export function TaskCosts({ task }: { task: TaskDto }) {
  const pid = task.projectId;
  const navigate = useNavigate();
  const q = useQuery({ queryKey: key(pid, 'task', task.id), queryFn: () => api.get<TaskCostsDto>(`/api/tasks/${task.id}/costs`), retry: false });
  const [picking, setPicking] = useState(false);
  const [form, setForm] = useState<null | { lineId: string; mode: 'commitment' | 'expense' }>(null);
  const all = useQuery({ queryKey: key(pid, 'overview'), queryFn: () => api.get<BudgetDto>(`/api/projects/${pid}/budget`), enabled: picking });
  if (!q.data) return null;
  const lines = q.data.lines;
  const shown = new Set(lines.map((l) => l.id));
  const choices = (all.data?.lines ?? []).filter((l) => !shown.has(l.id));
  const link = (lineId: string, on: boolean) => {
    void setContentLink(pid, { kind: 'task', id: task.id }, { kind: 'budget', id: lineId }, on).then(() => reload(pid));
  };
  const openLine = (id: string) => {
    rememberReturn(pid, 'task');
    void navigate({ to: '/p/$projectId/budget', params: { projectId: pid }, search: { position: id } });
  };
  const current = form ? lines.find((l) => l.id === form.lineId) : undefined;

  // Regel R2: ohne Kosten nur eine kompakte Aktion, keine leere Rubrik
  if (!lines.length && !picking && !q.data.time)
    return (
      <div>
        <Button variant="ghost" onClick={() => setPicking(true)} data-task-costs-add="">
          <Wallet className="size-4" aria-hidden /> {t('costs.add')}
        </Button>
      </div>
    );
  return (
    <section className="space-y-2" data-task-costs="">
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        <Wallet className="size-4 text-zinc-500" aria-hidden /> {t('costs.title')}
      </h3>
      {/* 0.144: tatsächliche Arbeitszeitkosten dieser Aufgabe – getrennt von Plananteil und Summen der Position */}
      {q.data.time && (
        <p className="flex flex-wrap items-baseline gap-x-2 rounded-xl border border-zinc-200 px-3 py-2 text-sm dark:border-zinc-800" data-task-time-costs={q.data.time.cents}>
          <span className="font-medium">{t('costs.timeActual')}</span>
          <span className="tabular-nums">{money(q.data.time.cents)}</span>
          <span className="text-xs text-zinc-500">{q.data.time.minutes > 0 ? t('costs.timeActualHint', { h: (q.data.time.minutes / 60).toLocaleString(locale, { maximumFractionDigits: 2 }) }) : t('costs.timeActualHintNoHours')}</span>
        </p>
      )}
      {lines.length > 0 && (
        <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 text-sm dark:divide-zinc-800 dark:border-zinc-800">
          {lines.map((l) => {
            const mine = [...l.commitments.filter((c) => c.taskId === task.id && !c.cancelled), ...l.expenses.filter((e) => e.taskId === task.id)];
            return (
              <li key={l.id} className="space-y-1 px-3 py-2" data-task-cost-line={l.title}>
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" className="min-w-0 flex-1 truncate text-left font-medium hover:underline" onClick={() => openLine(l.id)}>
                    {l.title}
                  </button>
                  {l.tasks.length > 1 && <span className="text-xs text-zinc-500">{t('costs.shared', { n: l.tasks.length })}</span>}
                </div>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs sm:grid-cols-4" data-task-cost-sums="">
                  {(
                    [
                      ['costs.planTotal', l.sums.planCents],
                      ['budget.actual', l.sums.actualCents],
                      ['budget.open', l.sums.openCommittedCents],
                      ['budget.available', l.sums.availableCents],
                    ] as const
                  ).map(([k, v]) => (
                    <div key={k} className="min-w-0">
                      <dt className="text-zinc-500">{t(k)}</dt>
                      <dd className={`tabular-nums ${k === 'budget.available' && v < 0 ? 'text-red-700 dark:text-red-300' : ''}`}>{money(v)}</dd>
                    </div>
                  ))}
                </dl>
                {/* ADR 0139: Anteil dieser Aufgabe – getrennt von der Gesamtsumme der Position beschriftet */}
                <Share pid={pid} lineId={l.id} taskId={task.id} share={l.tasks.find((x) => x.id === task.id)?.shareCents ?? null} note={l.tasks.find((x) => x.id === task.id)?.shareNote ?? null} />
                {mine.length > 0 && <p className="text-xs text-zinc-500">{t('costs.forThis', { n: mine.length })}</p>}
                <div className="flex flex-wrap gap-1">
                  <Button variant="ghost" onClick={() => setForm({ lineId: l.id, mode: 'commitment' })} data-task-cost-commitment="">
                    <Plus className="size-4" aria-hidden /> {t('budget.addCommitment')}
                  </Button>
                  <Button variant="ghost" onClick={() => setForm({ lineId: l.id, mode: 'expense' })} data-task-cost-expense="">
                    <Receipt className="size-4" aria-hidden /> {t('budget.addExpense')}
                  </Button>
                  {l.linked && (
                    <Button variant="ghost" onClick={() => link(l.id, false)}>
                      {t('costs.unlink')}
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {current && form?.mode === 'commitment' && <CommitmentForm pid={pid} line={current} taskId={task.id} onDone={() => setForm(null)} />}
      {current && form?.mode === 'expense' && <ExpenseForm pid={pid} line={current} taskId={task.id} onDone={() => setForm(null)} />}
      {picking ? (
        <div className="flex flex-wrap items-center gap-2" data-task-costs-pick="">
          <Select
            aria-label={t('costs.pickLine')}
            value=""
            onChange={(e) => {
              if (e.target.value) link(e.target.value, true);
              setPicking(false);
            }}
          >
            <option value="">{all.data ? (choices.length ? t('costs.pickLine') : t('costs.noLines')) : t('common.loading')}</option>
            {choices.map((l) => (
              <option key={l.id} value={l.id}>
                {l.category ? `${l.category} · ${l.title}` : l.title} ({t('costs.availableShort', { v: money(l.sums.availableCents) })})
              </option>
            ))}
          </Select>
          <Button variant="ghost" onClick={() => setPicking(false)}>
            {t('common.cancel')}
          </Button>
        </div>
      ) : (
        <Button variant="ghost" onClick={() => setPicking(true)} data-task-costs-add="">
          <Plus className="size-4" aria-hidden /> {t('costs.addMore')}
        </Button>
      )}
    </section>
  );
}

function Share({ pid, lineId, taskId, share, note }: { pid: string; lineId: string; taskId: string; share: number | null; note: string | null }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(share === null ? '' : (share / 100).toLocaleString(locale, { minimumFractionDigits: 2 }));
  const [text, setText] = useState(note ?? '');
  async function save(cents: number | null) {
    try {
      await apiClient.put(`/api/projects/${pid}/budget/lines/${lineId}/allocations/${taskId}`, { opId: newOpId(), cents, note: text.trim() || null });
      reload(pid);
      setEditing(false);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
    }
  }
  if (!editing)
    return (
      <p className="flex flex-wrap items-center gap-2 text-xs" data-task-share={share ?? ''}>
        {share !== null ? (
          <>
            <span className="rounded-full bg-zinc-100 px-2 py-0.5 font-medium dark:bg-zinc-800">{t('costs.share', { v: money(share) })}</span>
            {note && <span className="text-zinc-500">{note}</span>}
          </>
        ) : (
          <span className="text-zinc-500">{t('costs.noShare')}</span>
        )}
        <button type="button" className="min-h-8 rounded px-2 text-zinc-600 underline-offset-2 hover:underline dark:text-zinc-400" onClick={() => setEditing(true)} data-task-share-edit="">
          {share !== null ? t('costs.shareEdit') : t('costs.shareSet')}
        </button>
      </p>
    );
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const c = parseEuro(value);
        if (c === null) return toast(t('costs.shareInvalid'), { kind: 'error' });
        void save(c);
      }}
      data-task-share-form=""
    >
      <label className="space-y-1 text-xs">
        <span className="block font-medium">{t('costs.shareLabel')}</span>
        <Input value={value} onChange={(e) => setValue(e.target.value)} inputMode="decimal" className="w-32" data-task-share-input="" />
      </label>
      <label className="min-w-40 flex-1 space-y-1 text-xs">
        <span className="block font-medium">{t('costs.shareNote')}</span>
        <Input value={text} onChange={(e) => setText(e.target.value)} maxLength={200} />
      </label>
      <Button type="submit" variant="primary" data-task-share-save="">
        {t('common.save')}
      </Button>
      {share !== null && (
        <Button type="button" variant="ghost" onClick={() => void save(null)}>
          {t('costs.shareRemove')}
        </Button>
      )}
      <Button type="button" variant="ghost" onClick={() => setEditing(false)}>
        {t('common.cancel')}
      </Button>
    </form>
  );
}
