import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { TASK_TITLE_MAX } from '@werft/domain';
import type { LabelDto, ProjectMemberDto, TaskDto, TaskListDto, TaskStatusDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { newOpId } from '../../platform/api.js';
import { useDraftText } from '../../platform/drafts.js';
import { Button } from '../../ui/ui.js';
import { priorityName } from './Labels.js';
import { createTask } from './taskActions.js';
import { listName } from './structureActions.js';

/** Was der aktive Filter eindeutig vorgibt (W05) – nur zulässige Werte; Termin-Filter nie (kein willkürlicher Termin) */
export interface TablePreset {
  assigneeId: string | null;
  statusId: string | null;
  priority: number | null;
  labelId: string | null;
}

interface Recent {
  key: string;
  title: string;
  id: string | null;
  failed: boolean;
}

/**
 * Auftrag Projektinsel W05: Aufgaben direkt in der Tabelle anlegen. Eine Eingabezeile am Tabellenende (der Knopf
 * „Aufgabe hinzufügen“ oben führt hierher): Titel genügt, Enter legt an und lässt weiterschreiben, Tab erreicht Liste,
 * Termin und Zuständige, Escape verwirft die Eingabe. Was der Filter vorgibt, steht sichtbar daneben. Jede Anlage wird
 * bestätigt – mit direktem Zugang, auch wenn sie den Filter nicht erfüllt oder außerhalb des geladenen Ausschnitts liegt.
 */
export function TableAdd({
  projectId,
  lists,
  statuses,
  members,
  labels,
  preset,
  rows,
  filtered,
  more,
  fetching,
  onOpen,
  onReset,
  inputRef,
}: {
  projectId: string;
  lists: TaskListDto[];
  statuses: TaskStatusDto[];
  members: ProjectMemberDto[];
  labels: LabelDto[];
  preset: TablePreset;
  rows: TaskDto[];
  filtered: boolean;
  more: boolean;
  fetching: boolean;
  onOpen: (id: string) => void;
  onReset: () => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
}) {
  const draftKey = `add.table.${projectId}`;
  const [draft, setDraft] = useDraftText(draftKey);
  const [listId, setListId] = useState(lists[0]?.id ?? '');
  const [due, setDue] = useState('');
  const [assignee, setAssignee] = useState(preset.assigneeId ?? '');
  const [recent, setRecent] = useState<Recent[]>([]);
  // Bereich/Listen wechseln: zulässige Liste sichtbar vorbelegen
  useEffect(() => {
    if (!lists.some((l) => l.id === listId)) setListId(lists[0]?.id ?? '');
  }, [lists, listId]);
  useEffect(() => setAssignee(preset.assigneeId ?? ''), [preset.assigneeId]);

  const status = preset.statusId ? statuses.find((s) => s.id === preset.statusId) : undefined;
  const label = preset.labelId ? labels.find((l) => l.id === preset.labelId) : undefined;
  const given = [
    status && t('tableAdd.withStatus', { name: status.name }),
    preset.priority && t('tableAdd.withPriority', { name: priorityName(preset.priority) }),
    label && t('tableAdd.withLabel', { name: label.name }),
  ].filter(Boolean) as string[];

  function submit() {
    const title = draft.trim();
    if (!title || !listId) return;
    setDraft('');
    const key = newOpId();
    setRecent((r) => [{ key, title, id: null, failed: false }, ...r].slice(0, 3));
    createTask(projectId, listId, title, {
      statusId: preset.statusId ?? undefined,
      priority: preset.priority ?? undefined,
      labelIds: preset.labelId ? [preset.labelId] : undefined,
      assigneeIds: assignee ? [assignee] : undefined,
      dueDate: due || undefined,
      draftKey,
    }).then(
      (task) => setRecent((r) => r.map((x) => (x.key === key ? { ...x, id: task.id } : x))),
      // Ablehnung: der Ausgangskorb gibt den Titel ins Feld zurück und erklärt die Ursache
      () => setRecent((r) => r.map((x) => (x.key === key ? { ...x, failed: true } : x))),
    );
    setDue('');
  }

  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Enter' && !(e.nativeEvent as globalThis.KeyboardEvent).isComposing) {
      e.preventDefault();
      submit();
      inputRef.current?.focus();
    } else if (e.key === 'Escape' && (draft || due)) {
      // Noch nicht Angelegtes kontrolliert verwerfen (ein zweites Escape schließt nichts Fremdes)
      e.preventDefault();
      e.stopPropagation();
      setDraft('');
      setDue('');
      inputRef.current?.focus();
    }
  };

  const visible = useMemo(() => new Set(rows.map((r) => r.id)), [rows]);
  const field = 'min-h-11 rounded-lg border border-zinc-200 bg-white px-2 text-sm dark:border-zinc-700 dark:bg-zinc-900';
  return (
    <div className="space-y-2 rounded-xl border border-dashed border-zinc-300 p-2 dark:border-zinc-700" role="group" aria-label={t('tableAdd.title')} data-table-add="">
      <div className="flex flex-wrap items-center gap-2" onKeyDown={onKey}>
        <input
          ref={inputRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={t('task.add')}
          aria-label={t('tableAdd.titleField')}
          aria-describedby={`table-add-hint-${projectId}`}
          maxLength={TASK_TITLE_MAX}
          className={`${field} min-w-48 flex-1`}
          disabled={!listId}
        />
        {lists.length > 1 ? (
          <select value={listId} onChange={(e) => setListId(e.target.value)} aria-label={t('tableAdd.list')} className={field}>
            {lists.map((l) => (
              <option key={l.id} value={l.id}>
                {listName(l)}
              </option>
            ))}
          </select>
        ) : (
          lists[0] && <span className="px-1 text-sm text-zinc-500">{t('tableAdd.inList', { name: listName(lists[0]) })}</span>
        )}
        <input type="date" value={due} onChange={(e) => setDue(e.target.value)} aria-label={t('tableAdd.due')} className={field} min="1900-01-01" max="2999-12-31" />
        {members.length > 1 && (
          <select value={assignee} onChange={(e) => setAssignee(e.target.value)} aria-label={t('tableAdd.assignee')} className={field}>
            <option value="">{t('table.nobody')}</option>
            {members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.name}
              </option>
            ))}
          </select>
        )}
        <Button onClick={() => (submit(), inputRef.current?.focus())} disabled={!draft.trim() || !listId}>
          {t('tableAdd.create')}
        </Button>
      </div>
      <p id={`table-add-hint-${projectId}`} className="px-1 text-xs text-zinc-500">
        {!listId ? t('tableAdd.noList') : given.length ? t('tableAdd.given', { what: given.join(' · ') }) : t('tableAdd.hint')}
      </p>
      {recent.length > 0 && (
        <ul aria-live="polite" className="space-y-1" data-table-recent="">
          {recent.map((r) => {
            const shown = !!r.id && visible.has(r.id);
            const why = r.failed ? t('tableAdd.failed') : !r.id || fetching ? t('tableAdd.saving') : shown ? t('tableAdd.shown') : filtered ? t('tableAdd.notInFilter') : more ? t('tableAdd.outside') : t('tableAdd.saved');
            return (
              <li key={r.key} className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-zinc-50 px-2 py-1 text-sm dark:bg-zinc-900">
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{t('tableAdd.created', { title: r.title })}</span> <span className="text-zinc-500">{why}</span>
                </span>
                {r.id && !shown && (
                  <Button variant="ghost" onClick={() => onOpen(r.id!)}>
                    {t('tableAdd.open')}
                  </Button>
                )}
                {r.id && !shown && filtered && !fetching && (
                  <Button variant="ghost" onClick={onReset}>
                    {t('table.reset')}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
