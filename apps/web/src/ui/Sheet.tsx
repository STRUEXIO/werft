import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { t } from '../i18n/index.js';
import { fitFocused } from '../platform/keyboardFit.js';
import { captureTrigger, returnFocus } from '../platform/focusReturn.js';
import { useDockable } from './useMedia.js';
import type { DetailKind } from '@werft/contracts';
import { DetailModeToggle, useDetailFull } from './detailMode.js';
import { ListStepper } from './ListStepper.js';

/**
 * 0.206.0 (ADR 0213): docked side strips. As long as one is open, the main area (`[data-shell-main]`) by its
 * width to the left (CSS in index.css over `html[data-sheet-docked]` and `--dock-width`) – ADR 0223: Only with
 * enough space, otherwise it is above ()`html[data-sheet-floating]`.
 */
const dockedMap = new Map<symbol, number>();
/** File workstation: measures its width itself so that the main area remains usable – always avoids */
const alwaysPush = new Set<symbol>();
/**
 * When you close, the main area will only recede once the bar has disappeared after it has closed, and a click
 * will hit what you see, and the timer is just the fallback level.
 */
const undockTimers = new Map<symbol, ReturnType<typeof setTimeout>>();
const UNDOCK_FALLBACK = 1000;
function undock(id: symbol) {
  clearTimeout(undockTimers.get(id));
  undockTimers.delete(id);
  alwaysPush.delete(id);
  if (dockedMap.delete(id)) syncDock();
}
/**
 * ADR 0223: Do not dodge until the main area has enough space (lists with title, status, labels and buttons in
 * one line).Otherwise, the bar is located full height above the content (with shadow) – the content remains
 * operable: one click on another task changes, one click on free space closes.
 */
export const DOCK_PUSH_MIN_MAIN_REM = 64;
function syncDock() {
  const root = document.documentElement;
  const widest = Math.max(0, ...dockedMap.values());
  if (!widest) {
    root.removeAttribute('data-sheet-docked');
    root.removeAttribute('data-sheet-floating');
    root.style.removeProperty('--dock-width');
    return;
  }
  const rem = parseFloat(getComputedStyle(root).fontSize) || 16;
  const widestId = [...dockedMap.entries()].find(([, w]) => w === widest)?.[0];
  const push = (!!widestId && alwaysPush.has(widestId)) || root.clientWidth - widest >= DOCK_PUSH_MIN_MAIN_REM * rem;
  root.style.setProperty('--dock-width', `${widest}px`);
  if (push) {
    root.setAttribute('data-sheet-docked', '');
    root.removeAttribute('data-sheet-floating');
  } else {
    root.setAttribute('data-sheet-floating', '');
    root.removeAttribute('data-sheet-docked');
  }
}

/** Contents of a sidebar learn whether it is docked (e.g. file workstation: single column with tabs) */
const DockedContext = createContext<{ docked: boolean; narrow: boolean; full: boolean }>({ docked: false, narrow: false, full: false });
/** `narrow`: docked, but narrower than 60rem – content with side column (file workstation) then shows it as a rider */
export const useSheetDocked = () => useContext(DockedContext);

/**
 * Width of the docked file workstation: as wide as possible (up to 76rem), but the main area keeps at least
 * 40rem (area bar + shelf side by side); never narrower than the task bar (41rem).
 */
function workspaceDockPx(rem: number, vw: number) {
  return Math.min(vw - 16 * rem, Math.max(41 * rem, Math.min(76 * rem, vw - 41 * rem)));
}

/** Clicking on something operable in the main area (line, card, button...) changes the content – only free area closes */
const INTERACTIVE =
  'a,button,input,select,textarea,label,summary,[contenteditable="true"],[role="button"],[role="checkbox"],[role="radio"],[role="switch"],[role="tab"],[role="link"],[role="menuitem"],[role="option"],[role="row"],[role="gridcell"],[role="slider"],[draggable="true"],[data-task-id],[data-file-id],[data-folder-id],[data-dock-keep],tr,li[tabindex],[tabindex]:not([tabindex="-1"])';
export function closesDocked(target: Element | null): boolean {
  if (!target?.closest?.('[data-shell-main]')) return false;
  return !target.closest(INTERACTIVE);
}

/** Is the target in another (open) window? */
const otherDialog = (e: Event) => {
  const target = ((e as CustomEvent<{ originalEvent?: Event }>).detail?.originalEvent?.target ?? e.target) as HTMLElement | null;
  return !!target?.closest?.('[role="dialog"], [role="alertdialog"]');
};

/** Side window (desktop on the right, on the mobile phone, full screen) with focus guidance and esc */
export function Sheet({
  open,
  onClose,
  title,
  children,
  wide,
  navigation,
  under,
  header,
  tinted,
  onCloseAutoFocus,
  dock,
  full: fullProp,
  modeToggle,
  detail,
  step,
  fullLayout,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  wide?: boolean | 'workspace';
  navigation?: ReactNode;
  /**
   * Assumption 0.58 F01: another window is above (task above the file workstation) and then it remains open, but
   * below it – without focus trap, esc or click close next to it only the upper one.
   */
  under?: boolean;
  /**
   * Briefing “Sidebars” (ADR 0175): fixed head of the content (title, storage status, menu) instead of the small
   * window line – stops when scrolling and changing the tab. `title` remains as an accessible window name.
   */
  header?: ReactNode;
  /** Contents already consist of individual cards; otherwise, it will receive a common white area. */
  tinted?: boolean;
  /** An explicit navigation target can replace the normal focus return. */
  onCloseAutoFocus?: (event: Event) => void;
  /**
   * 0.205.0/0.206.0 (ADR 0212/0213): Detail sidebar - docked to the wide screen next to the content, without
   * darkening and focus trap. Clicking on another entry changes the content, clicking on free area in the main
   * area closes. Esc and close remain below (narrow) as before as a window above the content. ADR 0226: `'float'`
   * – even the wide file workstation follows the rule ADR 0223 (besides a note, it is above the contents instead
   * of pushing the note together).
   */
  dock?: boolean | 'float';
  /**
   * ADR 0359: Full screen – the window covers the whole side; the contents arrange themselves in columns and
   * scroll per column ()`useSheetDocked().full`No docking; esc and closing as always.
   */
  full?: boolean;
  /** ADR 0359: Sidebar/full screen switch in the head (before closing) */
  modeToggle?: ReactNode;
  /**
   * ADR 0360: type of detail view - full screen according to the choice of the person (for all, for each type,
   * default of the instance) including the switch in the head`fullLayout` the common framework arranges the
   * contents: legible width, sections in two columns.
   */
  detail?: DetailKind;
  /** ADR 0360: Scrolling through the displayed list (buttons in the head, j/k) – lines carry `stepAttrs(kind, id)` */
  step?: { id: string; onOpen: (id: string) => void };
  /** ADR 0359/0360: the contents arrange themselves in the full screen */
  fullLayout?: 'own';
}) {
  const chosenFull = useDetailFull(detail ?? 'task');
  const full = fullProp ?? (detail ? chosenFull : false);
  const dockable = useDockable();
  // Hold on when opened: a window that is reduced in size over 1280 px while open remains in
  // of its kind (otherwise Radix rebuilds the content and open sub-windows/inputs were lost)
  const mode = useRef<{ open: boolean; dockable: boolean }>({ open: false, dockable });
  if (open && !mode.current.open) mode.current.dockable = dockable;
  mode.current.open = open;
  const docked = !!dock && mode.current.dockable && !under && !full;
  // F05: Recognize trigger when opening – Close returns the focus there (even after closing movement)
  const trigger = useRef<ReturnType<typeof captureTrigger>>(null);
  const openedAt = useRef(0);
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    trigger.current = captureTrigger();
    openedAt.current = performance.now();
  }, [open]);
  // Docked: Report width so that the main area escapes (from the fixed width of the strip, not measured –)
  // during the overlaying movement, the measurement would be unreliable
  const dockId = useRef(Symbol('sheet'));
  // File workstation: broad (preview and feedback side by side), left at least 24rem content visible
  // ADR 0226: above a note, the workstation remains as narrow as the task bar (rider instead of side column)
  const dockRem = wide === 'workspace' ? (dock === 'float' ? 41 : -1) : navigation ? 41 : wide ? 36 : 32;
  const [dockPx, setDockPx] = useState(0);
  const [narrowDock, setNarrowDock] = useState(false);
  const ctx = useMemo(() => ({ docked, narrow: docked && narrowDock, full }), [docked, narrowDock, full]);
  useEffect(() => {
    const id = dockId.current;
    if (!open || !docked) return;
    clearTimeout(undockTimers.get(id));
    undockTimers.delete(id);
    const set = () => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const w = dockRem < 0 ? workspaceDockPx(rem, document.documentElement.clientWidth) : Math.min(dockRem * rem, document.documentElement.clientWidth);
      dockedMap.set(id, w);
      if (dockRem < 0 && dock !== 'float') alwaysPush.add(id);
      setDockPx(w);
      setNarrowDock(w < 60 * rem);
      syncDock();
    };
    set();
    window.addEventListener('resize', set);
    return () => {
      window.removeEventListener('resize', set);
      undockTimers.set(id, setTimeout(() => undock(id), UNDOCK_FALLBACK));
    };
  }, [open, docked, dockRem, dock]);
  // Strip removed (end of closing movement or left view) → main area again full width
  useEffect(() => {
    const id = dockId.current;
    return () => undock(id);
  }, []);
  const openRef = useRef(open);
  openRef.current = open;
  // stable (otherwise React calls the Ref with zero on each drawing)
  const panelRef = useCallback((node: HTMLDivElement | null) => {
    panel.current = node;
    if (!node && !openRef.current) undock(dockId.current);
  }, []);
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && !under && onClose()} modal={!under && !docked}>
      <Dialog.Portal>
        {!under && !docked && !full && <Dialog.Overlay className="sheet-overlay fixed inset-0 z-40 bg-black/20 dark:bg-black/50" />}
        <Dialog.Content
          ref={panelRef}
          aria-describedby={undefined}
          // Notes (e.g. “undo”) are outside – a click on them does not close the window
          onInteractOutside={(e) => {
            const original = (e as CustomEvent<{ originalEvent?: Event & { werftToast?: boolean } }>).detail?.originalEvent;
            if (original?.werftToast) e.preventDefault();
            // F05: Click during the closing movement that reopens this window (next task) – Radix evaluates
            // “next to it” only after clicking; an event from before opening does not close again
            if (original && original.timeStamp < openedAt.current) e.preventDefault();
            // Approval 0.58 F01: a window open above (task over file/note) does not close the lower
            if (otherDialog(e) || under) e.preventDefault();
            // docked: only one click closes free area in the main area (not header, menus, lines, buttons)
            else if (docked && !closesDocked(((original?.target ?? e.target) as Element | null) ?? null)) e.preventDefault();
          }}
          onFocusOutside={(e) => {
            if (otherDialog(e) || under || docked) e.preventDefault();
          }}
          onEscapeKeyDown={(e) => {
            if (e.target instanceof HTMLInputElement && e.target.matches('[data-escape-clears]') && e.target.value) { e.preventDefault(); return; }
            if (e.target instanceof Element && e.target.closest('[data-editor-popup]')) { e.preventDefault(); return; }
            // A freshly opened portal can already be visible before Radix compares the levels in effect.
            // Escape also belongs in this short transition only to the uppermost window.
            const top = [...document.querySelectorAll<HTMLElement>('[role="dialog"][data-state="open"]')].at(-1);
            const closeAbove = top && top !== panel.current ? top.querySelector<HTMLElement>('[data-dialog-close], [data-sheet-close]') : null;
            if (closeAbove) { e.preventDefault(); e.stopImmediatePropagation(); closeAbove.click(); return; }
            if (!under) return;
            // If this window is at the bottom, Esc is the upper one (Radix gives Esc to the last one open).
            e.preventDefault();
            document.querySelector<HTMLElement>('[role="dialog"]:not([inert]) [data-sheet-close]')?.click();
          }}
          onOpenAutoFocus={(e) => {
            if (under) e.preventDefault();
            // docked: the focus remains in the list if you continue to browse from there
            if (docked && document.activeElement?.closest('[data-day-list],[data-dock-follow]')) e.preventDefault();
          }}
          onCloseAutoFocus={(e) => {
            onCloseAutoFocus?.(e);
            if (e.defaultPrevented) return;
            // Has the view already set the focus during the closing movement (e.g., on the last shown view)
            // file), it remains there; otherwise back to the trigger
            const active = document.activeElement as HTMLElement | null;
            const placed = !!active && active !== document.body && !panel.current?.contains(active);
            if (placed || returnFocus(trigger.current)) e.preventDefault();
          }}
          {...(under ? { 'aria-hidden': true, inert: true } : {})}
          // F07: the focused field remains visible in the on-screen keyboard
          onFocusCapture={(e) => fitFocused(e.target)}
          data-docked={docked ? '' : undefined}
          data-sheet-full={full ? '' : undefined}
          style={docked && wide === 'workspace' && dockPx ? { maxWidth: dockPx } : undefined}
          className={full ? `sheet-full fixed inset-0 ${under ? 'z-30' : 'z-40'} flex flex-col bg-zinc-100 outline-none dark:bg-zinc-900` : `sheet-panel fixed inset-y-0 right-0 ${under ? 'z-30' : docked ? 'z-30' : 'z-40'} ${docked ? 'sheet-docked border-l border-zinc-200 shadow-none dark:border-zinc-800' : ''} flex w-full flex-col bg-white shadow-xl outline-none dark:bg-zinc-950 ${navigation ? 'sm:max-w-[41rem]' : wide === 'workspace' ? (docked ? '' : 'sm:max-w-xl lg:max-w-[min(76rem,calc(100vw-4rem))]') : wide ? 'sm:max-w-xl' : 'sm:max-w-lg'}`}
        >
          <div className={`flex items-center gap-2 border-b border-zinc-200 dark:border-zinc-800 ${full ? 'bg-white px-4 py-1 lg:px-6 dark:bg-zinc-950' : ''} ${header ? 'px-2 py-1 pt-[max(0.25rem,env(safe-area-inset-top))] sm:px-4' : 'px-4 py-2 pt-[max(0.5rem,env(safe-area-inset-top))]'}`}>
            <Dialog.Title className={header ? 'sr-only' : 'min-w-0 flex-1 break-words text-base font-semibold'}>{title}</Dialog.Title>
            {header && <div className="min-w-0 flex-1"><DockedContext.Provider value={ctx}>{header}</DockedContext.Provider></div>}
            {step && detail && detail !== 'task' && (full || docked) && <ListStepper kind={detail} id={step.id} onOpen={step.onOpen} />}
            {modeToggle ?? (detail ? <DetailModeToggle kind={detail} /> : null)}
            <Dialog.Close data-sheet-close="" className="grid size-11 shrink-0 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800" aria-label={t('common.close')}>
              <X className="size-5" aria-hidden />
            </Dialog.Close>
          </div>
          {full && fullLayout !== 'own' && detail ? <div className="min-h-0 min-w-0 flex-1 overflow-y-auto" data-sheet-scroll="" data-sheet-full-body=""><div className="sheet-full-auto w-full p-4 lg:p-6" data-sheet-full-frame={detail}><div className="sheet-full-flow"><DockedContext.Provider value={ctx}>{tinted ? children : <div className="sheet-surface">{children}</div>}</DockedContext.Provider></div></div></div> : full ? <div className="min-h-0 min-w-0 flex-1 overflow-hidden" data-sheet-scroll="" data-sheet-full-body=""><DockedContext.Provider value={ctx}>{children}</DockedContext.Provider></div> : navigation ? <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
            <div className="order-2 shrink-0 border-t border-zinc-200 bg-zinc-50 pb-[env(safe-area-inset-bottom)] sm:order-1 sm:w-20 sm:border-t-0 sm:border-r sm:py-3 dark:border-zinc-800 dark:bg-zinc-900">{navigation}</div>
            <div className="order-1 min-h-0 min-w-0 flex-1 overflow-y-auto bg-zinc-100 p-3 sm:order-2 sm:p-4 dark:bg-zinc-900" data-sheet-scroll=""><DockedContext.Provider value={ctx}>{tinted ? children : <div className="sheet-surface">{children}</div>}</DockedContext.Provider></div>
          </div> : <div className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-zinc-100 p-3 sm:p-4 dark:bg-zinc-900" data-sheet-scroll=""><DockedContext.Provider value={ctx}>{tinted ? children : <div className="sheet-surface">{children}</div>}</DockedContext.Provider></div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
