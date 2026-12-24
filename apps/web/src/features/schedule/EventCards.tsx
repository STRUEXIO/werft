import { useContentDrag } from '../areas/ContentAreaDrag.js';
import { stepAttrs } from '../../ui/ListStepper.js';
import { ContentInlineMenu } from '../areas/ContentAreaMenuItem.js';
import '../../i18n/deLazy.js';
import { CheckSquare, Clock, MapPin, Repeat, Video } from 'lucide-react';
import type { ProjectEventDto, ProjectMemberDto } from '@werft/contracts';
import { meetingLink } from '@werft/domain';
import { t, locale } from '../../i18n/index.js';
import { useLinks } from '../../platform/queries.js';
import { AvatarStack } from '../../ui/ViewSwitch.js';
import { AreaOriginChip } from '../areas/areaOrigin.js';

/**
 * ADR 0250: Termine als Karten. Datumsblock in Projektfarbe, Uhrzeit, Ort oder Online-Beitritt, Belegung als Balken,
 * Beteiligte als Avatarstapel, Abstand zu heute und Zahl der Aufgaben. Vergangenes und Abgesagtes tritt zurück.
 */
const wd = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
const mon = new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' });
const at = (day: string) => new Date(`${day}T00:00:00Z`);

export function DateBlock({ day, size = 'md', muted }: { day: string | null; size?: 'sm' | 'md'; muted?: boolean }) {
  const box = size === 'sm' ? 'w-11 rounded-lg py-0.5' : 'w-16 rounded-xl py-2';
  const tone = muted ? 'bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400' : 'bg-[var(--color-accent)] text-white shadow-sm';
  if (!day)
    return (
      <span className={`${box} grid shrink-0 place-items-center border border-dashed border-zinc-300 text-zinc-400 dark:border-zinc-700`} aria-hidden data-date-block="">
        <Clock className={size === 'sm' ? 'size-4' : 'size-6'} />
      </span>
    );
  const d = at(day);
  return (
    <span className={`${box} ${tone} flex shrink-0 flex-col items-center leading-none`} aria-hidden data-date-block="">
      <span className={`${size === 'sm' ? 'text-[9px]' : 'text-[11px]'} font-medium uppercase opacity-90`}>{wd.format(d)}</span>
      <span className={`${size === 'sm' ? 'text-base' : 'text-2xl'} font-bold tabular-nums`}>{d.getUTCDate()}</span>
      <span className={`${size === 'sm' ? 'text-[9px]' : 'text-[11px]'} uppercase opacity-90`}>{mon.format(d)}</span>
    </span>
  );
}

/** „heute“, „morgen“, „in 5 Tagen“, „vor 3 Tagen“ – ganze Kalendertage */
export function relDay(day: string | null, today: string, end?: string | null): string | null {
  if (!day) return null;
  if (day < today && end && end >= today) return t('events.running');
  const n = Math.round((at(day).getTime() - at(today).getTime()) / 86_400_000);
  if (n === 0) return t('lobby.todayWord');
  if (n === 1) return t('lobby.tomorrowWord');
  if (n > 1) return t('lobby.inDays', { n });
  return t('events.daysAgo', { n: -n });
}

function timeOf(e: ProjectEventDto) {
  if (!e.startDay) return t('events.noDate');
  if (e.allDay) return e.endDay && e.endDay !== e.startDay ? `${t('events.allDay')} · ${t('events.dayCount', { n: Math.round((at(e.endDay).getTime() - at(e.startDay).getTime()) / 86_400_000) + 1 })}` : t('events.allDay');
  return `${e.startTime}–${e.endTime}`;
}

function TaskCount({ projectId, eventId }: { projectId: string; eventId: string }) {
  const q = useLinks(projectId, 'event', eventId);
  const tasks = (q.data?.items ?? []).filter((x) => x.kind === 'task');
  if (!tasks.length) return null;
  const done = tasks.filter((x) => x.done).length;
  return (
    <span className="inline-flex items-center gap-1" title={t('events.taskProgress', { done, n: tasks.length })} data-event-task-count="">
      <CheckSquare className="size-3.5" aria-hidden /> {done}/{tasks.length}
    </span>
  );
}

export function EventCard({ pid, event: e, today, members, me, onOpen, canWrite }: { pid: string; event: ProjectEventDto; today: string; members: ProjectMemberDto[]; me: string; onOpen: () => void; canWrite: boolean }) {
  const drag = useContentDrag({kind:'event',projectId:pid,item:e}, canWrite);
  const past = !!e.endDay && e.endDay < today;
  const cancelled = e.state === 'cancelled';
  const muted = past || cancelled;
  const people = [...new Set([...e.responsibleIds, ...e.attendees.map((a) => a.userId)])].map((id) => members.find((m) => m.userId === id)).filter((m): m is ProjectMemberDto => !!m).map((m) => ({ id: m.userId, name: m.name, src: m.image ?? null }));
  const seats = e.seats.confirmed;
  const fill = e.capacity ? Math.min(1, seats / e.capacity) : 0;
  const link = meetingLink(e.onlineUrl);
  const mine = e.attendees.find((a) => a.userId === me);
  const rel = relDay(e.startDay, today, e.endDay);
  return (
    <li onDragStart={e => e.preventDefault()} ref={drag.setNodeRef} className={`group flex flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-sm transition hover:-translate-y-0.5 hover:shadow-md motion-reduce:transform-none dark:border-zinc-800 dark:bg-zinc-950 ${muted ? 'opacity-70' : ''}`} data-event-card={e.id} data-event-state={e.state}>
      <button type="button" {...drag.listeners} onClick={onOpen} className="flex flex-1 flex-col gap-3 p-4 text-left" data-event-row={e.id} {...stepAttrs('event', e.id)}>
        <span className="flex items-start gap-3">
          <DateBlock day={e.startDay} muted={muted} />
          <span className="min-w-0 flex-1 space-y-1">
            <span className="flex flex-wrap items-center gap-1 text-xs">
              {rel && <span className={`rounded-full px-2 py-0.5 font-medium ${!past && (rel === t('lobby.todayWord') || rel === t('lobby.tomorrowWord')) ? 'bg-[var(--color-accent)]/15 text-[var(--color-accent-text)]' : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300'}`}>{rel}</span>}
              {cancelled && <span className="rounded-full bg-red-100 px-2 py-0.5 font-medium text-red-800 dark:bg-red-950 dark:text-red-300">{t('events.cancelled')}</span>}
              {e.state === 'completed' && <span className="rounded-full bg-zinc-100 px-2 py-0.5 font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">{t('events.completed')}</span>}
              <AreaOriginChip areaId={e.areaId} static className="max-w-32" />
              {e.series && <Repeat className="size-3.5 text-zinc-400" aria-label={t('events.seriesOf', { i: e.series.index, n: e.series.count })} />}
            </span>
            <span className={`line-clamp-2 block font-semibold break-words group-hover:underline ${cancelled ? 'text-zinc-500 line-through' : ''}`}>{e.title}</span>
            <span className="flex items-center gap-1 text-sm text-zinc-700 dark:text-zinc-300">
              <Clock className="size-3.5 shrink-0 text-zinc-400" aria-hidden /> {timeOf(e)}
            </span>
            {(e.location || link) && (
              <span className="flex min-w-0 items-center gap-1 text-sm text-zinc-600 dark:text-zinc-400">
                {e.location ? <MapPin className="size-3.5 shrink-0 text-zinc-400" aria-hidden /> : <Video className="size-3.5 shrink-0 text-zinc-400" aria-hidden />}
                <span className="truncate">{e.location ?? link?.provider ?? link?.host}</span>
              </span>
            )}
          </span>
        </span>
        {e.capacity != null && (
          <span className="block space-y-1" data-event-seats="">
            <span className="flex justify-between text-xs text-zinc-500">
              <span>{t('events.seatsShort')}</span>
              <span className="tabular-nums">
                {seats}/{e.capacity}
                {e.seats.waitlist > 0 && ` · +${e.seats.waitlist}`}
              </span>
            </span>
            <span className="block h-1.5 overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
              <span className={`block h-full rounded-full ${fill >= 1 ? 'bg-amber-500' : 'bg-[var(--color-accent)]'}`} style={{ width: `${Math.round(fill * 100)}%` }} />
            </span>
          </span>
        )}
        <span className="mt-auto flex items-center justify-between gap-2 text-xs text-zinc-500">
          <AvatarStack people={people} />
          <span className="flex items-center gap-3">
            <TaskCount projectId={pid} eventId={e.id} />
            {mine && e.state === 'scheduled' && <span className="font-medium">{t(`events.resp.${mine.response}`)}</span>}
          </span>
        </span>
      </button>
      {link && !muted && e.onlineUrl && (
        <a href={e.onlineUrl} target="_blank" rel="noopener noreferrer" className="flex min-h-11 items-center gap-1 border-t border-zinc-100 px-4 text-sm font-medium text-[var(--color-accent-text)] hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-900" data-event-join="">
          <Video className="size-4" aria-hidden /> {link.known ? t('online.joinKnown', { provider: link.provider }) : t('online.join', { host: link.host })}
        </a>
      )}
      <ContentInlineMenu className="self-end px-2 pb-2" available={canWrite} content={{kind:'event',projectId:pid,item:e}} />
    </li>
  );
}
