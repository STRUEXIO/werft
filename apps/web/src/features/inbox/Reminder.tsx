import '../../i18n/deLazy.js';
import { useState } from 'react';
import { AlarmClock, Trash2 } from 'lucide-react';
import { formatAt, t, type MessageKey } from '../../i18n/index.js';
import { useReminder } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Popover } from '../../ui/Popover.js';
import { Button, Input } from '../../ui/ui.js';
import { reminderPresets, setReminder } from './notifyActions.js';

/** “Remember later” (P23) in the task details – personally, next to “Following” */
export function ReminderButton({ projectId, taskId }: { projectId: string; taskId: string }) {
  const q = useReminder(projectId, taskId);
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState('');
  const active = q.data?.reminder ?? null;
  function choose(at: Date) {
    setReminder(projectId, taskId, at);
    setOpen(false);
    setCustom('');
    toast(t('reminder.saved', { when: formatAt(at.toISOString()) }));
  }
  const anchor = (
    <Button variant="ghost" onClick={() => setOpen(true)} aria-label={active ? t('reminder.set', { when: formatAt(active.remindAt) }) : t('reminder.button')} aria-haspopup="dialog">
      <AlarmClock className={`size-4 ${active ? 'text-[var(--color-accent-text)]' : ''}`} aria-hidden />
      <span className="text-sm">{active ? formatAt(active.remindAt) : t('reminder.button')}</span>
    </Button>
  );
  return (
    <Popover open={open} onOpenChange={setOpen} anchor={anchor} label={t('reminder.menu')}>
      <div className="space-y-1">
        {active && (
          <div className="flex items-center gap-2 px-2 pb-1">
            <span className="min-w-0 flex-1 text-sm font-medium">{t('reminder.set', { when: formatAt(active.remindAt) })}</span>
            <button
              type="button"
              aria-label={t('reminder.remove')}
              onClick={() => (setReminder(projectId, taskId, null), setOpen(false))}
              className="grid size-10 place-items-center rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
            >
              <Trash2 className="size-4" aria-hidden />
            </button>
          </div>
        )}
        {reminderPresets().map((p) => (
          <button key={p.key} type="button" onClick={() => choose(p.at)} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-2 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800">
            <span className="flex-1">{t(`reminder.${p.key}` as MessageKey)}</span>
            <span className="text-xs text-zinc-500">{formatAt(p.at.toISOString())}</span>
          </button>
        ))}
        <form
          className="flex items-center gap-2 border-t border-zinc-200 px-2 pt-2 dark:border-zinc-800"
          onSubmit={(e) => {
            e.preventDefault();
            const at = new Date(custom);
            if (!custom || Number.isNaN(at.getTime()) || at.getTime() < Date.now()) return;
            choose(at);
          }}
        >
          <Input type="datetime-local" value={custom} onChange={(e) => setCustom(e.target.value)} aria-label={t('reminder.customLabel')} className="min-w-0 flex-1" />
          <Button type="submit" variant="secondary" disabled={!custom}>
            {t('reminder.save')}
          </Button>
        </form>
        <p className="px-2 pt-1 text-xs text-zinc-500">{t('reminder.hint')}</p>
      </div>
    </Popover>
  );
}

/** Briefing AF25: same reminder times without their own button (entrance) */
export function ReminderChoices({ projectId, taskId, onDone }: { projectId: string; taskId: string; onDone: () => void }) {
  return (
    <div className="space-y-1">
      {reminderPresets().map((p) => (
        <button
          key={p.key}
          type="button"
          onClick={() => {
            setReminder(projectId, taskId, p.at);
            toast(t('reminder.saved', { when: formatAt(p.at.toISOString()) }));
            onDone();
          }}
          className="flex min-h-10 w-full items-center gap-2 rounded-lg px-2 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800"
        >
          <span className="flex-1">{t(`reminder.${p.key}` as MessageKey)}</span>
          <span className="text-xs text-zinc-500">{formatAt(p.at.toISOString())}</span>
        </button>
      ))}
    </div>
  );
}
