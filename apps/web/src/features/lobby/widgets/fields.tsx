import '../../../i18n/deLazy.js';
import { Children, createContext, isValidElement, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ChangeEvent, type CSSProperties, type InputHTMLAttributes, type KeyboardEvent, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Contrast } from 'lucide-react';
import { t } from '../../../i18n/index.js';
import { storage } from '../../../platform/storage.js';

/**
 * ADR 0333 (0.335): Eingabefelder in Lobby-Widgets – durchsichtig mit Rahmen und Label im Feld, damit sie auf Bildern
 * nicht grell wirken. Umschaltbar auf helle Felder mit dunkler Schrift (besser lesbar, z. B. bei Sehbehinderung);
 * die Wahl gilt für alle Widgets und wird im Browser gemerkt.
 */
export const WidgetTone = createContext<'light' | 'dark'>('light');

const KEY = 'werft.lobby.fieldContrast';
const EVENT = 'werft:lw-contrast';
/** 0.337.1: jedes Widget hat seinen eigenen Umschalter – Schlüssel je Widget (id), gemerkt im Browser */
export const FieldScope = createContext('');
export function useFieldContrast(): [boolean, () => void] {
  const scope = useContext(FieldScope);
  const key = scope ? `${KEY}.${scope}` : KEY;
  const [on, setOn] = useState(() => storage.get<boolean>(key) ?? false);
  useEffect(() => {
    setOn(storage.get<boolean>(key) ?? false);
    const sync = (e: Event) => (e as CustomEvent<string>).detail === key && setOn(storage.get<boolean>(key) ?? false);
    window.addEventListener(EVENT, sync);
    return () => window.removeEventListener(EVENT, sync);
  }, [key]);
  return [
    on,
    () => {
      storage.set(key, !on);
      window.dispatchEvent(new CustomEvent(EVENT, { detail: key }));
    },
  ];
}

type FieldClass = { box: string; label: string; menu: string; item: string; active: string; thumb: string };
function useFieldClass(): FieldClass {
  const tone = useContext(WidgetTone);
  const [bright] = useFieldContrast();
  if (bright) return { box: 'border-zinc-300 bg-white text-zinc-900 placeholder:text-zinc-500', label: 'text-zinc-700', menu: 'border-zinc-300 bg-white text-zinc-900 shadow-xl', item: 'hover:bg-zinc-100', active: 'bg-zinc-100', thumb: 'rgb(82 82 91 / 0.55)' };
  return tone === 'dark'
    ? { box: 'border-white/40 bg-transparent text-white placeholder:text-white/60 focus:border-white', label: 'text-white/70', menu: 'border-white/25 bg-zinc-900/85 text-white shadow-2xl backdrop-blur-xl', item: 'hover:bg-white/10', active: 'bg-white/15', thumb: 'rgb(255 255 255 / 0.45)' }
    : { box: 'border-zinc-300 bg-transparent text-zinc-900 placeholder:text-zinc-400 dark:border-zinc-700 dark:text-zinc-100', label: 'text-zinc-500', menu: 'border-zinc-200 bg-white text-zinc-900 shadow-xl dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100', item: 'hover:bg-zinc-100 dark:hover:bg-zinc-800', active: 'bg-zinc-100 dark:bg-zinc-800', thumb: 'rgb(113 113 122 / 0.55)' };
}

const ring = 'lw-field w-full rounded-lg border outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]';

/** Textfeld mit Label im Feld (oben), Eingabe darunter */
export function LwInput({ label, className = '', ...rest }: { label: string } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  const c = useFieldClass();
  return (
    <div className={`relative min-w-0 ${className}`}>
      <label htmlFor={id} className={`pointer-events-none absolute top-2 left-3 text-xs ${c.label}`}>{label}</label>
      <input id={id} {...rest} className={`${ring} ${c.box} min-h-14 px-3 pt-6 pb-2 text-sm`} />
    </div>
  );
}

type Opt = { value: string; label: ReactNode; text: string; disabled: boolean };
const textOf = (n: ReactNode): string => (typeof n === 'string' || typeof n === 'number' ? String(n) : Array.isArray(n) ? n.map(textOf).join('') : isValidElement<{ children?: ReactNode }>(n) ? textOf(n.props.children) : '');

/**
 * 0.337.1: Auswahl im Widget-Stil – eigene, gestaltete Liste statt der Systemliste (die sich nicht gestalten lässt).
 * Gleiche Schnittstelle wie ein <select> mit <option>-Kindern; Tastatur wie bei einer Listbox (Pfeile, Pos1/Ende,
 * Enter/Leertaste, Esc, Anfangsbuchstaben). Die Liste liegt über allem (Portal), damit der Widgetrand sie nicht abschneidet.
 */
export function LwSelect({ label, className = '', children, value, onChange, disabled, ...rest }: { label: string } & SelectHTMLAttributes<HTMLSelectElement>) {
  const id = useId();
  const c = useFieldClass();
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<CSSProperties>({});
  const opts: Opt[] = [];
  Children.forEach(children, (ch) => {
    if (isValidElement<{ value?: string | number; children?: ReactNode; disabled?: boolean }>(ch) && ch.type === 'option') opts.push({ value: String(ch.props.value ?? textOf(ch.props.children)), label: ch.props.children, text: textOf(ch.props.children), disabled: !!ch.props.disabled });
  });
  const current = Math.max(0, opts.findIndex((o) => o.value === String(value ?? '')));
  const [hi, setHi] = useState(current);
  const data = Object.fromEntries(Object.entries(rest).filter(([k]) => k.startsWith('data-') || k.startsWith('aria-')));

  const place = () => {
    const r = btn.current?.getBoundingClientRect();
    if (!r) return;
    const below = window.innerHeight - r.bottom - 8;
    const up = below < 200 && r.top > below;
    setPos({ position: 'fixed', left: r.left, width: Math.max(r.width, 180), maxHeight: Math.min(288, (up ? r.top : below) - 8), ...(up ? { bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4 }) });
  };
  useLayoutEffect(() => {
    if (!open) return setPos({});
    place();
    const close = (e: Event) => {
      if (e.type === 'mousedown' && (btn.current?.contains(e.target as Node) || list.current?.contains(e.target as Node))) return;
      if (e.type === 'scroll' && list.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', close, true);
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    // nur in der Liste scrollen – nie die Seite
    const ul = list.current;
    const li = ul?.querySelector<HTMLElement>(`[data-i="${hi}"]`);
    if (!open || !ul || !li) return;
    if (li.offsetTop < ul.scrollTop) ul.scrollTop = li.offsetTop - 4;
    else if (li.offsetTop + li.offsetHeight > ul.scrollTop + ul.clientHeight) ul.scrollTop = li.offsetTop + li.offsetHeight - ul.clientHeight + 4;
  }, [open, hi, pos]);

  const pick = (i: number) => {
    const o = opts[i];
    if (!o || o.disabled) return;
    setOpen(false);
    btn.current?.focus();
    if (o.value !== String(value ?? '')) onChange?.({ target: { value: o.value }, currentTarget: { value: o.value } } as unknown as ChangeEvent<HTMLSelectElement>);
  };
  const step = (from: number, by: 1 | -1) => {
    for (let i = from + by; i >= 0 && i < opts.length; i += by) if (!opts[i]!.disabled) return i;
    return from;
  };
  const onKey = (e: KeyboardEvent) => {
    if (disabled) return;
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
        e.preventDefault();
        setHi(current);
        setOpen(true);
      }
      return;
    }
    if (e.key === 'ArrowDown') setHi((h) => step(h, 1));
    else if (e.key === 'ArrowUp') setHi((h) => step(h, -1));
    else if (e.key === 'Home') setHi(step(-1, 1));
    else if (e.key === 'End') setHi(step(opts.length, -1));
    else if (e.key === 'Enter' || e.key === ' ') pick(hi);
    else if (e.key === 'Escape' || e.key === 'Tab') {
      if (e.key === 'Escape') e.stopPropagation();
      setOpen(false);
      return;
    } else if (e.key.length === 1) {
      const k = e.key.toLowerCase();
      const n = opts.findIndex((o, i) => i > hi && o.text.toLowerCase().startsWith(k));
      const m = n >= 0 ? n : opts.findIndex((o) => o.text.toLowerCase().startsWith(k));
      if (m >= 0) setHi(m);
      return;
    } else return;
    e.preventDefault();
  };

  return (
    <div className={`relative min-w-0 ${className}`}>
      <span id={`${id}-l`} className={`pointer-events-none absolute top-2 left-3 text-xs ${c.label}`}>{label}</span>
      <button
        ref={btn}
        type="button"
        id={id}
        disabled={disabled}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-labelledby={`${id}-l ${id}`}
        aria-activedescendant={open ? `${id}-o${hi}` : undefined}
        onClick={() => (setHi(current), setOpen((o) => !o))}
        onKeyDown={onKey}
        className={`${ring} ${c.box} block min-h-14 truncate pt-6 pr-8 pb-2 pl-3 text-left text-sm disabled:opacity-60`}
        data-value={String(value ?? '')}
        {...data}
      >
        {opts[current]?.label ?? ''}
      </button>
      <ChevronDown className={`pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 transition-transform ${open ? 'rotate-180' : ''} ${c.label}`} aria-hidden />
      {open &&
        pos.position &&
        createPortal(
          <ul ref={list} id={`${id}-list`} role="listbox" aria-labelledby={`${id}-l`} tabIndex={-1} style={{ ...pos, '--lw-thumb': c.thumb } as CSSProperties} className={`lw-scroll z-[200] overflow-auto rounded-xl border p-1 text-sm ${c.menu}`} data-lw-select-list="">
            {opts.map((o, i) => (
              <li
                key={o.value}
                id={`${id}-o${i}`}
                data-i={i}
                role="option"
                aria-selected={i === current}
                aria-disabled={o.disabled || undefined}
                onMouseEnter={() => setHi(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(i)}
                className={`flex min-h-10 cursor-pointer items-center gap-2 rounded-lg px-3 ${i === hi ? c.active : ''} ${c.item} ${o.disabled ? 'cursor-not-allowed opacity-50' : ''}`}
              >
                <span className="min-w-0 flex-1 truncate">{o.label}</span>
                {i === current && <Check className="size-4 shrink-0" aria-hidden />}
              </li>
            ))}
          </ul>,
          document.body,
        )}
    </div>
  );
}

/** Mehrzeilig: Label steht fest über dem Text (scrollt nicht darunter durch), Scrollbalken im Stil des Widgets */
export function LwTextarea({ label, className = '', ...rest }: { label: string } & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const id = useId();
  const c = useFieldClass();
  return (
    <div className={`${ring} ${c.box} overflow-hidden focus-within:ring-2 focus-within:ring-[var(--color-accent)] ${className}`} style={{ '--lw-thumb': c.thumb } as CSSProperties}>
      <label htmlFor={id} className={`block px-3 pt-2 pb-1 text-xs ${c.label}`}>{label}</label>
      <textarea id={id} {...rest} className="lw-scroll block w-full resize-y border-0 bg-transparent px-3 pt-0 pb-2 text-sm leading-relaxed text-inherit outline-none placeholder:text-inherit placeholder:opacity-60" />
    </div>
  );
}

/** Umschalter „helle Felder“ – klein, mit Zustand für Hilfstechnik */
export function ContrastToggle() {
  const [on, toggle] = useFieldContrast();
  const tone = useContext(WidgetTone);
  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={on}
      title={t(on ? 'lw.contrast.off' : 'lw.contrast.on')}
      aria-label={t(on ? 'lw.contrast.off' : 'lw.contrast.on')}
      className={`flex size-11 shrink-0 items-center justify-center rounded-lg ${tone === 'dark' ? 'hover:bg-white/15' : 'hover:bg-zinc-100 dark:hover:bg-zinc-800'} ${on ? 'text-[var(--color-accent-text)]' : ''}`}
      data-lw-contrast={on ? 'on' : 'off'}
    >
      <Contrast className="size-4" aria-hidden />
    </button>
  );
}
