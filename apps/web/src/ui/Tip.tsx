import { useEffect, useState, type FocusEvent, type PointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * 0.198.1: Sofort-Hinweis statt Browser-`title` (der erscheint erst nach rund einer Sekunde und lässt sich nicht
 * beschleunigen). Erscheint ohne Verzögerung bei Maus-Hover und Tastaturfokus, nie bei Touch. Mit `clipped` nur,
 * wenn der Text in diesem Element tatsächlich abgeschnitten ist. Der Hinweis ist `aria-hidden` – der volle Text
 * steht ohnehin im zugänglichen Namen des Elements.
 */
export function useTip(text: string, opts: { clipped?: () => HTMLElement | null; lead?: ReactNode } = {}) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!at) return;
    const hide = () => setAt(null);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, [at]);

  const show = (el: HTMLElement) => {
    if (!text) return;
    if (opts.clipped) {
      const c = opts.clipped();
      if (!c || (c.scrollHeight <= c.clientHeight + 1 && c.scrollWidth <= c.clientWidth + 1)) return;
    }
    // Waagerecht an der Kante des umgebenden Rahmens (`data-tip-edge`, z. B. Seitenleiste), senkrecht am Element
    const r = el.getBoundingClientRect();
    const edge = (el.closest('[data-tip-edge]') ?? el).getBoundingClientRect();
    setAt({ x: edge.right + 10, y: r.top + r.height / 2 });
  };

  const handlers = {
    onPointerEnter: (e: PointerEvent<HTMLElement>) => {
      if (e.pointerType !== 'touch') show(e.currentTarget);
    },
    onPointerLeave: () => setAt(null),
    onFocus: (e: FocusEvent<HTMLElement>) => {
      if (e.currentTarget.matches(':focus-visible')) show(e.currentTarget);
    },
    onBlur: () => setAt(null),
  };

  const tip: ReactNode = at ? <TipBubble text={text} at={at} lead={opts.lead} /> : null;

  return { handlers, tip, hide: () => setAt(null) };
}

/**
 * 0.198.2: Optik wie Menüs/Popover (weiße Karte, zarter Rahmen, Schatten), mit Spitze zum Element. `below`: unter dem
 * Element, waagerecht mittig (Werkzeugleiste); sonst rechts daneben (Seitenleisten).
 */
export function TipBubble({ text, at, lead, below }: { text: string; at: { x: number; y: number }; lead?: ReactNode; below?: boolean }) {
  return createPortal(
    <div
      aria-hidden
      data-tip=""
      className={`tip-pop pointer-events-none fixed z-50 max-w-72 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm leading-5 text-zinc-800 shadow-lg dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 ${below ? '-translate-x-1/2' : '-translate-y-1/2'}`}
      style={{ left: at.x, top: at.y }}
    >
      <span className={`absolute size-2 rotate-45 border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900 ${below ? '-top-[5px] left-1/2 -translate-x-1/2 border-t border-l' : 'top-1/2 -left-[5px] -translate-y-1/2 border-b border-l'}`} />
      <span className={`relative flex items-start gap-2 [overflow-wrap:anywhere] ${below ? 'whitespace-nowrap' : ''}`}>
        {lead && <span className="flex h-5 shrink-0 items-center">{lead}</span>}
        <span>{text}</span>
      </span>
    </div>,
    document.body,
  );
}
