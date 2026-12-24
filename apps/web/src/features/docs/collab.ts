import { useEffect, useState, useSyncExternalStore } from 'react';
import * as Y from 'yjs';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness';
import type { ClientMessage } from '@werft/contracts';
import { realtime, type CollabChannel, type CollabMessage } from '../../platform/realtime.js';
import { docHtml } from './extensions.js';

/**
 * Gemeinsames Schreiben an einer Seite (Paket P12, Muster aus KaBa 0.48). Eine Sitzung hält das Y.Doc einer Seite
 * und spricht über die bestehende WebSocket-Verbindung mit dem Raum auf dem Server (`modules/docs/rooms.ts`).
 *
 * - Bricht die Verbindung ab, wird lokal weitergeschrieben; beim Wiederverbinden führt Yjs beides zusammen.
 * - Nicht Gespeichertes liegt zusätzlich im Browser (localStorage, je Person und Seite) – auch ein Neuladen oder
 *   Schließen des Tabs offline verliert nichts. Beim nächsten Öffnen wird es mit dem Server zusammengeführt.
 * - Wurde der Inhalt inzwischen als Ganzes ersetzt (Version wiederhergestellt), beginnt ein neues Dokument.
 *   Nicht Übertragenes geht dabei nicht still verloren: Es steht als `lost` zur Wahl.
 */
export type CollabState = 'connecting' | 'live' | 'offline' | 'error';

export interface CollabSnapshot {
  state: CollabState;
  /** wechselt, wenn das Dokument ersetzt wurde (Editor neu aufbauen) */
  generation: number;
  /** Dokument hat seinen Inhalt (Editor zeigen); bleibt bei kurzem Verbindungsabbruch bestehen */
  ready: boolean;
  /** alles Eigene gespeichert? */
  saved: boolean;
  error: string | null;
  /** Eigener Text (HTML), der wegen eines ersetzten Dokuments nicht übernommen wurde */
  lost: string | null;
}

const toB64 = (u: Uint8Array) => {
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

const REMOTE = 'remote';

/** Wie eine Sitzung mit dem Raum spricht (P22: angemeldet über /api/ws oder über einen Freigabelink) */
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
  /** Kennzeichen dieser Person in der Awareness – erkennt eigene andere Tabs/Geräte, ohne die Benutzer-ID zu zeigen */
  readonly self: string;

  constructor(
    readonly pageId: string,
    userId: string,
    private user: { name: string; color: string },
    /** P22: Verbindung – Standard ist die angemeldete; über einen Freigabelink eine eigene */
    private tx: CollabTransport = accountTransport,
  ) {
    this.key = draftKey(userId, pageId);
    this.self = selfTag(userId);
    // Offline Geschriebenes aus einer früheren Sitzung: wieder aufnehmen, beim Beitreten wird es zusammengeführt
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

  // Der Browser meldet „offline“ oft vor dem Abbruch der WebSocket-Verbindung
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

  /** Ungespeichertes gebündelt im Browser ablegen (nur mit bekannter docId – sonst ließe es sich nicht zuordnen) */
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
      if (this.snap.state !== 'live') return; // wird beim Wiederverbinden als Ganzes übertragen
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

  /** Neues, leeres Dokument (Editor baut sich über `generation` neu auf) */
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
        // Offline Geschriebenes nachreichen (Yjs übernimmt nur, was fehlt)
        if (hadOffline) this.tx.send({ type: 'y-update', pageId: this.pageId, update: toB64(Y.encodeStateAsUpdate(this.doc)), seq: this.seq });
        // Eigenen Cursor/Namen bekannt machen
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
        // Gespeichert heißt auch: ein früherer Speicherfehler ist erledigt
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
        // „Jetzt speichern“ wartet nicht weiter – es hat nicht geklappt
        this.flushWaiters.splice(0).forEach((w) => w());
        return;
    }
  }

  /** Jetzt speichern lassen; erfüllt sich, wenn alles Eigene gespeichert ist (oder nach 5 s) */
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

  /** Raum verlassen (der Server speichert dabei). Ungespeichertes bleibt im Browser liegen. */
  /** Gehört dieser Awareness-Eintrag der angemeldeten Person (anderer Tab, anderes Gerät)? */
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
    // Hat eine neue Sitzung dieser Seite den Platz im Raum schon übernommen, ihn nicht wegnehmen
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

/** Andere Personen in der Awareness (für „schreibt gerade mit“) */
export function useCoEditors(s: CollabSession | null, generation: number): { name: string; color: string }[] {
  const [list, setList] = useState<{ name: string; color: string }[]>([]);
  useEffect(() => {
    if (!s) return;
    const aw = s.awareness;
    const read = () => {
      const seen = new Map<string, string>();
      aw.getStates().forEach((st, id) => {
        const u = (st as { user?: { name?: string; color?: string } }).user;
        // Eigene Sitzungen auf anderen Geräten oder in anderen Tabs zählen nicht als „schreibt mit“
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

/** Feste, gut lesbare Farbe je Person (Cursor und Name); weiße Schrift auf allen Farben mit mindestens 4,5 : 1 */
const COLORS = ['#1d4ed8', '#be185d', '#047857', '#b45309', '#6d28d9', '#b91c1c', '#0e7490', '#4d7c0f'];
export function personColor(id: string): string {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length]!;
}

/** Nicht umkehrbares Kennzeichen (64 Bit, zwei FNV-Varianten) – genügt zum Wiedererkennen der eigenen Sitzungen */
export function selfTag(userId: string): string {
  let a = 0x811c9dc5, b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < userId.length; i++) {
    const c = userId.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x5bd1e995) >>> 0;
  }
  return a.toString(36) + b.toString(36);
}
