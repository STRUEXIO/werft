import { useWorkCalendar } from '../project/workCalendar.js';
import { useEffect, useMemo, useRef } from 'react';
import { ListPlus } from 'lucide-react';
import { pastedTasks, TASK_IMPORT_MAX } from '@werft/domain';
import '../../i18n/deLazy.js';
import { formatDue, t } from '../../i18n/index.js';
import { useRights } from '../../platform/rights.js';
import { Button } from '../../ui/ui.js';
import { importTasks } from '../project/taskActions.js';
import { openTaskImport } from './store.js';

/**
 * 0.63 (ADR 0057): query in the task field when several tasks have been inserted – “Create n tasks”, “Check...”
 * (dialogue with preview) or “As a task”. Esc returns the text to the field.
 */
export function PastePrompt(props: {
  projectId: string;
  listId: string;
  statusId?: string;
  sectionId?: string;
  text: string;
  ensureList?: () => void;
  onDone: () => void;
  onSingle: (title: string) => void;
  onCancel: () => void;
}) {
  const rights = useRights();
  const { today, isHoliday } = useWorkCalendar(props.projectId);
  const parsed = useMemo(() => pastedTasks(props.text, new Date(), { today, isHoliday }), [props.text, today, isHoliday]);
  const primary = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // But only one task (e.g. a row with indented points): as previously as a task in the field
    if (!parsed) props.onCancel();
    else primary.current?.focus();
  }, [parsed]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!parsed) return null;
  const tasks = parsed.plan.tasks;
  const n = tasks.length;
  const tooMany = n > TASK_IMPORT_MAX;
  const details = [
    tasks.filter((x) => x.labelKeys.length).length && t('imp.withLabels', { n: tasks.filter((x) => x.labelKeys.length).length }),
    tasks.filter((x) => x.dueDate).length && t('imp.withDue', { n: tasks.filter((x) => x.dueDate).length }),
    tasks.filter((x) => x.checklist.length).length && t('imp.withChecklist', { n: tasks.filter((x) => x.checklist.length).length }),
  ].filter(Boolean);

  const create = () => {
    props.ensureList?.();
    void importTasks(
      { projectId: props.projectId, listId: props.listId, statusId: props.statusId, sectionId: props.sectionId, source: 'paste', plan: parsed.plan },
      { listId: props.listId, text: props.text, undo: !rights.guest },
    ).catch(() => {});
    props.onDone();
  };

  return (
    <div
      role="group"
      aria-label={t('imp.found', { n })}
      className="mt-1 space-y-2 rounded-xl border border-accent bg-white p-3 text-sm shadow-sm dark:bg-zinc-900"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          props.onCancel();
        }
      }}
    >
      <p className="flex items-center gap-2 font-medium">
        <ListPlus className="size-4" aria-hidden /> {t('imp.found', { n })}
      </p>
      <ol className="list-inside list-decimal text-zinc-600 dark:text-zinc-400" data-testid="paste-preview">
        {tasks.slice(0, 5).map((x) => (
          <li key={x.key} className="break-words">
            {x.title} {x.dueDate && <time className="whitespace-nowrap font-medium" dateTime={x.dueDate}>{formatDue(x.dueDate)}</time>}
          </li>
        ))}
      </ol>
      {n > 5 && <p className="text-xs text-zinc-500">{t('imp.more', { n: n - 5 })}</p>}
      {details.length > 0 && <p className="text-xs text-zinc-500">{details.join(' · ')}</p>}
      {parsed.hasColumns && <p className="text-xs text-zinc-500">{t('imp.headings')}</p>}
      {parsed.warnings.map((w) => (
        <p key={w} className="text-xs text-amber-800 dark:text-amber-200">
          {w}
        </p>
      ))}
      {tooMany && <p className="text-xs text-amber-800 dark:text-amber-200">{t('imp.tooMany', { n: TASK_IMPORT_MAX })}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" ref={primary} variant="primary" disabled={tooMany} onClick={create}>
          {t('imp.create', { n })}
        </Button>
        <Button
          type="button"
          onClick={() => {
            props.ensureList?.();
            openTaskImport({ projectId: props.projectId, listId: props.listId, statusId: props.statusId, sectionId: props.sectionId, text: props.text });
            props.onDone();
          }}
        >
          {t('imp.review')}
        </Button>
        <Button type="button" variant="ghost" onClick={() => props.onSingle(props.text.replace(/\s*\r?\n\s*/g, ' ').trim())}>
          {t('imp.single')}
        </Button>
      </div>
      <p className="sr-only">{t('imp.escHint')}</p>
    </div>
  );
}
