import { useSyncExternalStore } from 'react';

/**
 * Assumption 0.58 F01: Return path for transitions between tools. Tasks open above the current tool (close
 * leads back there); anyone who jumps from one content to another tool (note → file, overview → topic) gets a
 * visible path back to the exact location (address including file, page, folder and open task)sessionStorage, a
 * maximum of five entries, no content.
 */
export type ReturnKind = 'journal' | 'task' | 'page' | 'file' | 'topic' | 'overview' | 'tasks' | 'intake' | 'approvals' | 'event' | 'decision' | 'goal' | 'risk' | 'budget' | 'contact' | 'shift' | 'folder';
export interface ReturnEntry {
  href: string;
  projectId: string;
  kind: ReturnKind;
  at: number;
}

const KEY = 'werft.return';
const MAX_AGE = 60 * 60_000;
const listeners = new Set<() => void>();
let cache: ReturnEntry[] | null = null;

function read(): ReturnEntry[] {
  if (cache) return cache;
  try {
    const raw = JSON.parse(sessionStorage.getItem(KEY) ?? '[]') as ReturnEntry[];
    cache = Array.isArray(raw) ? raw.filter((x) => typeof x?.href === 'string' && x.href.startsWith('/p/') && Date.now() - x.at < MAX_AGE) : [];
  } catch {
    cache = [];
  }
  return cache;
}
function write(next: ReturnEntry[]) {
  cache = next;
  try {
    sessionStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* without memory: only in the memory of this tab */
  }
  for (const l of listeners) l();
}
/** Tool of the current address (for the labeling of the return route) */
function kindOfHere(): ReturnKind {
  const p = location.pathname;
  const open = new URLSearchParams(location.search).has('aufgabe');
  if (open) return 'task';
  if (p.endsWith('/uebersicht')) return 'overview';
  if (p.endsWith('/notizen')) return 'page';
  if (p.endsWith('/dateien')) return 'file';
  if (p.endsWith('/journal')) return 'journal';
  if (p.endsWith('/gespraeche')) return 'topic';
  if (p.endsWith('/eingang')) return 'intake';
  if (p.endsWith('/freigaben')) return new URLSearchParams(location.search).has('entscheidung') ? 'decision' : 'approvals';
  if (p.endsWith('/termine')) return 'event';
  if (p.endsWith('/budget')) return 'budget';
  if (p.endsWith('/personen')) return 'contact';
  if (p.endsWith('/einsaetze')) return 'shift';
  if (p.endsWith('/ziele')) return new URLSearchParams(location.search).has('risiko') ? 'risk' : 'goal';
  return 'tasks';
}
const here = () => `${location.pathname}${location.search}`;

/** Before jumping into another tool: remembering the current position */
export function rememberReturn(projectId: string, kind: ReturnKind = kindOfHere()) {
  const href = here();
  const rest = read().filter((x) => x.href !== href);
  write([...rest, { href, projectId, kind, at: Date.now() }].slice(-5));
}

/** Used or voided: Remove top entry */
export function dropReturn(href?: string) {
  const all = read();
  write(href ? all.filter((x) => x.href !== href) : all.slice(0, -1));
}

/** The top way back for this project – not if you are already there */
export function useReturn(projectId: string, currentHref: string): ReturnEntry | null {
  const all = useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    read,
  );
  const top = all.at(-1);
  if (!top || top.projectId !== projectId || top.href === currentHref) return null;
  return top;
}

/** U04: Take the way back immediately (e.g. "create contact" from the event: directly back after creating) */
export function takeReturn(projectId: string): ReturnEntry | null {
  const top = read().at(-1);
  if (!top || top.projectId !== projectId) return null;
  dropReturn(top.href);
  return top;
}

/** If you are already at the noted point via Browser-Back, the entry is done */
export function dropArrived(projectId: string, currentHref: string) {
  const top = read().at(-1);
  if (top && top.projectId === projectId && top.href === currentHref) dropReturn(top.href);
}
