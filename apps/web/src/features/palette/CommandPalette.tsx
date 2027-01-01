import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useRouterState } from '@tanstack/react-router';
import { useSearch } from '../../platform/queries.js';
import { Search } from 'lucide-react';
import { captureTrigger, returnFocus } from '../../platform/focusReturn.js';
import * as D from '@radix-ui/react-dialog';
import { t } from '../../i18n/index.js';

// Load content only when opened (start package budget a3)
const PaletteBody = lazy(() => import('./PaletteBody.js').then((m) => ({ default: m.PaletteBody })));
const ShortcutList = lazy(() => import('./PaletteBody.js').then((m) => ({ default: m.ShortcutList })));

/**
 * Command range (package P7, Ctrl/➳ + K) – one of the three cross-project locations: jump, search, act. Pages
 * log their actions via `usePaletteActions` (e.g. “New task” in the project); tasks and projects find the
 * server search – only what the person is allowed to see.
 */

export interface PaletteAction {
  id: string;
  label: string;
  /** Additional search words */
  keywords?: string;
  hint?: string;
  icon?: ReactNode;
  run: () => void;
}

/* ---------- Notification of actions by pages ---------- */

const registry = new Map<string, PaletteAction[]>();
let snapshot: PaletteAction[] = [];
const listeners = new Set<() => void>();
const publish = () => {
  snapshot = [...registry.values()].flat();
  listeners.forEach((l) => l());
};

export function usePaletteActions(key: string, actions: PaletteAction[]) {
  const ref = useRef(actions);
  ref.current = actions;
  const sig = actions.map((a) => `${a.id}:${a.label}`).join('|');
  useEffect(() => {
    // Run over the reference: always the current status of the page
    registry.set(key, ref.current.map((a, i) => ({ ...a, run: () => ref.current[i]?.run() })));
    publish();
    return () => {
      registry.delete(key);
      publish();
    };
  }, [key, sig]);
}

export const useContextActions = () =>
  useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => snapshot,
  );

/* ---------- Opening from anywhere ---------- */

const OPEN = 'werft:palette';
const SHORTCUTS = 'werft:shortcuts';
export const openPalette = (query = '') => window.dispatchEvent(new CustomEvent(OPEN, { detail: query }));
export const openShortcuts = () => window.dispatchEvent(new Event(SHORTCUTS));
export const openInbox = () => window.dispatchEvent(new Event('werft:inbox'));

const typing = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

/** Insert once per side (shell): keyboard shortcut Ctrl/➳ + K and “?” */
export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [everywhere, setEverywhere] = useState(false);
  const pathname = useRouterState({ select: s => s.location.pathname });
  const here = /^\/p\/([0-9a-f-]{36})/i.exec(pathname)?.[1];
  const term = query.trim();
  const ready = open && term === submitted;
  // Start the request in parallel with the lazy result list. Only expose exact matches.
  const found = useSearch(ready ? term : '', everywhere ? undefined : here);
  useEffect(() => {
    if (!open) {
      setEverywhere(false);
      setSubmitted('');
      return;
    }
    if (ready) return;
    // Spaces also restart the delay while the user is still typing.
    const timer = setTimeout(() => setSubmitted(term), 150);
    return () => clearTimeout(timer);
  }, [open, query, ready, term]);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<ReturnType<typeof captureTrigger>>(null);
  const [help, setHelp] = useState(false);
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (!input.current) trigger.current = captureTrigger();
        setQuery('');
        setOpen((o) => !o);
      } else if (e.key === '?' && !typing(e.target) && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        setHelp(true);
      }
    };
    const onOpen = (e: Event) => {
      trigger.current = captureTrigger();
      setQuery(typeof (e as CustomEvent).detail === 'string' ? (e as CustomEvent).detail : '');
      setOpen(true);
    };
    const onHelp = () => setHelp(true);
    window.addEventListener('keydown', onKey);
    window.addEventListener(OPEN, onOpen);
    window.addEventListener(SHORTCUTS, onHelp);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener(OPEN, onOpen);
      window.removeEventListener(SHORTCUTS, onHelp);
    };
  }, []);
  return (
    <>
      <D.Root open={open} onOpenChange={setOpen}>
        <D.Portal>
          <D.Overlay className="fixed inset-0 z-50 bg-black/30 dark:bg-black/60" />
          <D.Content
            onOpenAutoFocus={event => {
              event.preventDefault();
              input.current?.focus();
            }}
            onCloseAutoFocus={event => {
              if (returnFocus(trigger.current)) event.preventDefault();
            }}
            aria-describedby={undefined}
            className="fixed top-[10vh] left-1/2 z-50 w-[calc(100vw-24px)] max-w-xl -translate-x-1/2 overflow-hidden rounded-2xl bg-white shadow-2xl outline-none dark:bg-zinc-900"
          >
            <D.Title className="sr-only">{t('palette.title')}</D.Title>
            <div className="flex items-center gap-2 border-b border-zinc-200 px-4 dark:border-zinc-800">
              <Search className="size-5 shrink-0 text-zinc-400" aria-hidden />
              <input
                ref={input}
                autoFocus
                role="combobox"
                aria-expanded
                aria-controls="palette-list"
                aria-label={t('palette.placeholder')}
                placeholder={t('palette.placeholder')}
                value={query}
                onKeyDown={event => {
                  // The results list handles Enter first when a current option is available.
                  if (event.key !== 'Enter' || event.defaultPrevented || event.nativeEvent.isComposing || term.length < 2) return;
                  event.preventDefault();
                  setSubmitted(term);
                }}
                onChange={event => setQuery(event.target.value)}
                className="min-h-14 flex-1 bg-transparent text-base outline-none"
              />
            </div>
            {open && (
              <Suspense fallback={<p id="palette-list" role="listbox" aria-busy="true" className="p-4 text-sm text-zinc-500">{t('common.loading')}</p>}>
                <PaletteBody found={found} here={here} everywhere={everywhere} setEverywhere={setEverywhere} input={input} q={query} onClose={() => { setOpen(false); setQuery(''); }} onHelp={() => setHelp(true)} />
              </Suspense>
            )}
          </D.Content>
        </D.Portal>
      </D.Root>
      <D.Root open={help} onOpenChange={setHelp}>
        <D.Portal>
          <D.Overlay className="fixed inset-0 z-50 bg-black/30 dark:bg-black/60" />
          <D.Content
            aria-describedby={undefined}
            className="fixed top-1/2 left-1/2 z-50 max-h-[85vh] w-[calc(100vw-24px)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl bg-white p-4 shadow-2xl outline-none dark:bg-zinc-900"
          >
            <D.Title className="text-lg font-semibold">{t('keys.title')}</D.Title>
            {help && (
              <Suspense fallback={null}>
                <ShortcutList />
              </Suspense>
            )}
          </D.Content>
        </D.Portal>
      </D.Root>
    </>
  );
}

