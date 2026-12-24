import { useEffect, useState, useSyncExternalStore } from 'react';
import * as Y from 'yjs';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness';
import type { ClientMessage } from '@werft/contracts';
import { realtime, type CollabChannel, type CollabMessage } from '../../platform/realtime.js';
import { docHtml } from './extensions.js';

/**
 * Writing together on a page (package P12, pattern from KaBa 0.48) A session holds the Y.Doc of a page and
 * talks about the existing WebSocket connection to the room on the server (`modules/docs/rooms.ts`* - If the
 * connection is disconnected, it is rewritten locally; when reconnected, Yjs brings both together. - What is
 * not stored is also in the browser ()localStorage, per person and page) – even a reload or closing of the tab
 * offline loses nothing. The next time it opens, it is merged with the server. - If the content has been
 * replaced as a whole (recovered version), a new document starts `lost` for the election.
 */
export type CollabState = 'connecting' | 'live' | 'offline' | 'error';

export interface CollabSnapshot {
  state: CollabState;
  /** changes when the document has been replaced (rebuild editor) */
  generation: number;
  /** Document has its contents (show editor); remains in case of short connection break */
  ready: boolean;
  /** All your own stored? */
  saved: boolean;
  error: string | null;
  /** Own text (HTML) that was not adopted due to a replaced document */
  lost: string | null;
}

const toB64 = (u: Uint8Array) => {
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

const REMOTE = 'remote';

/** How a session speaks to the room (P22: logged in via /api/ws or via a share link) */
export interface CollabTransport {
  attach(pageId: string, ch: CollabChannel): () => void;
  send(msg: ClientMessage): boolean;
  isOpen(): boolean;
  count(pageId: string): number;
}

const accountTransport: CollabTransport = {
  attach: (pageId, ch) => realtime.attachCollab(pageId, ch),
  send: (msg) => realtime.sendCollab(msg),
  isOpen: () => realtime.isOpen(),
  count: (pageId) => realtime.collabCount(pageId),
};

import { draftKey, readDraft, writeDraft } from './localDrafts.js';

export class CollabSession {
  doc = new Y.Doc();
  awareness = new Awareness(this.doc);
  private docId: string | null = null;
  private joined = false;
  private seq = 0;
  private savedSeq = 0;
  private snap: CollabSnapshot = { state: 'connecting', generation: 0, ready: false, saved: true, error: null, lost: null };
  private listeners = new Set<() => void>();
  private detach: () => void;
  private flushWaiters: (() => void)[] = [];
  private closed = false;
  private storeTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly key: string;
  /** This person’s identifier in the awareness – recognizes other tabs/devices without showing the user ID */
  readonly self: string;

  constructor(
    readonly pageId: string,
    userId: string,
    private user: { name: string; color: string },
    /** P22: Connection – standard is the registered; via a release link, a separate */
    private tx: CollabTransport = accountTransport,
  ) {
    this.key = draftKey(userId, pageId);
    this.self = selfTag(userId);
    // Offline Written from a previous session: resume, when joining it is merged
    const stored = readDraft(this.key);
    if (stored) {
      try {
        Y.applyUpdate(this.doc, fromB64(stored.update), REMOTE);
        this.docId = stored.docId;
        this.joined = true;
        this.seq = 1;
        this.snap = { ...this.snap, saved: false, ready: true, generation: 1 };
      } catch {
        writeDraft(this.key, null);
      }
    }
    this.wire();
    this.detach = this.tx.attach(pageId, {
      message: (m) => this.onMessage(m),
      open: () => this.join(),
      close: () => this.set({ state: this.snap.state === 'error' ? 'error' : 'offline' }),
    });
    if (!this.tx.isOpen() || !navigator.onLine) this.set({ state: 'offline' });
    window.addEventListener('offline', this.onOffline);
    window.addEventListener('online', this.onOnline);
  }

  // The browser often reports “offline” before the WebSocket connection is cancelled
  private onOffline = () => {
    if (this.snap.state !== 'error') this.set({ state: 'offline' });
  };
  private onOnline = () => {
    if (this.tx.isOpen() && this.snap.state === 'offline') this.join();
  };

  subscribe = (cb: () => void) => {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  };
  getSnapshot = () => this.snap;

  private set(p: Partial<CollabSnapshot>) {
    this.snap = { ...this.snap, ...p };
    this.listeners.forEach((l) => l());
  }

  /** Unstored bundled in the browser (only with known docId – otherwise it could not be assigned) */
  private storeLater() {
    clearTimeout(this.storeTimer);
    this.storeTimer = setTimeout(() => {
      if (this.closed || this.snap.saved || !this.docId) return;
      writeDraft(this.key, { docId: this.docId, update: toB64(Y.encodeStateAsUpdate(this.doc)) });
    }, 400);
  }

  private wire() {
    this.doc.on('update', (u: Uint8Array, origin: unknown) => {
      if (origin === REMOTE || this.closed) return;
      this.seq++;
      this.set({ saved: false });
      this.storeLater();
      if (this.snap.state !== 'live') return; // is transferred as a whole when reconnected
      this.tx.send({ type: 'y-update', pageId: this.pageId, update: toB64(u), seq: this.seq });
    });
    this.awareness.on('update', ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
      if (origin !== 'local' || this.snap.state !== 'live') return;
      const ids = [...added, ...updated, ...removed];
      this.tx.send({ type: 'y-awareness', pageId: this.pageId, update: toB64(encodeAwarenessUpdate(this.awareness, ids)) });
    });
  }

  private join() {
    if (this.closed || this.snap.state === 'error' || !navigator.onLine) return;
    this.set({ state: 'connecting' });
    const sv = this.joined ? toB64(Y.encodeStateVector(this.doc)) : null;
    this.tx.send({ type: 'y-join', pageId: this.pageId, docId: this.joined ? this.docId : null, sv });
  }

  /** New, empty document (editor rebuilds over `generation`) */
  private replaceDoc() {
    const unsaved = this.joined && this.seq > this.savedSeq ? docHtml(this.doc) : '';
    if (unsaved) this.set({ lost: unsaved });
    writeDraft(this.key, null);
    this.awareness.destroy();
    this.doc.destroy();
    this.doc = new Y.Doc();
    this.awareness = new Awareness(this.doc);
    this.wire();
    this.seq = 0;
    this.savedSeq = 0;
    this.set({ ready: false, saved: true, generation: this.snap.generation + 1 });
  }

  private onMessage(m: CollabMessage) {
    if (this.closed) return;
    switch (m.type) {
      case 'y-joined': {
        const fresh = m.fresh || m.docId !== this.docId;
        if (fresh && this.joined) this.replaceDoc();
        this.docId = m.docId;
        Y.applyUpdate(this.doc, fromB64(m.update), REMOTE);
        if (m.awareness) applyAwarenessUpdate(this.awareness, fromB64(m.awareness), REMOTE);
        const hadOffline = !fresh && this.seq > this.savedSeq;
        this.joined = true;
        this.set({ state: 'live', ready: true, error: null, saved: this.seq === this.savedSeq, generation: Math.max(1, this.snap.generation) });
        // Postscripting offline (Yjs only takes over what is missing)
        if (hadOffline) this.tx.send({ type: 'y-update', pageId: this.pageId, update: toB64(Y.encodeStateAsUpdate(this.doc)), seq: this.seq });
        // Advertise your own cursor/name
        if (!this.awareness.getLocalState()?.user) this.awareness.setLocalStateField('user', { ...this.user, self: this.self });
        else this.tx.send({ type: 'y-awareness', pageId: this.pageId, update: toB64(encodeAwarenessUpdate(this.awareness, [this.doc.clientID])) });
        return;
      }
      case 'y-update':
        Y.applyUpdate(this.doc, fromB64(m.update), REMOTE);
        return;
      case 'y-awareness':
        applyAwarenessUpdate(this.awareness, fromB64(m.update), REMOTE);
        return;
      case 'y-saved':
        this.savedSeq = Math.max(this.savedSeq, Math.min(m.seq, this.seq));
        if (this.savedSeq >= this.seq) {
          clearTimeout(this.storeTimer);
          writeDraft(this.key, null);
        }
        // Saved also means: a previous memory error is done
        this.set({ saved: this.savedSeq >= this.seq, ...(this.savedSeq >= this.seq ? { error: null } : {}) });
        if (this.savedSeq >= this.seq) this.flushWaiters.splice(0).forEach((w) => w());
        return;
      case 'y-reset':
        this.replaceDoc();
        this.joined = false;
        this.docId = null;
        this.join();
        return;
      case 'y-error':
        this.set(m.fatal ? { state: 'error', error: m.message } : { error: m.message });
        // “Save now” does not wait – it did not work out
        this.flushWaiters.splice(0).forEach((w) => w());
        return;
    }
  }

  /** Let's save now; fulfilled if everything own is stored (or after 5 s) */
  flush(): Promise<boolean> {
    if (this.snap.saved) return Promise.resolve(true);
    if (this.snap.state !== 'live') return Promise.resolve(false);
    this.tx.send({ type: 'y-flush', pageId: this.pageId });
    return new Promise((resolve) => {
      const t = setTimeout(() => resolve(this.snap.saved), 5000);
      this.flushWaiters.push(() => {
        clearTimeout(t);
        resolve(this.snap.saved);
      });
    });
  }

  dismissLost() {
    this.set({ lost: null });
  }

  /** Leave room (the server saves it).Unstored remains in the browser. */
  /** Does this awareness entry belong to the registered person (other tab, other device)? */
  isOwn(state: unknown): boolean {
    return (state as { user?: { self?: unknown } } | null)?.user?.self === this.self;
  }

  close() {
    if (this.closed) return;
    if (!this.snap.saved && this.docId) writeDraft(this.key, { docId: this.docId, update: toB64(Y.encodeStateAsUpdate(this.doc)) });
    this.closed = true;
    clearTimeout(this.storeTimer);
    window.removeEventListener('offline', this.onOffline);
    window.removeEventListener('online', this.onOnline);
    removeAwarenessStates(this.awareness, [this.doc.clientID], 'close');
    // Has a new session of this side already taken the space in the room, not take it away
    if (this.tx.count(this.pageId) <= 1) this.tx.send({ type: 'y-leave', pageId: this.pageId });
    this.detach();
    this.awareness.destroy();
    this.doc.destroy();
  }
}

export function useCollab(s: CollabSession | null): CollabSnapshot | null {
  return useSyncExternalStore(
    (cb) => (s ? s.subscribe(cb) : () => undefined),
    () => s?.getSnapshot() ?? null,
  );
}

/** Other people in awareness (for “writes with”) */
export function useCoEditors(s: CollabSession | null, generation: number): { name: string; color: string }[] {
  const [list, setList] = useState<{ name: string; color: string }[]>([]);
  useEffect(() => {
    if (!s) return;
    const aw = s.awareness;
    const read = () => {
      const seen = new Map<string, string>();
      aw.getStates().forEach((st, id) => {
        const u = (st as { user?: { name?: string; color?: string } }).user;
        // Own sessions on other devices or in other tabs do not count as "writes with"
        if (id !== s.doc.clientID && u?.name && !s.isOwn(st)) seen.set(u.name, u.color ?? '#888');
      });
      setList([...seen].map(([name, color]) => ({ name, color })));
    };
    read();
    aw.on('change', read);
    return () => aw.off('change', read);
  }, [s, generation]);
  return list;
}

/** Fixed, legible colour per person (cursor and name); white font on all colours with a minimum of 4,5: 1 */
const COLORS = ['#1d4ed8', '#be185d', '#047857', '#b45309', '#6d28d9', '#b91c1c', '#0e7490', '#4d7c0f'];
export function personColor(id: string): string {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length]!;
}

/** Non-reversible mark (64 bits, two FNV variants) – sufficient to recognize your own sessions */
export function selfTag(userId: string): string {
  let a = 0x811c9dc5, b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < userId.length; i++) {
    const c = userId.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x5bd1e995) >>> 0;
  }
  return a.toString(36) + b.toString(36);
}
