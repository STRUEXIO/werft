import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import type { DetailKind } from '@werft/contracts';
import { t } from '../i18n/index.js';

const btn =
  'inline-flex min-h-11 items-center rounded-lg px-2 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] focus-visible:outline-none disabled:opacity-40 disabled:hover:bg-transparent dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100';

/** Einträge in der angezeigten Reihenfolge – so, wie man sie im Hauptbereich sieht (nur sichtbare Zeilen) */
function visibleIds(selector: string, read: (el: HTMLElement) => string | undefined): string[] {
  const seen = new Set<string>();
  for (const el of document.querySelectorAll<HTMLElement>(`[data-shell-main] ${selector}`)) {
    const id = read(el);
    if (id && !id.startsWith('tmp-') && el.offsetParent !== null) seen.add(id);
  }
  return [...seen];
}

/** Zeilen einer Liste, durch die eine Detailansicht blättern kann (ADR 0360) */
export const stepAttrs = (kind: DetailKind, id: string) => ({ 'data-step-kind': kind, 'data-step-id': id });

/**
 * ADR 0213/0360: Durcharbeiten – voriger/nächster Eintrag der angezeigten Liste, ohne die Ansicht zu schließen. Knöpfe
 * im Kopf und j/k, solange nicht getippt wird. Aufgaben lesen `data-task-id`, alle anderen Arten `data-step-id`.
 */
export function ListStepper({ kind, id, onOpen, labels }: { kind: DetailKind; id: string | undefined; onOpen: (id: string) => void; labels?: { prev: string; next: string } }) {
  const [around, setAround] = useState<{ prev?: string; next?: string }>({});
  useEffect(() => {
    if (!id) return;
    const calc = () => {
      const ids = kind === 'task' ? visibleIds('[data-task-id]', (el) => el.dataset.taskId) : visibleIds(`[data-step-kind="${kind}"][data-step-id]`, (el) => el.dataset.stepId);
      const i = ids.indexOf(id);
      setAround(i < 0 ? {} : { prev: ids[i - 1], next: ids[i + 1] });
    };
    calc();
    // die Ansicht kann sich ändern (Live-Abgleich, Filter, Ziehen)
    const main = document.querySelector('[data-shell-main]');
    const mo = main ? new MutationObserver(() => calc()) : null;
    if (main && mo) mo.observe(main, { childList: true, subtree: true });
    return () => mo?.disconnect();
  }, [id, kind]);
  const ref = useRef(around);
  ref.current = around;
  const open = useRef(onOpen);
  open.current = onOpen;
  useEffect(() => {
    if (!id) return;
    const on = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || (e.key !== 'j' && e.key !== 'k')) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable || el.closest('[data-shell-main],[role="menu"],[role="listbox"]'))) return;
      const next = e.key === 'j' ? ref.current.next : ref.current.prev;
      if (next) (e.preventDefault(), open.current(next));
    };
    document.addEventListener('keydown', on);
    return () => document.removeEventListener('keydown', on);
  }, [id]);
  if (!around.prev && !around.next) return null;
  const prev = labels?.prev ?? t('detail.prevItem');
  const next = labels?.next ?? t('detail.nextItem');
  return (
    <span className="inline-flex" role="group" aria-label={t('myday.stepping')} data-list-stepper={kind}>
      <button type="button" className={btn} disabled={!around.prev} onClick={() => around.prev && onOpen(around.prev)} data-day-prev="" title={prev} aria-label={prev}>
        <ChevronUp className="size-4" aria-hidden />
      </button>
      <button type="button" className={btn} disabled={!around.next} onClick={() => around.next && onOpen(around.next)} data-day-next="" title={next} aria-label={next}>
        <ChevronDown className="size-4" aria-hidden />
      </button>
    </span>
  );
}
