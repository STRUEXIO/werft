import '../../i18n/deLazy.js';
import { useEffect, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AvailabilityDto } from '@werft/contracts';
import { formatDate, t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Button, Field, Input, Select } from '../../ui/ui.js';

const KEY = ['me', 'availability'];
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const toText = (m: number) => (m ? String(m / 60).replace('.', ',') : '0');
const toMinutes = (s: string) => {
  const n = Number(s.trim().replace(',', '.') || '0');
  return Number.isFinite(n) && n >= 0 && n <= 24 ? Math.round(n * 60) : null;
};

/** F11 (ADR 0289): own working hours per weekday and absences (only the kind, never a reason) */
export function Availability() {
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<AvailabilityDto>('/api/me/availability') });
  const [hours, setHours] = useState<string[]>(Array(7).fill('0'));
  const [busy, setBusy] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [kind, setKind] = useState<'full' | 'half'>('full');
  const d = q.data;
  useEffect(() => { if (d) setHours((d.pattern ?? [480, 480, 480, 480, 480, 0, 0]).map(toText)); }, [d]);
  async function run(fn: () => Promise<AvailabilityDto>) {
    setBusy(true);
    try {
      queryClient.setQueryData(KEY, await fn());
      void queryClient.invalidateQueries({ queryKey: ['capacity'] });
      return true;
    } catch (x) {
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
      return false;
    } finally {
      setBusy(false);
    }
  }
  function savePattern(e: FormEvent) {
    e.preventDefault();
    const minutes = hours.map(toMinutes);
    if (minutes.some((m) => m === null)) return void toast(t('avail.invalid'), { kind: 'error' });
    void run(() => api.put<AvailabilityDto>('/api/me/work-pattern', { opId: newOpId(), minutes })).then((ok) => ok && toast(t('avail.saved'), { kind: 'success' }));
  }
  function addAbsence(e: FormEvent) {
    e.preventDefault();
    if (!from) return;
    void run(() => api.post<AvailabilityDto>('/api/me/absences', { opId: newOpId(), id: newUuid(), from, to: to || from, kind })).then((ok) => { if (ok) { setFrom(''); setTo(''); } });
  }
  if (!d) return null;
  const total = hours.reduce((n, h) => n + (toMinutes(h) ?? 0), 0);
  return (
    <div className="space-y-6" data-availability="">
      <p className="text-sm text-zinc-500">{t('avail.intro')}</p>
      <form className="space-y-3" onSubmit={savePattern} data-work-pattern={d.pattern ? 'set' : 'unset'}>
        <fieldset>
          <legend className="text-sm font-medium">{t('avail.pattern')}</legend>
          <div className="mt-2 grid grid-cols-4 gap-2 sm:grid-cols-7">
            {DAYS.map((k, i) => (
              <Field key={k} label={t(`avail.day.${k}` as MessageKey)}>
                <Input value={hours[i]} inputMode="decimal" onChange={(e) => setHours(hours.map((h, j) => (j === i ? e.target.value : h)))} data-pattern-day={k} />
              </Field>
            ))}
          </div>
        </fieldset>
        <p className="text-xs text-zinc-500">{t('avail.total', { h: toText(total) })}{d.pattern ? '' : ` · ${t('avail.unset')}`}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" busy={busy} data-pattern-save="">{t('avail.save')}</Button>
          {d.pattern && <Button busy={busy} onClick={() => void run(() => api.put<AvailabilityDto>('/api/me/work-pattern', { opId: newOpId(), minutes: null }))}>{t('avail.clear')}</Button>}
        </div>
      </form>
      {d.calendarConnected && (
        <div className="space-y-1" data-calendar-absences="">
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" className="size-4" checked={d.fromCalendar} disabled={!d.pattern || busy} onChange={(e) => void run(() => api.put<AvailabilityDto>('/api/me/work-pattern', { opId: newOpId(), minutes: d.pattern, fromCalendar: e.target.checked }))} data-from-calendar="" />
            {t('avail.fromCalendar')}
          </label>
          <p className="text-xs text-zinc-500">{d.pattern ? t('avail.fromCalendarHint') : t('avail.fromCalendarNeedsPattern')}</p>
          {d.fromCalendar && d.calendarAbsences.length > 0 && (
            <p className="text-xs" data-calendar-days="">{t('avail.calendarDays', { days: d.calendarAbsences.map((a) => `${formatDate(a.day)}${a.kind === 'half' ? ` (${t('avail.half')})` : ''}`).join(', ') })}</p>
          )}
        </div>
      )}
      <div className="space-y-2">
        <h3 className="text-sm font-medium">{t('avail.absences')}</h3>
        {d.absences.length === 0 ? <p className="text-sm text-zinc-500">{t('avail.noAbsences')}</p> : (
          <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
            {d.absences.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-2 py-2 text-sm" data-absence={a.from}>
                <span className="min-w-0 flex-1">{a.from === a.to ? formatDate(a.from) : `${formatDate(a.from)} – ${formatDate(a.to)}`} · {t(a.kind === 'half' ? 'avail.half' : 'avail.full')}</span>
                <Button busy={busy} onClick={() => void run(() => api.del<AvailabilityDto>(`/api/me/absences/${a.id}`, { opId: newOpId() }))}>{t('avail.remove')}</Button>
              </li>
            ))}
          </ul>
        )}
        <form className="flex flex-wrap items-end gap-2" onSubmit={addAbsence}>
          <Field label={t('times.from')}><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} required data-absence-from="" /></Field>
          <Field label={t('times.to')}><Input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} /></Field>
          <Field label={t('avail.kind')}>
            <Select value={kind} onChange={(e) => setKind(e.target.value === 'half' ? 'half' : 'full')}>
              <option value="full">{t('avail.full')}</option>
              <option value="half">{t('avail.half')}</option>
            </Select>
          </Field>
          <Button type="submit" busy={busy} data-absence-add="">{t('avail.add')}</Button>
        </form>
        <p className="text-xs text-zinc-500">{t('avail.privacy')}</p>
      </div>
    </div>
  );
}

/** Switch in the workspace settings (admins) */
export function CapacitySwitchCard({ workspaceId }: { workspaceId: string }) {
  const key = ['capacity-switch', workspaceId];
  const today = new Date().toISOString().slice(0, 10);
  const q = useQuery({ queryKey: key, queryFn: () => api.get<{ enabled: boolean }>(`/api/workspaces/${workspaceId}/capacity?from=${today}&to=${today}`) });
  const [busy, setBusy] = useState(false);
  async function set(on: boolean) {
    setBusy(true);
    queryClient.setQueryData(key, { enabled: on });
    try {
      queryClient.setQueryData(key, await api.put<{ enabled: boolean }>(`/api/workspaces/${workspaceId}/capacity`, { opId: newOpId(), on }));
      void queryClient.invalidateQueries({ queryKey: ['capacity'] });
      void queryClient.invalidateQueries({ queryKey: ['task-effort'] });
    } catch (x) {
      queryClient.setQueryData(key, { enabled: !on });
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  if (!q.data) return null;
  return (
    <div className="space-y-2" data-capacity-switch={q.data.enabled ? 'on' : 'off'}>
      <h2 className="text-lg font-semibold">{t('capacity.switchTitle')}</h2>
      <p className="text-sm text-zinc-500">{t('capacity.switchIntro')}</p>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" className="size-4" checked={q.data.enabled} aria-busy={busy} onChange={(e) => void set(e.target.checked)} data-capacity-toggle="" />
        {t('capacity.switchLabel')}
      </label>
    </div>
  );
}
