import { useSyncExternalStore } from 'react';
import type { HintsDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, newOpId } from '../../platform/api.js';
import { toast } from '../../platform/toast.js';

/**
 * Briefing “Jobby” AF08: situational suggestions after a relevant own Event. * Rules (consciously here at one
 * point): - At most one suggestion at the same time; a new one replaces an older one (the older one is the
 * obsolete one). - Do not interfere: as long as a window/popover is drawn or typed, the suggestion waits - at
 * most one minute, then it expires. - No focus theft, no lock: the suggestion appears in a quiet zone and is
 * read aloud (status). - Before showing and before the action, the occasion is re-examined`valid`; without
 * valid action no proposal. - Replies or rejected proposals with `key` do not come back (state per person on
 * the server), `/me/hints`; “Turn off such hints” applies to the type; product tips in the profile as a whole.
 * - Triggered only from responses to own changes of this tab (outgoing basket) – reloading, reconnecting and a
 * second tab generate no hints. Technical errors continue to run via the hints below (toast) and cannot be
 * switched off.
 */
export interface Hint {
  /** Type (for “turn off such hints”) e.g. `unblocked`, `subtasks`, `pin-page` */
  kind: string;
  /** Permanent key: answered once or rejected → not again (e.g. `pin-page:<id>`) */
  key?: string;
  /** Texts are formed only when showing (texts of the reloaded parts) */
  text: () => string;
  action: { label: () => string; run: () => unknown };
  /** Before showing, regularly during showing and before the action */
  valid?: () => boolean | Promise<boolean>;
}

export interface ActiveHint extends Hint {
  id: number;
}

const WAIT_MS = 60_000;
const SHOW_MS = 25_000;

let active: ActiveHint | null = null;

/** Orders from a proposal action to a view that is still appearing (structural aid, task from topic) */
export const requests = { structure: null as string | null, topicTask: null as string | null };
let seq = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/* Condition per person (loaded once per session; carried locally after changes) */
let states: Promise<HintsDto> | null = null;
const loadStates = () => (states ??= api.get<HintsDto>('/api/me/hints').catch((): HintsDto => ({ tips: true, states: {} })));

export function hintStates(): Promise<HintsDto> {
  return loadStates();
}

/** Set state (zero = forgotten). `_tips` = all product tips; `kind:<art>` = a kind of */
export async function setHintState(key: string, state: 'done' | 'dismissed' | 'off' | null): Promise<HintsDto> {
  const r = await api.put<HintsDto>('/api/me/hints', { opId: newOpId(), key, state });
  states = Promise.resolve(r);
  return r;
}

export async function resetHints(): Promise<HintsDto> {
  const r = await api.post<HintsDto>('/api/me/hints/reset', { opId: newOpId() });
  states = Promise.resolve(r);
  return r;
}

/** Reload after logging off/registering another person */
export function forgetHintStates() {
  states = null;
  close();
}

/* Not to interfere */
let pointerDown = false;
if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', () => (pointerDown = true), true);
  window.addEventListener('pointerup', () => (pointerDown = false), true);
  window.addEventListener('pointercancel', () => (pointerDown = false), true);
}

function busy(): boolean {
  if (pointerDown) return true;
  if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return true;
  const a = document.activeElement as HTMLElement | null;
  if (!a) return false;
  if (a.isContentEditable || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT') return true;
  return a.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit'].includes((a as HTMLInputElement).type);
}

const check = async (h: Hint) => {
  try {
    return h.valid ? await h.valid() : true;
  } catch {
    return false;
  }
};

/** If and when it appears, the rules above decide. */
export async function suggest(h: Hint): Promise<void> {
  const s = await loadStates();
  if (!s.tips || s.states[`kind:${h.kind}`] === 'off' || (h.key && s.states[h.key])) return;
  const until = Date.now() + WAIT_MS;
  const id = ++seq;
  pendingId = id;
  while (busy()) {
    if (Date.now() > until || pendingId !== id) return;
    await new Promise((r) => setTimeout(r, 700));
  }
  if (pendingId !== id || !(await check(h))) return;
  active = { ...h, id };
  emit();
  watch(id, h);
}
let pendingId = 0;

/** During showing: outdated suggestions disappear; after a while without operation also */
let held = false;
function watch(id: number, h: Hint) {
  let shown = 0;
  const tick = async () => {
    if (active?.id !== id) return;
    shown += 3000;
    if (!held && shown >= SHOW_MS) return close(id);
    if (!(await check(h))) return close(id);
    setTimeout(() => void tick(), 3000);
  };
  setTimeout(() => void tick(), 3000);
}

/** Pointer on the proposal or focus in it: it stops */
export function holdHint(on: boolean) {
  held = on;
}

export function close(id?: number) {
  if (!active || (id !== undefined && active.id !== id)) return;
  active = null;
  held = false;
  emit();
}

/** Responses to the proposal */
export async function answer(how: 'act' | 'later' | 'off') {
  const h = active;
  if (!h) return;
  close();
  if (how === 'off') return void setHintState(`kind:${h.kind}`, 'off').catch(() => {});
  if (h.key) void setHintState(h.key, how === 'act' ? 'done' : 'dismissed').catch(() => {});
  if (how !== 'act') return;
  if (await check(h)) h.action.run();
  else toast(t('hints.stale'));
}

export function useActiveHint(): ActiveHint | null {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => active,
  );
}
