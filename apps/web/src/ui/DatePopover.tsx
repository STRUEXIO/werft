import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { addDays, addMonths, holidayCheck, parseNaturalDay, weekday } from '@werft/domain';
import type { MeDto } from '@werft/contracts';
import { locale, t, today } from '../i18n/index.js';
import { keys } from '../platform/queries.js';

/**
 * ADR 0249: one styled calendar for every date field. Mounted once at the root; it attaches to any
 * `<input type="date">` when it is clicked with a mouse/pen (touch devices keep the system wheel/calendar, which is better
 * there). The field itself stays a normal input – typing, forms, `onChange` and tests are unchanged. Choosing a day sets
 * the value through the native setter and fires `input`/`change`, exactly like the browser picker.
 * 0.313: a text field on top takes „Fr“, „in 3 Tagen“, „Ende Monat“, „24.12.“ – shown before it is taken. „Werktag“ knows
 * holidays when all of the person's workspaces use the same holiday calendar (the field does not know its project).
 */
const fine = () => typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: fine)').matches;
const valid = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);

function setValue(el: HTMLInputElement, v: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

export function DatePopover() {
  const [el, setEl] = useState<HTMLInputElement | null>(null);
  const [month, setMonth] = useState(today().slice(0, 8) + '01');
  const [focus, setFocus] = useState(today());
  const box = useRef<HTMLDivElement>(null);
  const [typed, setTyped] = useState('');
  const client = useQueryClient();

  useEffect(() => {
    const open = (e: Event) => {
      const target = e.target as HTMLElement | null;
      if (!(target instanceof HTMLInputElement) || target.type !== 'date' || target.disabled || target.readOnly || !fine()) return;
      const v = valid(target.value) ? target.value : today();
      setFocus(v);
      setMonth(v.slice(0, 8) + '01');
      setTyped('');
      setEl(target);
    };
    const close = (e: Event) => {
      if (!el) return;
      const n = e.target as Node;
      if (box.current?.contains(n) || n === el) return;
      setEl(null);
    };
    const away = () => setEl(null);
    document.addEventListener('click', open, true);
    document.addEventListener('pointerdown', close, true);
    window.addEventListener('resize', away);
    document.addEventListener('scroll', away, true);
    return () => {
      document.removeEventListener('click', open, true);
      document.removeEventListener('pointerdown', close, true);
      window.removeEventListener('resize', away);
      document.removeEventListener('scroll', away, true);
    };
  }, [el]);

  // Keyboard while the calendar is open: arrows move, Enter takes, Escape closes (focus stays in the field)
  useEffect(() => {
    if (!el) return;
    const key = (e: KeyboardEvent) => {
      if (document.activeElement !== el && !box.current?.contains(document.activeElement)) return;
      const move = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
      if (move && e.altKey === false && document.activeElement === el && e.ctrlKey) {
        e.preventDefault();
        const d = addDays(focus, move);
        setFocus(d);
        setMonth(d.slice(0, 8) + '01');
      } else if (e.key === 'Escape') {
        e.stopPropagation();
        setEl(null);
      } else if (e.key === 'Enter' && document.activeElement === el && e.ctrlKey) {
        e.preventDefault();
        pick(focus);
      } else if (e.key === 'Tab') setEl(null);
    };
    document.addEventListener('keydown', key, true);
    return () => document.removeEventListener('keydown', key, true);
  });

  if (!el || !document.contains(el)) return null;
  const r = el.getBoundingClientRect();
  const width = 288, height = 400;
  const below = window.innerHeight - r.bottom > height;
  // Inside dialogs and popovers the calendar must live in the same layer (focus trap, outside clicks); a transformed
  // ancestor becomes the containing block of `fixed`, so its offset is taken out.
  const host = (el.closest('[data-radix-popper-content-wrapper], [role="dialog"]') as HTMLElement | null) ?? document.body;
  let cb: HTMLElement | null = host === document.body ? null : host;
  while (cb && cb !== document.body && getComputedStyle(cb).transform === 'none' && getComputedStyle(cb).filter === 'none') cb = cb.parentElement;
  const off = cb && cb !== document.body ? cb.getBoundingClientRect() : { left: 0, top: 0 };
  const pos: CSSProperties = {
    position: 'fixed',
    left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)) - off.left,
    top: (below ? r.bottom + 6 : Math.max(8, r.top - height - 6)) - off.top,
    width,
    ['--color-accent' as string]: getComputedStyle(el).getPropertyValue('--color-accent') || undefined,
  };
  const min = valid(el.min) ? el.min : null, max = valid(el.max) ? el.max : null;
  const allowed = (d: string) => (!min || d >= min) && (!max || d <= max);
  const first = addDays(month, -((weekday(month) + 6) % 7));
  const days = Array.from({ length: 42 }, (_, i) => addDays(first, i));
  const current = valid(el.value) ? el.value : null;
  const now = today();
  function pick(d: string | null) {
    if (!el) return;
    if (d && !allowed(d)) return;
    setValue(el, d ?? '');
    setEl(null);
    el.focus({ preventScroll: true });
  }
  const regions = [...new Set((client.getQueryData<MeDto>(keys.me)?.workspaces ?? []).map((w) => w.holidays))];
  const parsed = typed.trim() ? parseNaturalDay(typed, now, regions.length === 1 ? holidayCheck(regions[0]!) : undefined) : null;
  const label = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const head = new Date(`${month}T12:00:00`).toLocaleDateString(locale, { month: 'long', year: 'numeric' });
  const names = Array.from({ length: 7 }, (_, i) => new Date(`${addDays(first, i)}T12:00:00`).toLocaleDateString(locale, { weekday: 'short' }).slice(0, 2));
  return createPortal(
    <div ref={box} role="dialog" aria-label={t('date.dialog')} style={pos} className="menu-pop z-[70] rounded-2xl border border-zinc-200 bg-white p-3 text-sm shadow-xl dark:border-zinc-800 dark:bg-zinc-900" data-date-popover="">
      <div className="mb-2">
        <input
          type="text"
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value);
            const d = parseNaturalDay(e.target.value, now);
            if (d) {
              setFocus(d);
              setMonth(d.slice(0, 8) + '01');
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              e.stopPropagation();
              if (parsed) pick(parsed);
            }
          }}
          placeholder={t('date.typePlaceholder')}
          aria-label={t('date.type')}
          aria-describedby="date-typed-preview"
          className="min-h-9 w-full rounded-lg border border-zinc-300 bg-white px-2 text-sm dark:border-zinc-700 dark:bg-zinc-950"
        />
        {typed.trim() && (
          <p id="date-typed-preview" className="px-1 pt-1 text-xs text-zinc-500" aria-live="polite">
            {!parsed ? t('date.typeUnknown') : !allowed(parsed) ? t('date.typeOutside', { day: label(parsed) }) : t('date.typeEnter', { day: label(parsed) })}
          </p>
        )}
      </div>
      <div className="mb-2 flex items-center gap-1">
        <button type="button" onClick={() => setMonth(addMonths(month, -1))} aria-label={t('date.prev')} className="grid size-9 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800">
          <ChevronLeft className="size-4" aria-hidden />
        </button>
        <span className="flex-1 text-center font-semibold capitalize" aria-live="polite">
          {head}
        </span>
        <button type="button" onClick={() => setMonth(addMonths(month, 1))} aria-label={t('date.next')} className="grid size-9 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800">
          <ChevronRight className="size-4" aria-hidden />
        </button>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center" role="grid">
        {names.map((n, i) => (
          <span key={i} className={`pb-1 text-xs font-medium ${i >= 5 ? 'text-zinc-400' : 'text-zinc-500'}`} aria-hidden>
            {n}
          </span>
        ))}
        {days.map((d) => {
          const inMonth = d.slice(0, 7) === month.slice(0, 7);
          const on = d === current, isToday = d === now, ok = allowed(d);
          return (
            <button
              key={d}
              type="button"
              disabled={!ok}
              onClick={() => pick(d)}
              aria-label={label(d)}
              aria-pressed={on}
              className={`grid size-9 place-items-center rounded-lg text-sm tabular-nums disabled:opacity-30 ${on ? 'bg-[var(--color-accent)] font-semibold text-white' : isToday ? 'font-semibold text-[var(--color-accent-text)] ring-1 ring-[var(--color-accent)]' : inMonth ? 'hover:bg-zinc-100 dark:hover:bg-zinc-800' : 'text-zinc-400 hover:bg-zinc-100 dark:text-zinc-600 dark:hover:bg-zinc-800'} ${d === focus && !on ? 'outline-2 outline-zinc-300 dark:outline-zinc-600' : ''}`}
              data-date={d}
            >
              {Number(d.slice(8))}
            </button>
          );
        })}
      </div>
      <div className="mt-2 flex items-center justify-between border-t border-zinc-100 pt-2 dark:border-zinc-800">
        <button type="button" onClick={() => pick(now)} disabled={!allowed(now)} className="min-h-9 rounded-lg px-2 font-medium text-[var(--color-accent-text)] hover:bg-zinc-100 disabled:opacity-40 dark:hover:bg-zinc-800">
          {t('date.today')}
        </button>
        {current && !el.required && (
          <button type="button" onClick={() => pick(null)} className="min-h-9 rounded-lg px-2 text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800">
            {t('date.clear')}
          </button>
        )}
      </div>
    </div>,
    host,
  );
}
