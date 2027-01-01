import { loadedPanels } from '../platform/loadedPanels.js';
import '../i18n/deLazy.js';
import { useMemo, useRef, useState } from 'react';
import { Check, Search } from 'lucide-react';
import { t, locale } from '../i18n/index.js';
import { Sheet } from './Sheet.js';

export interface TargetOption {
  id: string;
  label: string;
  /** Indentation in the tree (0 = top level) */
  depth?: number;
  /** Path/addition in small font (e.g. parent folder, list of a section) */
  hint?: string;
  /** current location – marked visible, not selectable */
  current?: boolean;
  /** technically not possible – with reason instead of silently hidden */
  blocked?: string;
}

/**
 * 0.150 (ADR 0152): Searchable target selector instead of long menu lists (folders, lists, sections). Keyboard:
 * Type filters, select arrows, enter takes over; touch: 44-px lines.
 */
export function TargetPicker({ title, options, onPick, onClose, placeholder, closeOnPick = true }: { title: string; options: TargetOption[]; onPick: (id: string) => void; onClose: () => void; placeholder?: string; closeOnPick?: boolean }) {
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const needle = q.trim().toLocaleLowerCase(locale);
  const shown = useMemo(() => (needle ? options.filter((o) => `${o.label} ${o.hint ?? ''}`.toLocaleLowerCase(locale).includes(needle)) : options), [options, needle]);
  const pickable = (o: TargetOption | undefined) => !!o && !o.current && !o.blocked;
  const choose = (o: TargetOption | undefined) => {
    if (!pickable(o)) return;
    onPick(o!.id);
    if (closeOnPick) onClose();
  };
  const step = (dir: 1 | -1) => {
    if (!shown.length) return;
    let i = active;
    for (let n = 0; n < shown.length; n++) {
      i = (i + dir + shown.length) % shown.length;
      if (pickable(shown[i])) break;
    }
    setActive(i);
    list.current?.children[i]?.scrollIntoView({ block: 'nearest' });
  };
  return (
    <Sheet open onClose={onClose} title={title}>
      <div className="space-y-3" data-target-picker="">
        <label className="flex items-center gap-2 rounded-lg border border-zinc-300 px-3 focus-within:ring-2 focus-within:ring-[var(--color-accent)] dark:border-zinc-700">
          <Search className="size-4 shrink-0 text-zinc-400" aria-hidden />
          <input
            autoFocus
            type="search"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') (e.preventDefault(), step(1));
              else if (e.key === 'ArrowUp') (e.preventDefault(), step(-1));
              else if (e.key === 'Enter') (e.preventDefault(), choose(shown[active] ?? shown.find(pickable)));
            }}
            placeholder={placeholder ?? t('picker.search')}
            aria-label={placeholder ?? t('picker.search')}
            aria-controls="target-picker-list"
            aria-activedescendant={shown[active] ? `target-${shown[active]!.id}` : undefined}
            className="min-h-11 min-w-0 flex-1 bg-transparent text-sm outline-none"
            data-target-search=""
          />
        </label>
        <ul ref={list} id="target-picker-list" role="listbox" aria-label={title} className="max-h-[60vh] overflow-y-auto overscroll-contain">
          {shown.map((o, i) => (
            <li
              key={o.id}
              id={`target-${o.id}`}
              role="option"
              aria-selected={i === active}
              aria-disabled={!pickable(o)}
              onClick={() => choose(o)}
              onMouseMove={() => i !== active && setActive(i)}
              style={needle ? undefined : { paddingLeft: `${0.75 + (o.depth ?? 0) * 1}rem` }}
              className={`flex min-h-11 items-center gap-2 rounded-lg px-3 py-1 text-sm ${pickable(o) ? 'cursor-pointer' : 'cursor-default text-zinc-500'} ${i === active ? 'bg-zinc-100 dark:bg-zinc-800' : ''}`}
              data-target-option={o.id}
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{o.label}</span>
                {(needle && o.hint) || o.blocked ? <span className="truncate text-xs text-zinc-500">{o.blocked ?? o.hint}</span> : null}
              </span>
              {o.current && (
                <span className="flex shrink-0 items-center gap-1 text-xs text-zinc-500">
                  <Check className="size-4" aria-hidden /> {t('picker.current')}
                </span>
              )}
            </li>
          ))}
          {!shown.length && <li className="px-3 py-4 text-sm text-zinc-500">{t('picker.none')}</li>}
        </ul>
      </div>
    </Sheet>
  );
}

loadedPanels.add('TargetPicker');
