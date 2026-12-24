import '../../i18n/deLazy.js';
import { useState } from 'react';
import { ChevronRight, CornerLeftUp, MoreHorizontal } from 'lucide-react';
import { TASK_TITLE_MAX } from '@werft/domain';
import type { ChecklistItemDto, TaskDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { useDraftText } from '../../platform/drafts.js';
import { applyChecklistOverlays, applyOverlays, useOutboxEntries } from '../../platform/outbox.js';
import { useChecklist, useSubtasks, useTask } from '../../platform/queries.js';
import { outbox } from '../../platform/sync.js';
import { useRights } from '../../platform/rights.js';
import { Menu, MenuItem, MenuSeparator } from '../../ui/Menu.js';
import { addChecklistItem, moveChecklistItem, promoteChecklistItem, removeChecklistEntry, updateChecklistItem } from './detailActions.js';
import { archiveTask, createTask, setCompleted } from './taskActions.js';

/**
 * Unteraufgaben und Checkliste in den Aufgabendetails (Paket P8, Bedienregeln „Unteraufgaben und Checklisten“).
 *
 * - Checkliste = leichte Punkte ohne eigene Angaben. Wird ein Punkt größer, macht „Zur Unteraufgabe machen“ eine
 *   echte Aufgabe daraus (Text und Erledigt-Zustand bleiben) – der Weg von klein nach groß.
 * - Unteraufgaben = echte Aufgaben (Zuständige, Termin, Kommentare), eine Ebene tief, nicht in der Liste.
 * Beide Bereiche zeigen ohne Einträge nur ihre Eingabezeile (Regel R2).
 */
export function SubtaskSection({ task, onOpenTask }: { task: TaskDto; onOpenTask: (id: string) => void }) {
  const rights = useRights();
  const q = useSubtasks(task.projectId, task.id);
  const pending = useOutboxEntries(outbox, task.projectId);
  const items = applyOverlays(q.data?.items ?? [], pending).filter((x) => x.parentId === task.id);
  const [draft, setDraft] = useDraftText(`sub.${task.id}`);
  const done = items.filter((x) => x.completedAt).length;
  return (
    <section aria-label={t('subtasks.title')} className="space-y-1">
      <h3 className="flex items-baseline gap-2 text-sm font-medium">
        {t('subtasks.title')}
        {items.length > 0 && (
          <span className="text-xs font-normal text-zinc-500">
            {done}/{items.length}
          </span>
        )}
      </h3>
      {items.length > 0 && (
        <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
          {items.map((x) => {
            const tmp = x.id.startsWith('tmp-');
            return (
              <li key={x.id} data-subtask-id={x.id} className="flex items-center gap-1">
                <label className="flex size-10 shrink-0 cursor-pointer items-center justify-center">
                  <input
                    type="checkbox"
                    disabled={tmp || !rights.execute}
                    checked={!!x.completedAt}
                    onChange={() => void setCompleted(x, !x.completedAt).catch(() => {})}
                    aria-label={t('task.toggle', { title: x.title })}
                    className="size-5 cursor-pointer accent-[var(--color-accent)]"
                  />
                </label>
                <button
                  type="button"
                  disabled={tmp}
                  onClick={() => onOpenTask(x.id)}
                  className={`min-h-10 min-w-0 flex-1 truncate text-left text-sm ${x.completedAt ? 'text-zinc-400 line-through' : ''} ${tmp ? 'opacity-60' : ''}`}
                >
                  {x.title}
                </button>
                {!tmp && rights.edit && (
                  <Menu small label={t('task.menu', { title: x.title })} trigger={<MoreHorizontal className="size-4" aria-hidden />}>
                    <MenuItem onSelect={() => onOpenTask(x.id)}>{t('task.open')}</MenuItem>
                    <MenuSeparator />
                    <MenuItem danger onSelect={() => archiveTask(x)}>
                      {t('task.delete')}
                    </MenuItem>
                  </Menu>
                )}
                {!tmp && <ChevronRight className="size-4 shrink-0 text-zinc-400" aria-hidden />}
              </li>
            );
          })}
        </ul>
      )}
      {rights.edit && <input
        value={draft}
        maxLength={TASK_TITLE_MAX}
        placeholder={t('subtasks.add')}
        aria-label={t('subtasks.add')}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
          e.preventDefault();
          const title = draft.trim();
          if (!title) return;
          setDraft('');
          void createTask(task.projectId, task.listId, title, { parentId: task.id }).catch(() => {});
        }}
        className="min-h-10 w-full rounded-lg border border-transparent bg-transparent px-3 text-sm placeholder:text-zinc-400 hover:border-zinc-200 focus:border-zinc-300 focus:bg-white dark:hover:border-zinc-800 dark:focus:border-zinc-700 dark:focus:bg-zinc-900"
      />}
    </section>
  );
}

/** Bei einer Unteraufgabe: Weg zurück zur übergeordneten Aufgabe */
export function ParentLink({ task, onOpenTask }: { task: TaskDto; onOpenTask: (id: string) => void }) {
  const parent = useTask(task.projectId, task.parentId ?? undefined);
  if (!task.parentId) return null;
  return (
    <button type="button" onClick={() => onOpenTask(task.parentId!)} className="flex min-h-9 items-center gap-1 rounded-lg px-2 text-sm text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800">
      <CornerLeftUp className="size-4" aria-hidden />
      {t('subtasks.parent', { title: parent.data?.title ?? '…' })}
    </button>
  );
}

export function ChecklistSection({ task }: { task: TaskDto }) {
  const rights = useRights();
  const q = useChecklist(task.projectId, task.id);
  const pending = useOutboxEntries(outbox, task.projectId);
  const items = applyChecklistOverlays(q.data?.items ?? [], pending, task.id);
  const [draft, setDraft] = useDraftText(`check.${task.id}`);
  const [editing, setEditing] = useState<string | null>(null);
  const done = items.filter((x) => x.done).length;
  return (
    <section aria-label={t('checklist.title')} className="space-y-1">
      <h3 className="flex items-baseline gap-2 text-sm font-medium">
        {t('checklist.title')}
        {items.length > 0 && (
          <span className="text-xs font-normal text-zinc-500">
            {done}/{items.length}
          </span>
        )}
      </h3>
      {items.length > 0 && (
        <ul>
          {items.map((x, i) => (
            <ChecklistRow key={x.id} task={task} item={x} index={i} items={items} editing={editing === x.id} onEdit={(on) => setEditing(on ? x.id : null)} />
          ))}
        </ul>
      )}
      {rights.edit && <input
        value={draft}
        maxLength={500}
        placeholder={t('checklist.add')}
        aria-label={t('checklist.add')}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
          e.preventDefault();
          const text = draft.trim();
          if (!text) return;
          setDraft('');
          addChecklistItem(task, text, items);
        }}
        className="min-h-10 w-full rounded-lg border border-transparent bg-transparent px-3 text-sm placeholder:text-zinc-400 hover:border-zinc-200 focus:border-zinc-300 focus:bg-white dark:hover:border-zinc-800 dark:focus:border-zinc-700 dark:focus:bg-zinc-900"
      />}
    </section>
  );
}

function ChecklistRow({ task, item, index, items, editing, onEdit }: { task: TaskDto; item: ChecklistItemDto; index: number; items: ChecklistItemDto[]; editing: boolean; onEdit: (on: boolean) => void }) {
  const rights = useRights();
  const tmp = item.id.startsWith('tmp-');
  const [value, setValue] = useState(item.text);
  const pid = task.projectId;
  const finish = (save: boolean) => {
    onEdit(false);
    const v = value.trim();
    if (save && v && v !== item.text) updateChecklistItem(pid, item, { text: v });
    else setValue(item.text);
  };
  return (
    <li data-check-id={item.id} className="flex items-center gap-1">
      <label className="flex size-10 shrink-0 cursor-pointer items-center justify-center">
        <input
          type="checkbox"
          disabled={tmp || !rights.execute}
          checked={item.done}
          onChange={() => updateChecklistItem(pid, item, { done: !item.done })}
          aria-label={t('checklist.toggle', { text: item.text })}
          className="size-4 cursor-pointer rounded accent-[var(--color-accent)]"
        />
      </label>
      {editing ? (
        <input
          autoFocus
          value={value}
          maxLength={500}
          aria-label={t('checklist.edit', { text: item.text })}
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => finish(true)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              finish(true);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              finish(false);
            }
          }}
          className="min-h-9 min-w-0 flex-1 rounded-lg border border-zinc-300 bg-white px-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
        />
      ) : (
        <button
          type="button"
          disabled={tmp || !rights.edit}
          onClick={() => {
            setValue(item.text);
            onEdit(true);
          }}
          className={`min-h-9 min-w-0 flex-1 truncate text-left text-sm ${item.done ? 'text-zinc-400 line-through' : ''} ${tmp ? 'opacity-60' : ''}`}
        >
          {item.text}
        </button>
      )}
      {!tmp && rights.edit && (
        <Menu small label={t('checklist.menu', { text: item.text })} trigger={<MoreHorizontal className="size-4" aria-hidden />}>
          {!task.parentId && <MenuItem onSelect={() => promoteChecklistItem(pid, item)}>{t('checklist.promote')}</MenuItem>}
          <MenuItem disabled={index === 0} onSelect={() => moveChecklistItem(pid, item, items, index - 1)}>
            {t('task.up')}
          </MenuItem>
          <MenuItem disabled={index >= items.length - 1} onSelect={() => moveChecklistItem(pid, item, items, index + 1)}>
            {t('task.down')}
          </MenuItem>
          <MenuSeparator />
          <MenuItem danger onSelect={() => removeChecklistEntry(pid, item)}>
            {t('checklist.remove')}
          </MenuItem>
        </Menu>
      )}
    </li>
  );
}
