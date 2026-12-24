import type { ComponentType, ReactNode } from 'react';

/**
 * Briefing „Seitenleisten“ (ADR 0175): ein sichtbarer Abschnitt in Detailansichten – eigener Container mit ruhiger
 * 1-px-Kontur, einheitlichem Radius, Kopf (Überschrift links, Zähler/Hauptaktion rechts) und Trennlinie zum Inhalt.
 * Vorbild ist Kabas `Section.tsx`, aber mit Werfts Variablen und Abstandsskala (16 px innen, 8–12 px zwischen Feldern).
 * Nicht ineinander verschachteln; Unterkomponenten dürfen Untergruppen (h4) haben, keine zweite Hauptüberschrift.
 * `id` macht den Abschnitt anspringbar (Hinweis in der Übersicht → Fokus hier).
 */
export function DetailSection({
  id,
  title,
  icon: Icon,
  count,
  actions,
  children,
  tone,
  ...data
}: {
  id: string;
  title: ReactNode;
  icon?: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
  count?: number;
  actions?: ReactNode;
  children: ReactNode;
  /** `attention`: Blockade oder fehlende Pflichtangabe – sparsam, nur die Kontur */
  tone?: 'attention';
} & { [k: `data-${string}`]: string }) {
  return (
    <section
      id={id}
      tabIndex={-1}
      aria-labelledby={`${id}-h`}
      className={`scroll-mt-4 rounded-xl border bg-white outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] dark:bg-zinc-950 ${
        tone === 'attention' ? 'border-amber-400 dark:border-amber-600' : 'border-zinc-200 dark:border-zinc-800'
      }`}
      {...data}
    >
      <div className="flex min-h-11 flex-wrap items-center gap-2 rounded-t-xl border-b border-zinc-200 bg-zinc-50 px-4 py-2 dark:border-zinc-800 dark:bg-zinc-900/50">
        {Icon && <Icon className="size-4 shrink-0 text-zinc-500" aria-hidden />}
        <h3 id={`${id}-h`} className="min-w-0 flex-[1_1_10rem] text-sm font-semibold break-words">
          {title}
          {count !== undefined && count > 0 && <span className="ml-2 font-normal text-zinc-500 tabular-nums">{count}</span>}
        </h3>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-1">{actions}</div>}
      </div>
      <div className="space-y-3 p-4">{children}</div>
    </section>
  );
}

/** Zum Abschnitt springen und ihn fokussieren (nach einem Reiterwechsel erst im nächsten Bild) */
export function focusSection(id: string) {
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const el = document.getElementById(id);
      if (!el) return;
      el.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      el.focus({ preventScroll: true });
    }),
  );
}
