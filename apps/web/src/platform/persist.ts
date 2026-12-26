import { preview } from './preview.js';
import { dehydrate, hydrate, type Query } from '@tanstack/react-query';
import type { MeDto } from '@werft/contracts';
import { keys, queryClient } from './queries.js';

/**
 * Last seen without network (packet P10): the query status of the registered person is in IndexedDB and is read
 * in at start before the surface draws. TanStack Query then reloads as usual; without network, the stored
 * status remains visibleADR 0007* Protection: stored only for one Person (account ID in the record). Logging
 * out, another login or “not logged in” delete the statusremoveQueries.
 */
const DB = 'werft';
const STORE = 'cache';
const KEY = 'queries';
const MAX_AGE = 7 * 24 * 3_600_000;
/** New value if the format of the data changes so that old stands no longer fit */
const BUSTER = 'status-area-symbols-v1'; // 0.183: Snapshot with common place for General (ADR 0185).

interface Saved {
  userId: string;
  at: number;
  buster: string;
  state: ReturnType<typeof dehydrate>;
}

function open(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  const db = await open();
  if (!db) return undefined;
  return new Promise((resolve) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(undefined);
    tx.oncomplete = () => db.close();
  });
}

/** Which data should be readable offline: Account, Workspaces, Projects, My Day – no search, no invitations */
function wanted(q: Query): boolean {
  if (q.state.status !== 'success' || q.state.data === undefined) return false;
  const [a, , c] = q.queryKey as unknown[];
  if (a === 'me' || a === 'config') return true;
  // Very large projects not completely: at most the first pages (each 200 tasks) – Saving remains cheap
  // ADR 0080: Never store third party personal data on the device
  if (a === 'p' && c === 'people') return false;
  // ADR 0082: Costs also do not remain on the device
  if (a === 'p' && c === 'budget') return false;
  // ADR 0085: Times are personal – not on the device
  if (a === 'p' && c === 'time') return false;
  // ADR 0091: Status report contains budget sums – not on the device
  if (a === 'p' && c === 'report') return false;
  // ADR 0116/0117: References with contacts, budget positions or assignments do not remain on the device
  if (a === 'p' && c === 'links' && ((q.state.data as { items?: { kind: string }[] }).items ?? []).some((x) => x.kind === 'contact' || x.kind === 'budget' || x.kind === 'shift')) return false;
  if (a === 'p') return !(c === 'tasks' && ((q.state.data as { pages?: unknown[] }).pages?.length ?? 0) > 2);
  if (a === 'ws') return c === undefined || c === 'projects' || c === 'members';
  if (a === 'inbox') return true;
  return false;
}

/**
 * Logged out or other person logged in? `['me']` The account itself – `['me', 'notify']` They also start with
 * 'me' but don't have any `user` (otherwise “undefined is not an object (a.user.id)” when pushing on, 0.203.3).
 */
export function accountChanged(queryKey: readonly unknown[], data: unknown, current: string | null): boolean {
  if (queryKey.length !== 1 || queryKey[0] !== 'me') return false;
  const me = data as MeDto | null | undefined;
  if (!me?.user) return true;
  return !!current && me.user.id !== current;
}

let saving: ReturnType<typeof setTimeout> | undefined;
let currentUser: string | null = null;

function scheduleSave() {
  if (saving) return;
  saving = setTimeout(() => {
    saving = undefined;
    // Save in idle so that typing and pulling do not jerk
    if ('requestIdleCallback' in window) requestIdleCallback(() => void save(), { timeout: 5000 });
    else void save();
  }, 2000);
}

async function save() {
  if (preview()) return; // P21: Guest view never in the memory of the line
  const me = queryClient.getQueryData<MeDto | null>(keys.me);
  if (!me?.user) return;
  currentUser = me.user.id;
  const value: Saved = { userId: me.user.id, at: Date.now(), buster: BUSTER, state: dehydrate(queryClient, { shouldDehydrateQuery: wanted }) };
  await run('readwrite', (s) => s.put(value, KEY));
}

export async function clearPersisted() {
  currentUser = null;
  await run('readwrite', (s) => s.delete(KEY));
}

let pending: Saved | null = null;

function applySaved() {
  if (!pending) return;
  const saved = pending;
  pending = null;
  hydrate(queryClient, saved.state);
  // Saved is only a replacement image: everything is considered obsolete and loaded once the network is back
  void queryClient.invalidateQueries({ refetchType: 'none' });
  currentUser = saved.userId;
}

/**
 * When starting: keep the stored status ready. On a fast network, the load is fresh as usual (no outdated
 * intermediate status, e.g. a task that has just been pulled into the old position). The stored status jumps in
 * when a load on the network fails, when the device is offline at the start, or when the account has not arrived
 * after `SLOW_START`; fresh data replaces it as soon as it arrives. From then on, changes are stored in bundles.
 */
const SLOW_START = 600;
export async function restorePersisted(): Promise<void> {
  const saved = await run<Saved | undefined>('readonly', (s) => s.get(KEY) as IDBRequest<Saved | undefined>);
  if (saved && saved.buster === BUSTER && Date.now() - saved.at < MAX_AGE) pending = saved;
  else if (saved) await clearPersisted();
  if (pending && !navigator.onLine) applySaved();
  // Slow connection: show the last known status instead of an empty page while the first answers are on their way
  if (pending) setTimeout(() => { if (!queryClient.getQueryData(keys.me)) applySaved(); }, SLOW_START);
  queryClient.getQueryCache().subscribe((e) => {
    // Network error (status 0) during charging: use stored status
    if (pending && e.type === 'updated' && e.action.type === 'failed' && (e.action.error as { status?: number } | null)?.status === 0) applySaved();
    if (e.type === 'removed' || e.type === 'updated' || e.type === 'added') {
      // Other person or logged out: retain nothing from the previous
      if (e.type === 'updated' && e.query.state.status === 'success' && accountChanged(e.query.queryKey, e.query.state.data, currentUser)) {
        pending = null;
        void clearPersisted();
        if ((e.query.state.data as MeDto | null | undefined)?.user) scheduleSave();
        return;
      }
      scheduleSave();
    }
  });
}
