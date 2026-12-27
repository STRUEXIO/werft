import { useState } from 'react';
import { isTimeZone, nextAgentStart, type AgentScheduleRule } from '@werft/domain';
import { locale, t } from '../../i18n/index.js';
import { Button } from '../../ui/ui.js';

type Props = {
  next: string | null;
  schedule: AgentScheduleRule | null;
  skipped: boolean;
  destination: string;
  busy: boolean;
  editable: boolean;
  canStart?: boolean;
  change: (rule: AgentScheduleRule | null, paused?: boolean) => void;
};

const week = [1, 2, 3, 4, 5, 6, 0];
const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const zones = [...new Set([localZone, 'UTC', ...(Intl.supportedValuesOf?.('timeZone') ?? ['Europe/Berlin'])])];

function label(day: number) {
  return new Date(Date.UTC(2023, 0, 1 + day)).toLocaleDateString(locale, { weekday: 'short', timeZone: 'UTC' });
}

function upcoming(next: Date, timeZone: string) {
  if (!isTimeZone(timeZone)) return t('agents.nextDaily', { time: next.toISOString().slice(0, 16).replace('T', ' ') }) + ' UTC · ' + timeZone;
  const time = next.toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone });
  return t('agents.nextDaily', { time }) + ' · ' + timeZone;
}

export function AgentSchedule({ next, schedule, skipped, destination, busy, editable, canStart = true, change }: Props) {
  const saved = schedule ?? (next ? { time: next.slice(11, 16), timeZone: 'UTC', weekdays: week } : null);
  const paused = !!saved && !next;
  const [time, setTime] = useState(saved?.time ?? '08:00');
  const [timeZone, setZone] = useState(saved?.timeZone ?? localZone);
  const [days, setDays] = useState(saved?.weekdays ?? week);
  const [editing, edit] = useState(false);
  const [resuming, resume] = useState(false);
  function begin(open = true) {
    setTime(saved?.time ?? '08:00');
    setZone(saved?.timeZone ?? localZone);
    setDays(saved?.weekdays ?? week);
    edit(open);
  }
  if (!saved && (!editable || !canStart)) return null;
  const rule = { time, timeZone, weekdays: week.filter(day => days.includes(day)) };
  const valid = days.length > 0 && time.length === 5 && isTimeZone(timeZone);
  return (
    <div className="grid w-full min-w-0 gap-2 rounded-lg border p-3 text-sm">
      {saved && !editing && (
        <>
          <strong>{saved.weekdays.map(label).join(' · ')}</strong>
          {next ? <span>{upcoming(new Date(next), saved.timeZone)}</span> : (
            <span>{t('agents.paused')} · {saved.time} · {saved.timeZone}</span>
          )}
          {skipped && <p role="status">{t('agents.skipped')}</p>}
        </>
      )}
      {editable && (editing ? (
        <>
          <fieldset className="min-w-0">
            <legend>{t('agents.weekdays')}</legend>
            <div className="mt-1 flex flex-wrap gap-1">
              {week.map(day => (
                <button key={day} type="button" aria-pressed={days.includes(day)}
                  className="min-h-10 min-w-10 rounded-lg border px-2 aria-pressed:bg-violet-700 aria-pressed:text-white"
                  onClick={() => setDays(days.includes(day) ? days.filter(d => d !== day) : [...days, day])}>
                  {label(day)}
                </button>
              ))}
            </div>
          </fieldset>
          <label>
            {t('agents.dailyTime')}
            <input type="time" className="ml-2 rounded-lg border bg-transparent p-2" value={time} onChange={(e) => setTime(e.target.value)} />
          </label>
          <label className="grid min-w-0 gap-1">
            {t('agents.zone')}
            <select className="w-full min-w-0 rounded-lg border bg-transparent p-2" value={timeZone} onChange={e => setZone(e.target.value)}>
              {(zones.includes(timeZone) ? zones : [timeZone, ...zones]).map(zone => <option key={zone}>{zone}</option>)}
            </select>
          </label>
          <strong className="break-words">{destination}</strong>
          <p aria-live="polite">{valid ? upcoming(nextAgentStart(rule), timeZone) : t('agents.chooseTime')}</p>
          <p>{t('agents.dailyWarning')}</p>
          <p className="text-xs">{t('agents.clockChange')}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={busy || !valid || (!paused && !canStart)} onClick={() => change(rule, paused)}>
              {t(paused ? 'agents.savePaused' : saved ? 'agents.saveSchedule' : 'agents.enableDaily')}</Button>
            <Button type="button" disabled={busy} onClick={() => begin(false)}>{t('common.cancel')}</Button>
          </div>
        </>
      ) : !saved ? (
        <Button type="button" disabled={busy} onClick={() => begin()}>{t('agents.setupDaily')}</Button>
      ) : resuming && paused ? (
        <>
          <strong>{destination}</strong>
          <p>{t('agents.dailyWarning')}</p>
          {valid && <p>{upcoming(nextAgentStart(saved), saved.timeZone)}</p>}
          <Button type="button" disabled={busy || !canStart || !valid} onClick={() => change(saved)}>{t('agents.confirmResume')}</Button>
          <Button type="button" disabled={busy} onClick={() => resume(false)}>{t('common.cancel')}</Button>
        </>
      ) : (
        <div className="flex flex-wrap gap-2">
          {paused ? (
            <Button type="button" disabled={busy || !canStart} onClick={() => resume(true)}>{t('agents.resume')}</Button>
          ) : (
            <Button type="button" disabled={busy} onClick={() => change(saved, true)}>{t('agents.pause')}</Button>
          )}
          <Button type="button" disabled={busy || (!paused && !canStart)} onClick={() => begin()}>{t('agents.editSchedule')}</Button>
          <Button type="button" disabled={busy} onClick={() => change(null)}>{t('agents.stopDaily')}</Button>
        </div>
      ))}
    </div>
  );
}
