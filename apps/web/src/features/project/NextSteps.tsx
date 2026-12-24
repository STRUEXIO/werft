import '../../i18n/deLazy.js';
import { lazy, Suspense, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { isSnoozed, msToLocalMidnight, showAgainOn } from './stepSnooze.js';
import { rememberReturn } from '../../platform/returnPath.js';
import { useNavigate } from '@tanstack/react-router';
import { BadgeCheck, CalendarClock, FileClock, Gavel, MessageSquareReply, MessagesSquare, PlayCircle, UserPlus, X } from 'lucide-react';
import type { NextStepDto, ProjectMemberDto } from '@werft/contracts';
import { daysBetween } from '@werft/domain';
import { formatDue, t, today, type MessageKey } from '../../i18n/index.js';
import { useMe, useNextSteps, useTask } from '../../platform/queries.js';
import { Popover } from '../../ui/Popover.js';

const PickerPanel = lazy(() => import('./PickerPanels.js'));


/* ---------- Personal reset (only in this browser, does not change project state) ---------- */

const listeners = new Set<() => void>();
let version = 0;
const storeKey = (me: string, pid: string) => `werft.steps.${me}.${pid}`;
function readSnoozed(me: string, pid: string): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(storeKey(me, pid)) ?? '{}') as Record<string, string>;
  } catch {
    return {};
  }
}
export function snoozeStep(me: string, pid: string, key: string) {
  // F05: saves the local day on which the step appears again (exclusively)
  const now = today();
  const all = Object.fromEntries(Object.entries(readSnoozed(me, pid)).filter(([, d]) => isSnoozed(d, now)));
  all[key] = showAgainOn(now);
  try {
    localStorage.setItem(storeKey(me, pid), JSON.stringify(all));
  } catch {
    /* without memory: only for this session */
  }
  version++;
  for (const l of listeners) l();
}
export function useSnoozedSteps(me: string, pid: string) {
  const v = useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => version,
  );
  // F05: At midnight, when returning to the app and rechecking with focus – without reloading
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let timer = 0;
    const arm = () => {
      window.clearTimeout(timer);
      // `today()` is cached for 30 s – counting again shortly after midnight
      timer = window.setTimeout(() => (setTick((x) => x + 1), arm()), msToLocalMidnight() + 31_000);
    };
    const wake = () => {
      if (document.visibilityState === 'visible') (setTick((x) => x + 1), arm());
    };
    arm();
    window.addEventListener('focus', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  }, []);
  const now = today();
  return useMemo(() => {
    const all = readSnoozed(me, pid);
    return new Set(Object.entries(all).filter(([, d]) => isSnoozed(d, now)).map(([k]) => k));
  }, [me, pid, v, now, tick]); // eslint-disable-line react-hooks/exhaustive-deps
}

const ICON = { approval: BadgeCheck, decide: Gavel, feedback: MessagesSquare, reply: MessageSquareReply, ready: PlayCircle, version: FileClock, unassigned: UserPlus, decision: Gavel, due: CalendarClock } as const;

/**
 * Approval 0.58 F03: all events of a line just in a row – event first ("due today"), then the other reasons of
 * the same content.
 */
export function stepReasons(s: NextStepDto, now = today()): string[] {
  const out: string[] = [];
  if (s.due && s.kind !== 'due') {
    const d = daysBetween(now, s.due);
    out.push(d < 0 ? t('steps.reason.overdue', { when: formatDue(s.due) }) : d === 0 ? t('steps.reason.today') : d === 1 ? t('steps.reason.tomorrow') : t('steps.reason.dueOn', { when: formatDue(s.due) }));
  }
  for (const k of s.also ?? []) if (k !== 'due') out.push(t(`steps.reason.${k}` as MessageKey, { n: s.n ?? 0 }));
  return out;
}

/** Sentence with occasion – each recommendation explains why it is there */
export function stepText(s: NextStepDto): string {
  const v = { title: s.target.title, n: s.n ?? 0, v: s.version ?? 0, c: s.current ?? 0, when: s.due ? formatDue(s.due) : '' };
  if (s.kind === 'feedback' && s.n === 1) return t('steps.feedback1', v);
  return t(`steps.${s.kind}` as MessageKey, v);
}

/**
 * Project Island W12: “Your next steps” – few justified entries with direct action, rest behind “Show all”. The
 * list is counted by the server (rights, area, guest scope); updated live as soon as the situation is solved.
 */
export function NextSteps({
  projectId,
  members,
  area = 'alle',
  onOpenTask,
  limit = 4,
  title,
  bare,
}: {
  projectId: string;
  members: ProjectMemberDto[];
  area?: string;
  onOpenTask: (id: string) => void;
  limit?: number;
  /** own headline (guest entry) – otherwise “important now” */
  title?: string;
  /** without own card (embedded in the guest entry) */
  bare?: boolean;
}) {
  const q = useNextSteps(projectId, area);
  const me = useMe().data?.user.id ?? '';
  const snoozed = useSnoozedSteps(me, projectId);
  const [all, setAll] = useState(false);
  const navigate = useNavigate();
  const items = (q.data?.items ?? []).filter((s) => !snoozed.has(s.key));
  if (!items.length) return null;
  const shown = all ? items : items.slice(0, limit);
  const open = (s: NextStepDto) => {
    const x = s.target;
    if (x.kind === 'task') return onOpenTask(x.id);
    rememberReturn(projectId);
    if (x.kind === 'page') void navigate({ to: '/p/$projectId/notizen', params: { projectId }, search: { seite: x.id } });
    else if (x.kind === 'file') void navigate({ to: '/p/$projectId/dateien', params: { projectId }, search: { ...(x.folderId ? { ordner: x.folderId } : {}), datei: x.id } });
    else if (x.kind === 'decision') void navigate({ to: '/p/$projectId/freigaben', params: { projectId }, search: { entscheidung: x.id } });
    else void navigate({ to: '/p/$projectId/gespraeche', params: { projectId }, search: { thema: x.id } });
  };
  return (
    <section aria-label={title ?? t('steps.title')} data-next-steps="" className={bare ? '' : 'work-surface'}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold text-zinc-600 dark:text-zinc-400">{title ?? t('steps.title')}</h2>
        {/* 0.155 (ADR 0157): personal recommendation – distinguishable from the common cards (“For all in the project”) */}
        {!title && (
          <span className="rounded-full bg-[var(--color-accent)]/10 px-2 py-0.5 text-xs text-[var(--color-accent-text)]" data-steps-personal="">
            {t('steps.personal')}
          </span>
        )}
      </div>
      {!title && <p className="mb-2 text-xs text-zinc-500">{t('steps.sub')}</p>}
      <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
        {shown.map((s) => {
          const Icon = ICON[s.kind];
          const reasons = stepReasons(s);
          const assign = (s.kind === 'unassigned' || !!s.also?.includes('unassigned')) && s.canAct;
          return (
            <li key={s.key} data-step={s.kind} data-also={s.also?.join(' ') || undefined} className="flex items-start gap-2 py-2">
              <Icon className={`mt-3 size-4 shrink-0 ${s.rank === 0 ? 'text-[var(--color-accent-text)]' : s.rank === 1 ? 'text-amber-700 dark:text-amber-400' : 'text-zinc-500'}`} aria-hidden />
              {/* Stage E (S8): on the narrow screen, the action is under the sentence, not next to it */}
              <div className="min-w-0 flex-1 sm:flex sm:items-center sm:gap-2">
                <button type="button" onClick={() => open(s)} className="min-h-10 w-full min-w-0 py-1 text-left text-sm hover:underline sm:flex-1">
                  {stepText(s)}
                  {reasons.length > 0 && (
                    <span data-reasons="" className="mt-0.5 block text-xs font-medium text-amber-800 no-underline dark:text-amber-300">
                      {reasons.join(' · ')}
                    </span>
                  )}
                </button>
                {/* F03: the leading action (e.g. “checking”) and – in the absence of competence – “choose competent” */}
                {s.kind !== 'unassigned' && (
                  <button type="button" onClick={() => open(s)} className="hidden min-h-10 shrink-0 rounded-lg px-2 text-xs font-medium text-[var(--color-accent-text)] hover:bg-zinc-100 sm:block dark:hover:bg-zinc-800">
                    {t(`steps.action.${s.kind}` as MessageKey)}
                  </button>
                )}
                {assign ? (
                  <AssignStep projectId={projectId} taskId={s.target.id} title={s.target.title} members={members} />
                ) : (
                  s.kind === 'unassigned' && (
                    <button type="button" onClick={() => open(s)} className="hidden min-h-10 shrink-0 rounded-lg px-2 text-xs font-medium text-[var(--color-accent-text)] hover:bg-zinc-100 sm:block dark:hover:bg-zinc-800">
                      {t('steps.action.unassigned')}
                    </button>
                  )
                )}
              </div>
              <button
                type="button"
                onClick={() => snoozeStep(me, projectId, s.key)}
                aria-label={t('steps.later', { title: s.target.title })}
                title={t('steps.laterHint')}
                className="grid size-10 shrink-0 place-items-center rounded-lg text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800"
              >
                <X className="size-4" aria-hidden />
              </button>
            </li>
          );
        })}
      </ul>
      {items.length > limit && (
        <button type="button" onClick={() => setAll((x) => !x)} aria-expanded={all} className="mt-1 min-h-10 rounded-lg px-2 text-sm font-medium text-[var(--color-accent-text)] hover:bg-zinc-100 dark:hover:bg-zinc-800">
          {all ? t('steps.less') : t('steps.all', { n: items.length })}
        </button>
      )}
    </section>
  );
}

/** “Responsibility assigned directly” – same selection window as the task, loaded only when opened */
function AssignStep({ projectId, taskId, title, members }: { projectId: string; taskId: string; title: string; members: ProjectMemberDto[] }) {
  const [open, setOpen] = useState(false);
  const task = useTask(projectId, open ? taskId : undefined).data;
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      label={t('picker.people')}
      anchor={
        <button type="button" onClick={() => setOpen(true)} aria-label={t('attention.assign', { title })} className="flex min-h-10 shrink-0 items-center gap-1 rounded-lg px-2 text-xs font-medium text-[var(--color-accent-text)] hover:bg-zinc-100 dark:hover:bg-zinc-800">
          <UserPlus className="size-3.5" aria-hidden /> {t('attention.assignShort')}
        </button>
      }
    >
      {open && task && (
        <Suspense fallback={null}>
          <PickerPanel kind="people" task={task} members={members} labels={[]} onDone={() => setOpen(false)} />
        </Suspense>
      )}
    </Popover>
  );
}
