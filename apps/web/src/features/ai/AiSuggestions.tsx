import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { CalendarClock, CalendarPlus, Check, FileText, Link2, ListChecks, ListPlus, ListTree, UserPlus, X, type LucideIcon } from 'lucide-react';
import type { AiActionDto, AiActionType, SearchContentHit } from '@werft/contracts';
import { formatDue, t, type MessageKey } from '../../i18n/index.js';
import { ApiError } from '../../platform/api.js';
import { Button } from '../../ui/ui.js';
import { resultHref } from '../search/resultLinks.js';
import { applyActionTo, endOf, settleAt, type ActionTarget } from './applyAction.js';

const ICON: Record<AiActionType, LucideIcon> = { subtask: ListTree, task: ListPlus, checklist: ListChecks, event: CalendarPlus, note: FileText, link: Link2, due: CalendarClock, assign: UserPlus };

function describe(a: AiActionDto): { head: string; detail?: string; list?: string[] } {
  const when = a.due ? t('ai.act.dueOn', { date: formatDue(a.due) }) : '';
  const who = a.assigneeName ? t('ai.act.for', { name: a.assigneeName }) : '';
  const extra = [when, who].filter(Boolean).join(' · ');
  switch (a.type) {
    case 'subtask':
      return { head: t('ai.act.subtask', { title: a.title ?? '' }), detail: extra };
    case 'task':
      return { head: t('ai.act.task', { title: a.title ?? '' }), detail: extra };
    case 'checklist':
      return { head: t('ai.act.checklist', { n: a.items?.length ?? 0 }), list: a.items };
    case 'event': {
      const end = a.time ? endOf(a.day!, a.time, a.minutes ?? 60) : null;
      return { head: t('ai.act.event', { title: a.title ?? '' }), detail: `${formatDue(a.day!)}${a.time ? ` · ${a.time}–${end!.endTime}` : ` · ${t('ai.act.allDay')}`}` };
    }
    case 'note':
      return { head: t('ai.act.note', { title: a.title ?? '' }), detail: a.text?.replace(/\s+/g, ' ').slice(0, 160) };
    case 'link':
      return { head: t('ai.act.link', { kind: t(`fullSearch.kind.${a.ref?.hit.kind}` as MessageKey), title: a.ref?.hit.title ?? '' }) };
    case 'due':
      return { head: t('ai.act.due', { date: a.due ? formatDue(a.due) : '' }) };
    case 'assign':
      return { head: t('ai.act.assign', { name: a.assigneeName ?? '' }) };
  }
}

/**
 * ADR 0325: suggestions of the AI under its answer – each with „Übernehmen“ (through the normal endpoints, with the
 * person's own rights) and „Verwerfen“; taken over ones show what was created, as links.
 */
export function AiSuggestions({ actions: all0, target, canApply, names }: { actions?: AiActionDto[]; target: ActionTarget; canApply: boolean; names: Map<string, string> }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const actions = all0 ?? [];
  if (!actions.length) return null;
  const open = actions.filter((a) => a.state === 'open');
  async function run(a: AiActionDto, how: 'apply' | 'dismiss') {
    setBusy(a.id);
    setError('');
    try {
      if (how === 'apply') await applyActionTo(target, a);
      else await settleAt(target, a, 'dismissed');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('error.generic'));
      throw e;
    } finally {
      setBusy(null);
    }
  }
  async function all() {
    for (const a of open) {
      try {
        await run(a, 'apply');
      } catch {
        return;
      }
    }
  }
  return (
    <div className="mt-3 space-y-2 border-t border-violet-100 pt-3 dark:border-violet-900/60" data-ai-actions="">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-semibold uppercase tracking-wide text-violet-700 dark:text-violet-300">{t('ai.act.title')}</p>
        {canApply && open.length > 1 && (
          <Button variant="ghost" className="text-sm" busy={!!busy} onClick={() => void all()} data-ai-apply-all="">
            <Check className="size-4" aria-hidden /> {t('ai.act.applyAll', { n: open.length })}
          </Button>
        )}
      </div>
      <ul className="space-y-2">
        {actions.map((a) => {
          const Icon = ICON[a.type];
          const d = describe(a);
          return (
            <li key={a.id} className={`flex flex-wrap items-start gap-3 rounded-lg border p-3 text-sm ${a.state === 'open' ? 'border-zinc-200 bg-white dark:border-zinc-700 dark:bg-zinc-950' : 'border-transparent bg-zinc-50 text-zinc-500 dark:bg-zinc-900'}`} data-ai-action={a.type} data-ai-state={a.state}>
              <Icon className="mt-0.5 size-4 shrink-0 text-violet-600 dark:text-violet-400" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className={`font-medium ${a.state === 'dismissed' ? 'line-through' : ''}`}>{d.head}</p>
                {d.detail && <p className="text-xs text-zinc-500">{d.detail}</p>}
                {d.list && <ul className="mt-1 list-disc pl-4 text-xs text-zinc-600 dark:text-zinc-400">{d.list.map((x, i) => <li key={i}>{x}</li>)}</ul>}
                {a.state === 'done' && (
                  <p className="mt-1 text-xs text-emerald-700 dark:text-emerald-400">
                    {t('ai.act.doneBy', { name: names.get(a.by ?? '') ?? '?' })}
                    {a.result?.map((r) => (
                      <button key={r.id} type="button" className="ml-2 underline underline-offset-2 hover:text-emerald-900" onClick={() => void navigate({ href: resultHref({ kind: r.kind, id: r.id, projectId: target.projectId, containerId: null } as unknown as SearchContentHit) })}>
                        {r.title || t('ai.act.open')}
                      </button>
                    ))}
                  </p>
                )}
                {a.state === 'dismissed' && <p className="mt-1 text-xs">{t('ai.act.dismissedBy', { name: names.get(a.by ?? '') ?? '?' })}</p>}
              </div>
              {a.state === 'open' && canApply && (
                <div className="flex gap-1">
                  <Button variant="primary" className="px-3 text-sm" busy={busy === a.id} disabled={!!busy && busy !== a.id} onClick={() => void run(a, 'apply').catch(() => {})} data-ai-apply="">
                    {t('ai.act.apply')}
                  </Button>
                  <Button variant="ghost" className="px-2" aria-label={t('ai.act.dismiss')} title={t('ai.act.dismiss')} disabled={!!busy} onClick={() => void run(a, 'dismiss').catch(() => {})} data-ai-dismiss="">
                    <X className="size-4" />
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    </div>
  );
}
