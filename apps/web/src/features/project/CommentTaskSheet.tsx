import '../../i18n/deLazy.js';
import { useMemo, useState } from 'react';
import type { CommentDto, ProjectSnapshotDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Field, Input, Select } from '../../ui/ui.js';
import { commentToTask } from './commentActions.js';
import { QuoteBlock, ReplyToggle, replyValue, suggestFrom, useReplyDefault } from './fromComment.js';

/**
 * ADR 0215: Aufgabe aus einem Aufgabenkommentar. Ganzer Kommentar oder markierte Stelle; eigene Aufgabe (Standard,
 * Liste der Aufgabe) oder Unteraufgabe; niemand vorgewählt. Kommentar und Aufgabe werden verknüpft.
 */
export default function CommentTaskSheet({ snapshot, comment, quote, authorName, taskTitle, canSubtask, onClose }: {
  snapshot: ProjectSnapshotDto; comment: CommentDto; quote?: string; authorName: string; taskTitle: string; canSubtask: boolean; onClose: () => void;
}) {
  const names = useMemo(() => new Map(snapshot.members.map((m) => [m.userId, m.name])), [snapshot.members]);
  const whole = useMemo(() => comment.body.replace(/<@([A-Za-z0-9_-]{1,100})>/g, (_, id: string) => `@${names.get(id) ?? 'jemand'}`).trim(), [comment.body, names]);
  const [useQuote, setUseQuote] = useState(!!quote);
  const text = useQuote && quote ? quote : whole;
  const [title, setTitle] = useState(() => suggestFrom(quote ?? whole));
  const [mode, setMode] = useState<'task' | 'subtask'>('task');
  const [listId, setListId] = useState('');
  const [reply, setReply] = useState<boolean | null>(null);
  const defaults = useReplyDefault(snapshot.project.id);
  const lists = snapshot.lists;
  const submit = () => {
    if (!title.trim()) return;
    commentToTask(comment, { title: title.trim(), ...(useQuote && quote ? { quote } : {}), mode, ...(mode === 'task' && listId ? { listId } : {}), reply: replyValue(reply, defaults.data) });
    onClose();
  };
  return (
    <Sheet open onClose={onClose} title={t('ctask.title')}>
      <form className="space-y-4" data-comment-task-sheet="" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <QuoteBlock text={text} label={useQuote && quote ? t('ctask.quoteMarked', { name: authorName }) : t('ctask.quoteWhole', { name: authorName })} />
        {quote && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 accent-[var(--color-accent)]" checked={!useQuote} onChange={(e) => setUseQuote(!e.target.checked)} />
            {t('ctask.useWhole')}
          </label>
        )}
        <Field label={t('ctask.taskTitle')}>
          <Input autoFocus required maxLength={500} value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t('ctask.where')}</legend>
          <label className="flex min-h-10 items-center gap-2 text-sm">
            <input type="radio" name="ctask-mode" className="size-4 accent-[var(--color-accent)]" checked={mode === 'task'} onChange={() => setMode('task')} />
            {t('ctask.modeTask')}
          </label>
          {mode === 'task' && lists.length > 1 && (
            <Select aria-label={t('ctask.list')} className="ml-6 w-[calc(100%-1.5rem)]" value={listId} onChange={(e) => setListId(e.target.value)}>
              <option value="">{t('ctask.sameList')}</option>
              {lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </Select>
          )}
          {canSubtask && (
            <label className="flex min-h-10 items-center gap-2 text-sm">
              <input type="radio" name="ctask-mode" className="size-4 accent-[var(--color-accent)]" checked={mode === 'subtask'} onChange={() => setMode('subtask')} />
              {t('ctask.modeSubtask', { title: taskTitle })}
            </label>
          )}
        </fieldset>
        <ReplyToggle projectId={snapshot.project.id} value={reply} onChange={setReply} where="comment" />
        <p className="text-xs text-zinc-500">{t('ctask.hint')}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" disabled={!title.trim()}>{t('ctask.create')}</Button>
          <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
        </div>
      </form>
    </Sheet>
  );
}
