import { useEffect, useState, type ComponentType } from 'react';

/**
 * Nachprüfung 0.111 U04: gleiches Bedienmuster für Detailbereiche wie bei Aufgaben – kleine Bereichsleiste neben dem
 * Inhalt (Desktop senkrecht, Handy unten). Nur Bereiche, die fachlich vorhanden sind; Pfeiltasten wechseln.
 */
export interface DetailNavItem<K extends string> {
  id: K;
  label: string;
  icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
  count?: number;
}

export function DetailNav<K extends string>({ id: baseId, items, current, onChange, label }: { id: string; items: DetailNavItem<K>[]; current: K; onChange: (k: K) => void; label: string }) {
  const [vertical, setVertical] = useState(() => window.matchMedia('(min-width: 640px)').matches);
  useEffect(() => {
    const media = window.matchMedia('(min-width: 640px)');
    const update = () => setVertical(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const cols = items.length === 2 ? 'grid-cols-2' : items.length === 3 ? 'grid-cols-3' : 'grid-cols-4';
  return (
    <div
      role="tablist"
      aria-label={label}
      aria-orientation={vertical ? 'vertical' : 'horizontal'}
      className={`grid ${cols} gap-1 p-1 sm:flex sm:flex-col`}
      onKeyDown={(e) => {
        const index = items.findIndex((x) => x.id === current);
        const forward = vertical ? 'ArrowDown' : 'ArrowRight';
        const back = vertical ? 'ArrowUp' : 'ArrowLeft';
        const next = e.key === forward ? (index + 1) % items.length : e.key === back ? (index + items.length - 1) % items.length : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : -1;
        if (next < 0) return;
        e.preventDefault();
        onChange(items[next]!.id);
        e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
      }}
    >
      {items.map(({ id, label: text, icon: Icon, count }) => (
        <button
          key={id}
          id={`${baseId}-${id}`}
          type="button"
          role="tab"
          aria-selected={current === id}
          aria-controls={`${baseId}-${id}-panel`}
          tabIndex={current === id ? 0 : -1}
          onClick={() => onChange(id)}
          className="relative flex min-h-14 min-w-0 flex-col items-center justify-center gap-1 rounded-lg px-1 py-2 text-[11px] text-zinc-600 hover:bg-zinc-200/60 aria-selected:bg-[var(--color-accent)]/10 aria-selected:font-semibold aria-selected:text-[var(--color-accent-text)] dark:text-zinc-400 dark:hover:bg-zinc-800"
        >
          <span className="relative">
            <Icon className="size-5" aria-hidden />
            {!!count && <span aria-hidden className="absolute -top-2 -right-3 rounded-full bg-zinc-200 px-1 text-[10px] leading-4 dark:bg-zinc-700">{count > 99 ? '99+' : count}</span>}
          </span>
          <span className="max-w-full truncate">{text}</span>
        </button>
      ))}
    </div>
  );
}

/** Inhalt eines Bereichs – verbunden mit seinem Reiter */
export function DetailPanel({ id, tab, children }: { id: string; tab: string; children: React.ReactNode }) {
  return (
    <div role="tabpanel" id={`${id}-${tab}-panel`} aria-labelledby={`${id}-${tab}`} className="space-y-4">
      {children}
    </div>
  );
}
