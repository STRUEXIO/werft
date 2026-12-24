import { useEffect, useMemo, useRef } from 'react';
import { ListPlus } from 'lucide-react';
import { pastedTasks, TASK_IMPORT_MAX } from '@werft/domain';
import '../../i18n/deLazy.js';
import { t } from '../../i18n/index.js';
import { useRights } from '../../platform/rights.js';
import { Button } from '../../ui/ui.js';
import { importTasks } from '../project/taskActions.js';
import { openTaskImport } from './store.js';

/**
 * 0.63 (ADR 0057): Rückfrage im Aufgabenfeld, wenn mehrere Aufgaben eingefügt wurden – „n Aufgaben anlegen“,
 * „Prüfen …“ (Dialog mit Vorschau) oder „Als eine Aufgabe“. Esc gibt den Text ans Feld zurück.
 * Nachgeladen: der Leser kommt erst mit dieser Rückfrage ins Paket.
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
  const parsed = useMemo(() => pastedTasks(props.text), [props.text]);
  const primary = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // Doch nur eine Aufgabe (z. B. eine Zeile mit eingerückten Punkten): wie bisher als eine Aufgabe ins Feld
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
          <li key={x.key} className="truncate">
            {x.title}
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
