import type { BookingDto, ResourceDto, ShiftDto } from '@werft/contracts';
import { locale, t } from '../../i18n/index.js';
import { InsightStrip, Insight } from '../../ui/Insights.js';
import { ACCENT_FROM, ACCENT_SOFT, Columns, Num, Ring } from '../../ui/charts.js';

const staffed = (s: ShiftDto) => s.state === 'assigned' || s.state === 'confirmed';
const OPEN = '#f87171';

/**
 * ADR 0246: the shown week at a glance (planners only) – staffing ring, shifts per day (confirmed / assigned / open) and
 * the week's bookings per resource as a small grid. Data = what the tool already loaded (same area filter).
 */
export function ResourceInsights({ shifts, days, resources, bookings, onClarify }: { shifts: ShiftDto[]; days: string[]; resources: ResourceDto[]; bookings: BookingDto[]; onClarify: () => void }) {
  const used = resources.filter((r) => !r.archived && bookings.some((b) => b.resourceId === r.id && b.state !== 'cancelled')).slice(0, 5);
  if (!shifts.length && !used.length) return null;
  const ok = shifts.filter(staffed).length;
  const open = shifts.length - ok;
  const dayName = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(locale, { weekday: 'narrow' });
  const booked = (r: ResourceDto, d: string) => bookings.filter((b) => b.resourceId === r.id && b.state !== 'cancelled' && b.startDay <= d && b.endDay >= d);
  return (
    <InsightStrip tool="resources">
      {shifts.length > 0 && (
        <>
          <Insight label={t('insights.res.staffed')} onClick={open ? onClarify : undefined} data="staffed">
            <span className="flex items-center gap-3">
              <Ring value={ok} max={shifts.length} size={52} stroke={6} over={false} label={t('insights.res.staffedAlt', { ok, n: shifts.length })}>
                <span className="text-xs font-semibold tabular-nums">
                  {ok}/{shifts.length}
                </span>
              </Ring>
              <span className="text-sm">
                {open > 0 ? (
                  <span className="font-semibold text-red-700 dark:text-red-400">
                    <Num value={open} /> {t('insights.res.open')}
                  </span>
                ) : (
                  <span className="text-zinc-600 dark:text-zinc-400">{t('insights.res.allStaffed')}</span>
                )}
              </span>
            </span>
          </Insight>
          <Insight label={t('insights.res.perDay')} className="w-56" data="days">
            <Columns
              height={44}
              label={t('insights.res.perDayAlt', { ok, open })}
              columns={days.map((d) => {
                const list = shifts.filter((s) => s.startDay === d);
                const c = list.filter((s) => s.state === 'confirmed').length, a = list.filter((s) => s.state === 'assigned').length;
                return { key: d, label: dayName(d), title: t('insights.res.dayTitle', { day: dayName(d), confirmed: c, assigned: a, open: list.length - c - a }), parts: [{ value: c, color: ACCENT_FROM }, { value: a, color: ACCENT_SOFT }, { value: list.length - c - a, color: OPEN }] };
              })}
            />
          </Insight>
        </>
      )}
      {used.length > 0 && (
        <Insight label={t('insights.res.bookings')} className="min-w-0" data="bookings">
          <table className="text-xs" aria-label={t('insights.res.bookings')}>
            <tbody>
              {used.map((r) => (
                <tr key={r.id}>
                  <th scope="row" className="max-w-32 truncate pr-2 text-left font-normal text-zinc-600 dark:text-zinc-400">
                    {r.name}
                  </th>
                  {days.map((d) => {
                    const b = booked(r, d), q = b.reduce((n, x) => n + x.quantity, 0);
                    return (
                      <td key={d} className="p-px">
                        <span
                          className={`chart-seg block size-4 rounded-[3px] ${b.length ? '' : 'bg-zinc-100 dark:bg-zinc-800'}`}
                          style={b.length ? { background: q >= r.units ? ACCENT_FROM : ACCENT_SOFT } : undefined}
                          title={`${r.name} · ${dayName(d)}: ${b.length ? t('insights.res.bookedN', { n: q, units: r.units }) : t('insights.res.free')}`}
                        />
                        <span className="sr-only">{b.length ? t('insights.res.bookedN', { n: q, units: r.units }) : t('insights.res.free')}</span>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </Insight>
      )}
    </InsightStrip>
  );
}
