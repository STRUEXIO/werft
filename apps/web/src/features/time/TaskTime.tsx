import { useEffect, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Clock, Play, Square } from 'lucide-react';
import type { TaskDto, TimeOverviewDto } from '@werft/contracts';
import { todayIn } from '@werft/domain';
import { t } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { toast } from '../../platform/toast.js';
import { Button, Input } from '../../ui/ui.js';
import { formatMinutes, parseDuration, reloadTime, timeKey } from './timeShared.js';

const fail = (e: unknown) => toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });

/** ADR 0085: Zeit an der Aufgabe – eigener Timer und schnelle Buchung; Summe der eigenen Zeiten (Leitung: aller) */
export function TaskTime({ task }: { task: TaskDto }) {
  const pid = task.projectId;
  const q = useQuery({ queryKey: timeKey(pid, 'task', task.id), queryFn: () => api.get<TimeOverviewDto>(`/api/projects/${pid}/time?from=2000-01-01&to=2100-01-01&task=${task.id}`) });
  const [dur, setDur] = useState('');
  const [, tick] = useState(0);
  useEffect(() => {
    const i = setInterval(() => tick((x) => x + 1), 30000);
    return () => clearInterval(i);
  }, []);
  const timer = q.data?.timer;
  const here = timer?.taskId === task.id;
  const total = (q.data?.entries ?? []).reduce((s, e) => s + e.minutes, 0);
  async function start() {
    try {
      await api.post(`/api/projects/${pid}/timer/start`, { opId: newOpId(), taskId: task.id, ...(timer && !here ? { switch: true } : {}) });
      reloadTime(pid);
    } catch (x) {
      fail(x);
    }
  }
  async function stop() {
    try {
      const r = await api.post<{ entry: { minutes: number } | null }>(`/api/projects/${pid}/timer/stop`, { opId: newOpId() });
      if (r.entry) toast(t('time.stopped', { d: formatMinutes(r.entry.minutes) }));
      reloadTime(pid);
    } catch (x) {
      fail(x);
    }
  }
  async function add(e: FormEvent) {
    e.preventDefault();
    const minutes = parseDuration(dur);
    if (!minutes) return toast(t('time.badDuration'), { kind: 'error' });
    try {
      await api.post(`/api/projects/${pid}/time`, { opId: newOpId(), id: newUuid(), day: todayIn('Europe/Berlin'), minutes, taskId: task.id });
      setDur('');
      reloadTime(pid);
    } catch (x) {
      fail(x);
    }
  }
  const running = here && timer ? Math.max(0, Math.floor((Date.now() - new Date(timer.startedAt).getTime()) / 60000)) : null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" data-task-time="">
      <Clock className="size-4 text-zinc-500" aria-hidden />
      <span className="text-zinc-600 tabular-nums dark:text-zinc-400" data-task-time-total="">
        {t(q.data?.lead ? 'time.taskTotalAll' : 'time.taskTotal', { d: formatMinutes(total) })}
      </span>
      {running !== null ? (
        <Button variant="ghost" onClick={() => void stop()} data-timer-stop="">
          <Square className="size-4" aria-hidden /> {t('time.stopAt', { d: formatMinutes(running) })}
        </Button>
      ) : (
        <Button variant="ghost" onClick={() => void start()} data-timer-start="">
          <Play className="size-4" aria-hidden /> {t(timer ? 'time.switchHere' : 'time.start')}
        </Button>
      )}
      <form onSubmit={(e) => void add(e)} className="flex items-center gap-1">
        <Input value={dur} onChange={(e) => setDur(e.target.value)} placeholder="1:30" aria-label={t('time.durationLabel')} className="w-20" />
        <Button type="submit" variant="ghost">
          {t('time.book')}
        </Button>
      </form>
    </div>
  );
}
