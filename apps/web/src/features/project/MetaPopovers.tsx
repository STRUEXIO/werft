import { attachmentLabels } from '../project/attachmentLabels.js';
import { loadedPanels } from '../../platform/loadedPanels.js';
import { AttachmentActions } from '../project/AttachmentActions.js';
import { imagePreviewUrl } from '../../platform/imagePreview.js';
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Diamond, Hourglass, Paperclip, Pin, Repeat as RepeatIcon } from 'lucide-react';
import { TASK_TITLE_MAX } from '@werft/domain';
import type { TaskDto } from '@werft/contracts';
import { formatDue, t } from '../../i18n/index.js';
import '../../i18n/deLazy.js';
import { applyChecklistOverlays, applyOverlays, useOutboxEntries } from '../../platform/outbox.js';
import { useAttachments, useChecklist, useDependencies, useSubtasks } from '../../platform/queries.js';
import { useRights } from '../../platform/rights.js';
import { outbox } from '../../platform/sync.js';
import { Button } from '../../ui/ui.js';
import { addChecklistItem, updateChecklistItem } from './detailActions.js';
import type { DetailOpen, MetaKind } from './Pickers.js';
import { setTaskPinned } from './projectActions.js';
import { repeatText } from './repeat.js';
import { nextDue,useRepeatCalendar } from './repeatSchedule.js';
import { createTask, setCompleted } from './taskActions.js';

/**
 * Briefing “Joy of Work” AF03–AF07: Information on a task line is ticked off small workspaces – subtasks and
 * checklist directly and supplement, view attachments, name open predecessors, explain repetition. loaded
 * separately (on first opening).
 */
const MAX = 8;

export default function MetaPopover({ kind, task, onOpen, onClose }: { kind: MetaKind; task: TaskDto; onOpen: DetailOpen; onClose: () => void }) {
  if (kind === 'subtasks') return <SubtasksPop task={task} onOpen={onOpen} onClose={onClose} />;
  if (kind === 'checklist') return <ChecklistPop task={task} onOpen={onOpen} onClose={onClose} />;
  if (kind === 'attachments') return <AttachmentsPop task={task} onOpen={onOpen} />;
  if (kind === 'blockers') return <BlockersPop task={task} onOpen={onOpen} />;
  if (kind === 'repeat') return <RepeatPop task={task} onOpen={onOpen} />;
  if (kind === 'milestone') return <Explain icon={<Diamond className="size-4 fill-[var(--color-accent)] text-[var(--color-accent-text)]" aria-hidden />} title={t('meta.milestoneTitle')} text={t('meta.milestoneText')} action={{ label: t('meta.inDetails'), run: () => onOpen(task.id, 'details') }} />;
  return <PinPop task={task} onClose={onClose} />;
}

function Head({ children }: { children: React.ReactNode }) {
  return <p className="px-1 pb-1 text-xs font-semibold text-zinc-500">{children}</p>;
}

function More({ label, run }: { label: string; run: () => void }) {
  return (
    <button type="button" onClick={run} className="mt-1 flex min-h-10 w-full items-center rounded-lg px-2 text-left text-sm font-medium text-[var(--color-accent-text)] hover:bg-zinc-100 dark:hover:bg-zinc-800">
      {label}
    </button>
  );
}

/** All steps completed: offer completion of the main task – never automatically (AF05/AF09) */
function AllDone({ task, n, onClose }: { task: TaskDto; n: number; onClose: () => void }) {
  const rights = useRights();
  if (task.completedAt || !rights.edit) return null;
  return (
    <div role="status" data-all-done="" className="mt-2 space-y-2 rounded-lg bg-green-50 p-2 text-green-900 dark:bg-green-950/50 dark:text-green-200">
      <p>{n === 1 ? t('meta.allDone1') : t('meta.allDone', { n })}</p>
      <Button
        variant="secondary"
        onClick={() => {
          void setCompleted(task, true).catch(() => {});
          onClose();
        }}
      >
        {t('meta.completeParent')}
      </Button>
    </div>
  );
}

function AddLine({ label, onAdd, autoFocus }: { label: string; onAdd: (text: string) => void; autoFocus?: boolean }) {
  const [v, setV] = useState('');
  return (
    <input
      value={v}
      maxLength={TASK_TITLE_MAX}
      onChange={(e) => setV(e.target.value)}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
        e.preventDefault();
        const text = v.trim();
        if (!text) return;
        onAdd(text);
        setV(''); // leave open – several entries one after the other
      }}
      placeholder={label}
      aria-label={label}
      // Assumption 0.49 F04: first entry (still empty) – can tap right away
      autoFocus={autoFocus}
      className="mt-1 min-h-10 w-full rounded-lg border border-zinc-200 bg-transparent px-2 text-sm placeholder:text-zinc-400 focus:border-zinc-400 dark:border-zinc-700"
    />
  );
}

function Check({ checked, disabled, label, onChange }: { checked: boolean; disabled?: boolean; label: string; onChange: () => void }) {
  return (
    <label className="flex size-10 shrink-0 cursor-pointer items-center justify-center">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={onChange} aria-label={label} className="size-5 cursor-pointer accent-[var(--color-accent)]" />
    </label>
  );
}

function SubtasksPop({ task, onOpen, onClose }: { task: TaskDto; onOpen: DetailOpen; onClose: () => void }) {
  const rights = useRights();
  const q = useSubtasks(task.projectId, task.id);
  const pending = useOutboxEntries(outbox, task.projectId);
  const items = applyOverlays(q.data?.items ?? [], pending).filter((x) => x.parentId === task.id);
  const done = items.filter((x) => x.completedAt).length;
  return (
    <div>
      <Head>{t('meta.subtasksOf', { title: task.title })}</Head>
      {q.isPending && <p className="px-1 text-zinc-500">{t('common.loading')}</p>}
      <ul>
        {items.slice(0, MAX).map((x) => {
          const tmp = x.id.startsWith('tmp-');
          return (
            <li key={x.id} className="flex items-center">
              <Check checked={!!x.completedAt} disabled={tmp || !rights.execute} label={t('task.toggle', { title: x.title })} onChange={() => void setCompleted(x, !x.completedAt).catch(() => {})} />
              <button type="button" disabled={tmp} onClick={() => onOpen(x.id)} className={`min-h-10 min-w-0 flex-1 truncate rounded-lg px-1 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800 ${x.completedAt ? 'text-zinc-400 line-through' : ''}`}>
                {x.title}
              </button>
              {x.dueDate && <span className="shrink-0 px-1 text-xs text-zinc-500">{formatDue(x.dueDate)}</span>}
            </li>
          );
        })}
      </ul>
      {items.length > MAX && <More label={t('meta.allSubtasks', { n: items.length })} run={() => onOpen(task.id)} />}
      {rights.edit && <AddLine label={t('meta.addSubtask')} autoFocus={items.length === 0} onAdd={(title) => void createTask(task.projectId, task.listId, title, { parentId: task.id }).catch(() => {})} />}
      {items.length > 0 && done === items.length && <AllDone task={task} n={items.length} onClose={onClose} />}
    </div>
  );
}

function ChecklistPop({ task, onOpen, onClose }: { task: TaskDto; onOpen: DetailOpen; onClose: () => void }) {
  const rights = useRights();
  const q = useChecklist(task.projectId, task.id);
  const pending = useOutboxEntries(outbox, task.projectId);
  const items = applyChecklistOverlays(q.data?.items ?? [], pending, task.id);
  const done = items.filter((x) => x.done).length;
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <div>
      <Head>{t('meta.checklistOf', { title: task.title })}</Head>
      {q.isPending && <p className="px-1 text-zinc-500">{t('common.loading')}</p>}
      <ul>
        {items.slice(0, MAX).map((x) => {
          const tmp = x.id.startsWith('tmp-');
          return (
            <li key={x.id} className="flex items-center">
              <Check checked={x.done} disabled={tmp || !rights.edit} label={t('checklist.toggle', { text: x.text })} onChange={() => updateChecklistItem(task.projectId, x, { done: !x.done })} />
              {editing === x.id ? (
                <input
                  autoFocus
                  defaultValue={x.text}
                  aria-label={t('checklist.edit', { text: x.text })}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.stopPropagation();
                      setEditing(null);
                    }
                    if (e.key === 'Enter') {
                      const v = e.currentTarget.value.trim();
                      if (v && v !== x.text) updateChecklistItem(task.projectId, x, { text: v });
                      setEditing(null);
                    }
                  }}
                  onBlur={(e) => {
                    const v = e.currentTarget.value.trim();
                    if (v && v !== x.text) updateChecklistItem(task.projectId, x, { text: v });
                    setEditing(null);
                  }}
                  className="min-h-9 min-w-0 flex-1 rounded-lg border border-zinc-300 px-2 dark:border-zinc-700 dark:bg-zinc-900"
                />
              ) : (
                <button
                  type="button"
                  disabled={tmp || !rights.edit}
                  onClick={() => setEditing(x.id)}
                  className={`min-h-10 min-w-0 flex-1 truncate rounded-lg px-1 text-left enabled:hover:bg-zinc-100 dark:enabled:hover:bg-zinc-800 ${x.done ? 'text-zinc-400 line-through' : ''}`}
                >
                  {x.text}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {items.length > MAX && <More label={t('meta.allChecklist', { n: items.length })} run={() => onOpen(task.id)} />}
      {rights.edit && <AddLine label={t('meta.addChecklist')} autoFocus={items.length === 0} onAdd={(text) => addChecklistItem(task, text, items)} />}
      {items.length > 0 && done === items.length && <AllDone task={task} n={items.length} onClose={onClose} />}
    </div>
  );
}

const RASTER = /^image\/(png|jpe?g|gif|webp)$/;

function AttachmentsPop({ task, onOpen }: { task: TaskDto; onOpen: DetailOpen }) {
  const q = useAttachments(task.projectId, task.id);
  const items = q.data?.items ?? [];
  const labels = attachmentLabels(items);
  return (
    <div>
      <Head>{t('meta.attachmentsOf', { title: task.title })}</Head>
      {q.isPending && <p className="px-1 text-zinc-500">{t('common.loading')}</p>}
      <ul className="space-y-1">
        {items.slice(0, MAX).map((a) => (
          <li key={a.id}>
            <AttachmentActions position={labels.get(a.id)} attachment={a} projectId={task.projectId}>
              {RASTER.test(a.mime) ? <img src={imagePreviewUrl(`/api/attachments/${a.id}`, 320)} alt="" className="size-8 shrink-0 rounded object-cover" /> : <Paperclip className="size-4 shrink-0 text-zinc-500" aria-hidden />}
              <span className="min-w-0 flex-1 truncate">{a.name}</span>
              <span className="shrink-0 text-xs text-zinc-500">{fileType(a.name, a.mime)}</span>
            </AttachmentActions>
          </li>
        ))}
      </ul>
      <More label={items.length > MAX ? t('meta.allAttachments', { n: items.length }) : t('meta.inTask')} run={() => onOpen(task.id)} />
    </div>
  );
}

const fileType = (name: string, mime: string) => (name.includes('.') ? name.split('.').pop()!.toUpperCase().slice(0, 5) : mime.split('/')[1]?.toUpperCase() ?? '');

/** AF06: concrete reason – which predecessors are open; blockade is not lifted here */
function BlockersPop({ task, onOpen }: { task: TaskDto; onOpen: DetailOpen }) {
  const q = useDependencies(task.projectId, task.id);
  const open = (q.data?.waitsFor ?? []).filter((x) => !x.completed);
  return (
    <div>
      <Head>
        <span className="inline-flex items-center gap-1">
          <Hourglass className="size-3.5" aria-hidden /> {open.length === 1 ? t('meta.waits1') : t('meta.waits', { n: open.length || task.blockers })}
        </span>
      </Head>
      {q.isPending && <p className="px-1 text-zinc-500">{t('common.loading')}</p>}
      <ul>
        {open.slice(0, MAX).map((x) => (
          <li key={x.id}>
            <button type="button" onClick={() => onOpen(x.id)} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-1 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800">
              <span className="min-w-0 flex-1 truncate">{x.title}</span>
              {x.dueDate && <span className="shrink-0 text-xs text-zinc-500">{formatDue(x.dueDate)}</span>}
            </button>
          </li>
        ))}
      </ul>
      {q.data && !open.length && <p className="px-1 text-zinc-500">{t('meta.waitsHidden')}</p>}
      <More label={t('meta.depsInDetails')} run={() => onOpen(task.id)} />
      <Link to="/p/$projectId" params={{ projectId: task.projectId }} search={{ ansicht: 'abhaengigkeiten', netz: task.id }} className="mt-1 flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm font-medium text-[var(--color-accent-text)] hover:bg-zinc-100 dark:hover:bg-zinc-800">{t('graph.jump')}</Link>
    </div>
  );
}

function RepeatPop({ task, onOpen }: { task: TaskDto; onOpen: DetailOpen }) {
  const calendar=useRepeatCalendar(task.projectId);
  if (!task.repeat) return null;
  const next = nextDue(task, calendar.today,calendar.isHoliday);
  return (
    <Explain
      icon={<RepeatIcon className="size-4" aria-hidden />}
      title={repeatText(task.repeat)}
      text={[t(task.repeat.basis === 'done' ? 'meta.repeatDone' : 'meta.repeatDue'), next ? t('meta.repeatNext', { date: formatDue(next) }) : ''].filter(Boolean).join(' ')}
      action={{ label: t('meta.repeatEdit'), run: () => onOpen(task.id, 'details') }}
    />
  );
}

function PinPop({ task, onClose }: { task: TaskDto; onClose: () => void }) {
  const rights = useRights();
  return (
    <Explain
      icon={<Pin className="size-4" aria-hidden />}
      title={t('meta.pinTitle')}
      text={t('meta.pinText')}
      action={
        rights.guest
          ? undefined
          : {
              label: t('pin.off'),
              run: () => {
                setTaskPinned(task, false);
                onClose();
              },
            }
      }
    />
  );
}

function Explain({ icon, title, text, action }: { icon: React.ReactNode; title: string; text: string; action?: { label: string; run: () => void } }) {
  return (
    <div className="space-y-1 p-1">
      <p className="flex items-center gap-2 font-medium">
        {icon} {title}
      </p>
      <p className="text-zinc-600 dark:text-zinc-300">{text}</p>
      {action && <More label={action.label} run={action.run} />}
    </div>
  );
}

loadedPanels.add('MetaPopovers');
