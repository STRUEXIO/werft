import { useEffect, useRef, useState } from 'react';
import { storage } from './storage.js';

/**
 * Drafts (package P3): half-typed survives reloading, crashing and tab closing, separated by person so that on
 * a shared device no one sees the drafts of others. Drafts older than 30 days are cleaned up.
 */
let user: string | null = null;
const PREFIX = 'werft.draft.';
const MAX_AGE = 30 * 86_400_000;

export const draftUser = () => user;

export function setDraftUser(id: string | null) {
  user = id;
  if (id) prune();
}

const keyOf = (k: string) => `${PREFIX}${user}.${k}`;

export interface Draft<T> {
  value: T;
  at: number;
}

export const drafts = {
  get<T>(k: string): T | undefined {
    if (!user) return undefined;
    return storage.get<Draft<T>>(keyOf(k))?.value;
  },
  /**
   * Check 0.167.1 R04: provides whether this Write attempt permanently successful (storage full/locked) `false`A
   * successful test at the start says nothing about later writing attempts.
   */
  set<T>(k: string, value: T): boolean {
    if (!user) return false;
    return storage.set(keyOf(k), { value, at: Date.now() } satisfies Draft<T>);
  },
  clear(k: string) {
    if (user) storage.remove(keyOf(k));
  },
  /** Replace structured text draft and notify open input. */
  replaceText(k: string, text: string) {
    drafts.set(k, text);
    listeners.get(k)?.forEach(l => l(text));
  },
  /** Attach text to a draft (for example, return rejected input) and notify open fields */
  append(k: string, text: string) {
    const cur = drafts.get<string>(k);
    const next = cur ? `${cur} · ${text}` : text;
    drafts.set(k, next);
    listeners.get(k)?.forEach((l) => l(next));
  },
};

const listeners = new Map<string, Set<(v: string) => void>>();

function prune() {
  try {
    const now = Date.now();
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (!k?.startsWith(PREFIX)) continue;
      const d = storage.get<Draft<unknown>>(k);
      if (!d || now - d.at > MAX_AGE) storage.remove(k);
    }
  } catch {
    /* Any */
  }
}

/** Entry field with draft: starts with the saved text, writes each change with */
export function useDraftText(key: string, initial = ''): [string, (v: string) => void] {
  const [value, setValue] = useState(() => drafts.get<string>(key) ?? initial);
  const k = useRef(key);
  useEffect(() => {
    if (k.current !== key) {
      k.current = key;
      setValue(drafts.get<string>(key) ?? '');
    }
  }, [key]);
  useEffect(() => {
    const set = listeners.get(key) ?? new Set();
    listeners.set(key, set);
    const l = (v: string) => setValue(v);
    set.add(l);
    return () => {
      set.delete(l);
    };
  }, [key]);
  const set = (v: string) => {
    setValue(v);
    if (v) drafts.set(key, v);
    else drafts.clear(key);
  };
  return [value, set];
}
