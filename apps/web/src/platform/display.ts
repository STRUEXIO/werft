import { useSyncExternalStore } from 'react';
import { DEFAULT_DISPLAY_PREFS, type DetailKind, type DetailMode, type DisplayPrefs, type InsightTool, type MeDto } from '@werft/contracts';

/** Mirror of contracts INSIGHT_TOOLS (no value import from contracts in the start bundle – zod) */
const INSIGHT_TOOLS: InsightTool[] = ['tasks', 'time', 'resources', 'goals', 'budget', 'events', 'approvals', 'intake', 'journal', 'files', 'polls'];
import { api } from './api.js';
import { storage } from './storage.js';
import { applyLanguage, storedLanguage, type Language } from '../i18n/index.js';

/**
 * 0.151 (ADR 0153): persönliche Darstellung – System/Hell/Dunkel, Dichte, Bewegung.
 * `public/theme-boot.js` wendet den lokalen Startwert schon vor dem ersten Zeichnen an; hier wird er geändert,
 * mit dem Konto abgeglichen (Konto gewinnt, sobald es einen Wert hat) und an <html> gespiegelt.
 * Ohne Anmeldung bleibt die Wahl gerätebezogen.
 */
const KEY = 'werft.display';
type Boot = { apply: (d: Partial<DisplayPrefs>) => void; current: Partial<DisplayPrefs> };
const boot = (): Boot | undefined => (window as unknown as { __werftDisplay?: Boot }).__werftDisplay;
const listeners = new Set<() => void>();
let version = 0;

function valid(d: unknown): DisplayPrefs {
  const x = (d && typeof d === 'object' ? d : {}) as Partial<DisplayPrefs>;
  return {
    theme: x.theme === 'light' || x.theme === 'dark' ? x.theme : 'system',
    density: x.density === 'compact' ? 'compact' : 'normal',
    motion: x.motion === 'reduced' ? 'reduced' : 'subtle',
    toolbar: x.toolbar === 'icons' || x.toolbar === 'text' ? x.toolbar : 'auto',
    insights: x.insights === 'off' ? 'off' : 'on',
    style: x.style === 'calm' ? 'calm' : 'lively',
    ...(x.width === 'full' ? { width: 'full' as const } : {}),
    insightsHidden: Array.isArray(x.insightsHidden) ? INSIGHT_TOOLS.filter((k) => x.insightsHidden!.includes(k)) : [],
    ...detailsOf(x.details),
  };
}
/** ADR 0359/0360: `all` for every kind, single kinds as exceptions (side panel or full screen) */
/** Wie DETAIL_KINDS in den Verträgen – hier eigens, damit der Startcode keine Schemas (zod) mitlädt (Startbudget) */
export const DETAIL_KIND_LIST: readonly DetailKind[] = ['task', 'file', 'event', 'contact', 'intake', 'decision', 'poll', 'budget', 'goal', 'shift', 'journal'];
const DETAIL_KEYS: (DetailKind | 'all')[] = ['all', ...DETAIL_KIND_LIST];
function detailsOf(d: unknown): Pick<DisplayPrefs, 'details'> {
  if (!d || typeof d !== 'object') return {};
  const out: Partial<Record<DetailKind | 'all', DetailMode>> = {};
  for (const k of DETAIL_KEYS) {
    const v = (d as Record<string, unknown>)[k];
    if (v === 'full' || v === 'sheet') out[k] = v;
  }
  return Object.keys(out).length ? { details: out } : {};
}

export function currentDisplay(): DisplayPrefs {
  return valid(boot()?.current ?? storage.get(KEY));
}

/** Auflösen und an <html> setzen (gleiche Regeln wie theme-boot.js) */
function paint(d: DisplayPrefs) {
  const b = boot();
  if (b) {
    b.current = d;
    b.apply(d);
    return;
  }
  const root = document.documentElement;
  const dark = d.theme === 'dark' || (d.theme === 'system' && !!window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  root.dataset.theme = dark ? 'dark' : 'light';
  root.dataset.themeChoice = d.theme;
  root.dataset.density = d.density;
  root.dataset.motion = d.motion;
  root.dataset.style = d.style;
  root.style.colorScheme = dark ? 'dark' : 'light';
}

/** Lokal anwenden (Vorschau oder gespeicherte Wahl) – ohne Konto */
export function applyDisplay(d: DisplayPrefs, persist = true) {
  if (persist) storage.set(KEY, d);
  paint(d);
  version++;
  listeners.forEach((l) => l());
}

/** Wählen: sofort sichtbar, dann im Konto (andere Geräte übernehmen es) */
export async function saveDisplay(d: DisplayPrefs, signedIn: boolean) {
  applyDisplay(d);
  if (signedIn) await api.put('/api/me/display', d);
}

/** Konto ↔ Gerät: hat das Konto einen Wert, gilt er; sonst wird eine schon getroffene Gerätewahl übernommen */
export function syncDisplay(me: MeDto | null | undefined) {
  if (!me) return;
  const local = storage.get<DisplayPrefs>(KEY);
  if (me.display) {
    const server = valid(me.display);
    if (JSON.stringify(server) !== JSON.stringify(currentDisplay())) applyDisplay(server);
  } else if (local && JSON.stringify(valid(local)) !== JSON.stringify(DEFAULT_DISPLAY_PREFS)) {
    void api.put('/api/me/display', valid(local)).catch(() => {});
  }
}

/**
 * ADR 0244: language – the account wins once it has a value; a choice made on this device before signing in is
 * carried into the account. Changing the active language reloads (texts are loaded once before the first paint).
 */
export function syncLanguage(me: MeDto | null | undefined) {
  if (!me) return;
  const account = me.user.language ?? null;
  const local = storedLanguage();
  if (account) {
    if (account !== local) applyLanguage(account);
  } else if (local) {
    void api.put('/api/me/language', { language: local }).catch(() => {});
  }
}

/** Choose a language (`null` = follow the browser): stored in the account, then applied (may reload) */
export async function saveLanguage(choice: Language | null, signedIn: boolean) {
  if (signedIn) await api.put('/api/me/language', { language: choice });
  applyLanguage(choice);
}

export const subscribeDisplay = (l: () => void) => (listeners.add(l), () => listeners.delete(l));

export function useDisplayPrefs(): DisplayPrefs {
  useSyncExternalStore(subscribeDisplay, () => version);
  return currentDisplay();
}

/** Tatsächlich aufgelöster Modus (folgt auch dem System im Modus „System“) */
export function useResolvedTheme(): 'light' | 'dark' {
  return useSyncExternalStore(
    (l) => {
      const mo = new MutationObserver(l);
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
      return () => mo.disconnect();
    },
    () => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'),
  );
}

/** ADR 0246: is the insight strip of this tool shown for me? */
export function useInsights(tool: InsightTool): boolean {
  const d = useDisplayPrefs();
  return d.insights === 'on' && !d.insightsHidden.includes(tool);
}

/** ADR 0246: hide/show one tool's strip – saved at once (account, all devices) */
export async function setInsightHidden(tool: InsightTool, hidden: boolean) {
  const d = currentDisplay();
  const next = hidden ? [...d.insightsHidden, tool] : d.insightsHidden.filter((k) => k !== tool);
  await saveDisplay({ ...d, insightsHidden: INSIGHT_TOOLS.filter((k) => next.includes(k)) }, true);
}

/** ADR 0248: lively look (colours, pictures, greetings) – false in the calm look */
export function useLively(): boolean {
  return useDisplayPrefs().style !== 'calm';
}
