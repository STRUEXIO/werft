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
 * 0.206.0 (ADR 0213): angedockte Seitenleisten. Solange eine offen ist, rückt der Hauptbereich (`[data-shell-main]`)
 * um ihre Breite nach links (CSS in index.css über `html[data-sheet-docked]` und `--dock-width`) – ADR 0223: nur bei
 * genug Platz, sonst liegt sie darüber (`html[data-sheet-floating]`).
 */
const dockedMap = new Map<symbol, number>();
/** Datei-Arbeitsplatz: bemisst seine Breite selbst so, dass der Hauptbereich nutzbar bleibt – weicht immer aus */
const alwaysPush = new Set<symbol>();
/**
 * Beim Schließen weicht der Hauptbereich erst zurück, wenn die Leiste nach ihrer Schließbewegung verschwunden ist – ein
 * Klick währenddessen trifft, was man sieht. Der Zeitgeber ist nur die Rückfallebene.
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
 * ADR 0223: Ausweichen nur, wenn der Hauptbereich danach noch genug Platz hat (Listen mit Titel, Status, Labels und
 * Knöpfen in einer Zeile). Sonst liegt die Leiste in voller Höhe über dem Inhalt (mit Schatten) – der Inhalt
 * bleibt bedienbar: ein Klick auf eine andere Aufgabe wechselt, ein Klick auf freie Fläche schließt.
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

/** Inhalt einer Seitenleiste erfährt, ob sie angedockt ist (z. B. Datei-Arbeitsplatz: einspaltig mit Reitern) */
const DockedContext = createContext<{ docked: boolean; narrow: boolean; full: boolean }>({ docked: false, narrow: false, full: false });
/** `narrow`: angedockt, aber schmaler als 60rem – Inhalte mit Nebenspalte (Datei-Arbeitsplatz) zeigen sie dann als Reiter */
export const useSheetDocked = () => useContext(DockedContext);

/**
 * Breite des angedockten Datei-Arbeitsplatzes: so breit wie möglich (bis 76rem), aber der Hauptbereich behält
 * mindestens 40rem (Bereichsleiste + Ablage nebeneinander); nie schmaler als die Aufgabenleiste (41rem).
 */
function workspaceDockPx(rem: number, vw: number) {
  return Math.min(vw - 16 * rem, Math.max(41 * rem, Math.min(76 * rem, vw - 41 * rem)));
}

/** Klick im Hauptbereich auf etwas Bedienbares (Zeile, Karte, Knopf …) wechselt den Inhalt – nur freie Fläche schließt */
const INTERACTIVE =
  'a,button,input,select,textarea,label,summary,[contenteditable="true"],[role="button"],[role="checkbox"],[role="radio"],[role="switch"],[role="tab"],[role="link"],[role="menuitem"],[role="option"],[role="row"],[role="gridcell"],[role="slider"],[draggable="true"],[data-task-id],[data-file-id],[data-folder-id],[data-dock-keep],tr,li[tabindex],[tabindex]:not([tabindex="-1"])';
export function closesDocked(target: Element | null): boolean {
  if (!target?.closest?.('[data-shell-main]')) return false;
  return !target.closest(INTERACTIVE);
}

/** Liegt das Ziel in einem anderen (darüber geöffneten) Fenster? */
const otherDialog = (e: Event) => {
  const target = ((e as CustomEvent<{ originalEvent?: Event }>).detail?.originalEvent?.target ?? e.target) as HTMLElement | null;
  return !!target?.closest?.('[role="dialog"], [role="alertdialog"]');
};

/** Seitliches Fenster (Desktop rechts, am Handy bildschirmfüllend) mit Fokusführung und Esc */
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
   * Abnahme 0.58 F01: ein anderes Fenster liegt darüber (Aufgabe über dem Datei-Arbeitsplatz). Dann bleibt dieses
   * offen, aber darunter – ohne Fokusfalle, Esc oder Klick daneben schließen nur das obere.
   */
  under?: boolean;
  /**
   * Briefing „Seitenleisten“ (ADR 0175): fester Kopf des Inhalts (Titel, Speicherstatus, Menü) statt der kleinen
   * Fensterzeile – bleibt beim Scrollen und Reiterwechsel stehen. `title` bleibt als zugänglicher Fenstername.
   */
  header?: ReactNode;
  /** Inhalt besteht bereits aus einzelnen Karten; sonst erhält er eine gemeinsame weiße Fläche. */
  tinted?: boolean;
  /** Ein ausdrückliches Navigationsziel kann die normale Fokusrückgabe ersetzen. */
  onCloseAutoFocus?: (event: Event) => void;
  /**
   * 0.205.0/0.206.0 (ADR 0212/0213): Detail-Seitenleiste – am breiten Bildschirm angedockt neben dem Inhalt, ohne
   * Abdunkeln und Fokusfalle. Ein Klick auf einen anderen Eintrag wechselt den Inhalt, ein Klick auf freie Fläche im
   * Hauptbereich schließt. Esc und Schließen bleiben. Darunter (schmal) wie bisher als Fenster über dem Inhalt.
   * ADR 0226: `'float'` – auch der breite Datei-Arbeitsplatz folgt der Regel aus ADR 0223 (neben einer Notiz liegt er
   * über dem Inhalt, statt die Notiz zusammenzuschieben).
   */
  dock?: boolean | 'float';
  /**
   * ADR 0359: Vollbild – das Fenster bedeckt die ganze Seite; der Inhalt ordnet sich selbst in Spalten an und scrollt
   * je Spalte (`useSheetDocked().full`). Kein Andocken; Esc und Schließen wie immer.
   */
  full?: boolean;
  /** ADR 0359: Umschalter Seitenleiste/Vollbild im Kopf (vor dem Schließen) */
  modeToggle?: ReactNode;
  /**
   * ADR 0360: Art der Detailansicht – Vollbild nach der Wahl der Person (für alle, je Art, Vorgabe der Instanz) samt
   * Umschalter im Kopf. Ohne eigene Anordnung (`fullLayout`) ordnet das gemeinsame Gerüst den Inhalt: lesbare Breite,
   * Abschnitte in zwei Spalten.
   */
  detail?: DetailKind;
  /** ADR 0360: Blättern durch die angezeigte Liste (Knöpfe im Kopf, j/k) – Zeilen tragen `stepAttrs(kind, id)` */
  step?: { id: string; onOpen: (id: string) => void };
  /** ADR 0359/0360: der Inhalt ordnet sich im Vollbild selbst an */
  fullLayout?: 'own';
}) {
  const chosenFull = useDetailFull(detail ?? 'task');
  const full = fullProp ?? (detail ? chosenFull : false);
  const dockable = useDockable();
  // Art beim Öffnen festhalten: ein Fenster, das während es offen ist über 1280 px hinweg verkleinert wird, bleibt in
  // seiner Art (sonst baut Radix den Inhalt neu auf und offene Unterfenster/Eingaben gingen verloren)
  const mode = useRef<{ open: boolean; dockable: boolean }>({ open: false, dockable });
  if (open && !mode.current.open) mode.current.dockable = dockable;
  mode.current.open = open;
  const docked = !!dock && mode.current.dockable && !under && !full;
  // F05: Auslöser beim Öffnen merken – Schließen gibt den Fokus dorthin zurück (auch nach Schließbewegung)
  const trigger = useRef<ReturnType<typeof captureTrigger>>(null);
  const openedAt = useRef(0);
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    trigger.current = captureTrigger();
    openedAt.current = performance.now();
  }, [open]);
  // angedockt: Breite melden, damit der Hauptbereich ausweicht (aus der festen Breite der Leiste, nicht gemessen –
  // während der Einblendbewegung wäre die Messung unzuverlässig)
  const dockId = useRef(Symbol('sheet'));
  // Datei-Arbeitsplatz: breit (Vorschau und Rückmeldungen nebeneinander), links bleiben mindestens 24rem Inhalt sichtbar
  // ADR 0226: über einer Notiz bleibt der Arbeitsplatz so schmal wie die Aufgabenleiste (Reiter statt Nebenspalte)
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
  // Leiste ganz entfernt (Ende der Schließbewegung oder Ansicht verlassen) → Hauptbereich wieder volle Breite
  useEffect(() => {
    const id = dockId.current;
    return () => undock(id);
  }, []);
  const openRef = useRef(open);
  openRef.current = open;
  // stabil (sonst ruft React den Ref bei jedem Zeichnen mit null auf)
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
          // Hinweise (z. B. „Rückgängig“) liegen außerhalb – ein Klick darauf schließt das Fenster nicht
          onInteractOutside={(e) => {
            const original = (e as CustomEvent<{ originalEvent?: Event & { werftToast?: boolean } }>).detail?.originalEvent;
            if (original?.werftToast) e.preventDefault();
            // F05: Klick während der Schließbewegung, der dieses Fenster neu öffnet (nächste Aufgabe) – Radix wertet
            // „daneben“ erst nach dem Klick aus; ein Ereignis von vor dem Öffnen schließt nicht wieder
            if (original && original.timeStamp < openedAt.current) e.preventDefault();
            // Abnahme 0.58 F01: ein darüber geöffnetes Fenster (Aufgabe über Datei/Notiz) schließt das untere nicht
            if (otherDialog(e) || under) e.preventDefault();
            // angedockt: nur ein Klick auf freie Fläche im Hauptbereich schließt (nicht Kopfzeile, Menüs, Zeilen, Knöpfe)
            else if (docked && !closesDocked(((original?.target ?? e.target) as Element | null) ?? null)) e.preventDefault();
          }}
          onFocusOutside={(e) => {
            if (otherDialog(e) || under || docked) e.preventDefault();
          }}
          onEscapeKeyDown={(e) => {
            if (e.target instanceof Element && e.target.closest('[data-editor-popup]')) { e.preventDefault(); return; }
            // Ein frisch geöffnetes Portal kann schon sichtbar sein, bevor Radix die Ebenen im Effekt abgleicht.
            // Escape gehört auch in diesem kurzen Übergang nur zum obersten Fenster.
            const top = [...document.querySelectorAll<HTMLElement>('[role="dialog"][data-state="open"]')].at(-1);
            const closeAbove = top && top !== panel.current ? top.querySelector<HTMLElement>('[data-dialog-close], [data-sheet-close]') : null;
            if (closeAbove) { e.preventDefault(); e.stopImmediatePropagation(); closeAbove.click(); return; }
            if (!under) return;
            // Liegt dieses Fenster unten, gilt Esc dem oberen (Radix gibt Esc an das zuletzt geöffnete weiter)
            e.preventDefault();
            document.querySelector<HTMLElement>('[role="dialog"]:not([inert]) [data-sheet-close]')?.click();
          }}
          onOpenAutoFocus={(e) => {
            if (under) e.preventDefault();
            // angedockt: der Fokus bleibt in der Liste, wenn man von dort aus weiterblättert
            if (docked && document.activeElement?.closest('[data-day-list],[data-dock-follow]')) e.preventDefault();
          }}
          onCloseAutoFocus={(e) => {
            onCloseAutoFocus?.(e);
            if (e.defaultPrevented) return;
            // Hat die Ansicht den Fokus während der Schließbewegung schon gesetzt (z. B. auf die zuletzt gezeigte
            // Datei), bleibt er dort; sonst zurück an den Auslöser
            const active = document.activeElement as HTMLElement | null;
            const placed = !!active && active !== document.body && !panel.current?.contains(active);
            if (placed || returnFocus(trigger.current)) e.preventDefault();
          }}
          {...(under ? { 'aria-hidden': true, inert: true } : {})}
          // F07: bei Bildschirmtastatur bleibt das fokussierte Feld sichtbar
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
