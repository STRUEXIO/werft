import type { Repeat } from '@werft/domain';
import { locale, t, type MessageKey } from '../../i18n/index.js';

export function repeatWeekdayName(value: number): string {
  return new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, 7 + value)));
}

/** „wöchentlich“, „alle 2 Wochen“, „monatlich ab Erledigen“ … */
export function repeatText(r: Repeat): string {
  let base = r.interval === 1 ? t(`repeat.every1.${r.unit}` as MessageKey) : t(`repeat.everyN.${r.unit}` as MessageKey, { n: r.interval });
  if (r.monthWeek) base += ` · ${t(`repeat.ordinal.${r.monthWeek.occurrence}`)} ${repeatWeekdayName(r.monthWeek.weekday)}`;
  if(r.weekdays)base+=` · ${r.weekdays.map(repeatWeekdayName).join(', ')}`;
  if(r.monthDays)base+=` · ${r.monthDays.join(', ')}`;
  if(r.monthEnd)base+=` · ${t(`repeat.${r.monthEnd}`)}`;
  if(r.months)base+=` · ${r.months.map(repeatMonthName).join(', ')}`;
  return r.basis === 'done' ? `${base} ${t('repeat.afterDone')}` : base;
}

export function repeatMonthName(month:number):string {
  return new Intl.DateTimeFormat(locale,{month:'short',timeZone:'UTC'}).format(new Date(Date.UTC(2024,month-1,1)));
}
