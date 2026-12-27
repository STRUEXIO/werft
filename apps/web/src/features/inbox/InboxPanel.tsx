import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Bot, CircleAlert, AlarmClock, Check, CheckSquare, ChevronLeft, Settings } from 'lucide-react';
import type { NotificationDto } from '@werft/contracts';
import { formatWhen, t, type MessageKey } from '../../i18n/index.js';
import { useNotifications } from '../../platform/queries.js';
import { Button } from '../../ui/ui.js';
import { markRead } from '../project/collabActions.js';
import { Avatar } from '../project/Pickers.js';
import { NotifySettings } from './NotifySettings.js';
import { ReminderChoices } from './Reminder.js';
import { Popover } from '../../ui/Popover.js';
import { api } from '../../platform/api.js';
import { toast } from '../../platform/toast.js';
import { offerUndo } from '../../platform/undo.js';
import { reopenTask, setCompleted } from '../project/taskActions.js';
import type { TaskDto } from '@werft/contracts';

/** Entrance: List and settings – loaded separately, only when opened */
export default function InboxBody({ onClose }: { onClose: () => void }) {
  const [settings, setSettings] = useState(false);
  if (settings)
    return (
      <div className="space-y-4">
        <Button variant="ghost" onClick={() => setSettings(false)}>
          <ChevronLeft className="size-4" aria-hidden />
          {t('notify.back')}
        </Button>
        <h3 className="text-base font-semibold">{t('notify.settings')}</h3>
        <NotifySettings />
      </div>
    );
  return <InboxList onClose={onClose} onSettings={() => setSettings(true)} />;
}

function InboxList({ onClose, onSettings }: { onClose: () => void; onSettings: () => void }) {
  const q = useNotifications(true);
  const navigate = useNavigate();
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  const unread = q.data?.pages[0]?.unread ?? 0;

  function go(n: NotificationDto) {
    if (!n.readAt) markRead([n.id]);
    onClose();
    if (n.targetPath?.startsWith('/#chat=')) { location.hash = n.targetPath.slice(1); window.dispatchEvent(new HashChangeEvent('hashchange')); }
    else if (n.targetPath) void navigate({ to: n.targetPath as '/' });
    else if (n.journalId) void navigate({ to: '/p/$projectId/journal', params: { projectId: n.projectId }, search: { eintrag: n.journalId } });
    else if (n.topicId) void navigate({ to: '/p/$projectId/gespraeche', params: { projectId: n.projectId }, search: { thema: n.topicId } });
    else if (n.messageId) void navigate({ to: '/p/$projectId/gespraeche', params: { projectId: n.projectId }, search: { ansicht: 'chat', nachricht: n.messageId } });
    else if (n.pageId) void navigate({ to: '/p/$projectId/notizen', params: { projectId: n.projectId }, search: { seite: n.pageId } });
    else if (n.pollId) void navigate({ to: '/p/$projectId/abstimmungen', params: { projectId: n.projectId }, search: { abstimmung: n.pollId } });
    else if (n.shiftId) void navigate({ to: '/p/$projectId/einsaetze', params: { projectId: n.projectId }, search: { einsatz: n.shiftId } });
    else if (n.eventId) void navigate({ to: '/p/$projectId/termine', params: { projectId: n.projectId }, search: { termin: n.eventId } });
    else if (n.decisionId) void navigate({ to: '/p/$projectId/freigaben', params: { projectId: n.projectId }, search: { entscheidung: n.decisionId } });
    else if (n.intakeId) void navigate({ to: '/p/$projectId/eingang', params: { projectId: n.projectId }, search: { vorgang: n.intakeId } });
    else if (n.fileId) void navigate({ to: '/p/$projectId/dateien', params: { projectId: n.projectId }, search: { datei: n.fileId } });
    else void navigate({ to: '/p/$projectId', params: { projectId: n.projectId }, search: n.taskId ? { aufgabe: n.taskId, aufgabenbereich: n.kind === 'comment' || n.kind === 'mention' ? 'kommentare' : undefined } : {} });
  }

  if (q.isPending) return <p className="text-sm text-zinc-500">{t('common.loading')}</p>;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {unread > 0 && (
          <Button variant="ghost" onClick={() => markRead('all')}>
            {t('inbox.allRead')}
          </Button>
        )}
        <span className="flex-1" />
        <Button variant="ghost" onClick={onSettings}>
          <Settings className="size-4" aria-hidden />
          {t('notify.settings')}
        </Button>
      </div>
      {items.length === 0 && <p className="text-sm text-zinc-500">{t('inbox.empty')}</p>}
      <ul className="space-y-1">
        {items.map((n) => (
          <li key={n.id} className={`rounded-xl ${n.readAt ? '' : 'bg-orange-50 dark:bg-orange-950/40'}`} data-notification={n.id}>
            <button
              type="button"
              onClick={() => go(n)}
              className="flex w-full gap-3 rounded-xl p-2 text-left hover:bg-zinc-100 dark:hover:bg-zinc-900"
            >
              {n.kind === 'agent_review' ? (
                <Bot aria-hidden className="size-6 shrink-0 text-violet-600 dark:text-violet-300" />
              ) : n.kind === 'agent_failed' ? (
                <CircleAlert aria-hidden className="size-6 shrink-0 text-red-600 dark:text-red-300" />
              ) : n.kind === 'reminder' ? (
                <span aria-hidden className="grid size-6 shrink-0 place-items-center rounded-full bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-100">
                  <AlarmClock className="size-3.5" />
                </span>
              ) : (
                <Avatar name={n.actorName ?? '?'} image={n.actorImage} />
              )}
              <span className="min-w-0 flex-1">
                <span className={`block text-sm ${n.readAt ? '' : 'font-semibold'}`}>{t(`inbox.${n.kind}` as MessageKey, { actor: n.actorName ?? t('activity.someone') })}</span>
                <span className="block truncate text-sm">
                  „{n.title}“ <span className="text-zinc-500">· {n.projectName}</span>
                </span>
                {n.excerpt && <span className="block truncate text-xs text-zinc-500">{n.excerpt}</span>}
                <span className="block text-xs text-zinc-500">{formatWhen(n.createdAt)}</span>
              </span>
              {!n.readAt && <span aria-hidden className="mt-2 size-2 shrink-0 rounded-full bg-[var(--color-accent)]" />}
            </button>
            <EntryActions n={n} />
          </li>
        ))}
      </ul>
      {q.hasNextPage && (
        <Button variant="ghost" onClick={() => void q.fetchNextPage()} busy={q.isFetchingNextPage}>
          {t('inbox.more')}
        </Button>
      )}
    </div>
  );
}

/**
 * Briefing AF25: direct, separate actions – “Done” (only if the task is now open and you are allowed to edit
 * it; rechecked before running), “Remember later” and “Read”.
 */
function EntryActions({ n }: { n: NotificationDto }) {
  const [later, setLater] = useState(false);
  const task = n.task;
  const taskKinds = n.taskId && !n.pageId && !n.topicId && !n.messageId && !n.fileId;
  if (!taskKinds && n.readAt) return null;
  const btn = 'flex min-h-9 items-center gap-1 rounded-lg px-2 text-xs font-medium text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800';
  async function complete() {
    try {
      const fresh = await api.get<TaskDto>(`/api/tasks/${n.taskId}`);
      if (fresh.completedAt) return void toast(t('inbox.alreadyDone', { title: fresh.title }));
      const done = setCompleted(fresh, true);
      if (!n.readAt) markRead([n.id]);
      offerUndo(t('inbox.doneNamed', { title: fresh.title }), [{ done, revert: () => reopenTask(fresh) }]);
    } catch {
      toast(t('inbox.taskGone'), { kind: 'error' });
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-1 px-2 pb-1 pl-8">
      {taskKinds && task?.canComplete && (
        <button type="button" className={btn} onClick={() => void complete()} aria-label={t('inbox.completeNamed', { title: n.title })}>
          <CheckSquare className="size-3.5" aria-hidden /> {t('inbox.complete')}
        </button>
      )}
      {taskKinds && task?.open && (
        <Popover
          open={later}
          onOpenChange={setLater}
          label={t('reminder.menu')}
          anchor={
            <button type="button" className={btn} onClick={() => setLater(true)} aria-label={t('inbox.laterNamed', { title: n.title })} aria-haspopup="dialog">
              <AlarmClock className="size-3.5" aria-hidden /> {t('inbox.later')}
            </button>
          }
        >
          {later && <ReminderChoices projectId={n.projectId} taskId={n.taskId!} onDone={() => setLater(false)} />}
        </Popover>
      )}
      {!n.readAt && (
        <button type="button" className={btn} onClick={() => markRead([n.id])} aria-label={t('inbox.readNamed', { title: n.title })}>
          <Check className="size-3.5" aria-hidden /> {t('inbox.read')}
        </button>
      )}
    </div>
  );
}
