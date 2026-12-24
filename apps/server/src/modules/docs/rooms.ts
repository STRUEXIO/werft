/*
 * Gemeinsames Schreiben an Seiten (P12, Muster aus KaBa). Je Seite ein Raum mit einem Y.Doc im Speicher dieses
 * Prozesses; mehrere Prozesse gleichen sich ab (ADR 0275, unten). Änderungen gehen sofort an alle anderen im Raum; gespeichert wird
 * gebündelt (2 s nach der letzten Änderung, spätestens alle 10 s, beim Verlassen und auf Wunsch).
 *
 * Der Inhalt liegt schon als Yjs-Zustand in `doc_content` (eine Seite entsteht mit leerem Dokument) – anders als
 * in KaBa muss kein Browser ihn erst aus HTML erzeugen. Wird der Inhalt als Ganzes ersetzt (Version
 * wiederhergestellt, Seite gelöscht), schickt `resetRoom` alle hinaus; sie betreten den Raum neu.
 */
import { eq } from 'drizzle-orm';
import * as Y from 'yjs';
import * as awarenessProtocol from 'y-protocols/awareness';
import type { ServerMessage } from '@werft/contracts';
import { db, schema } from '../../platform/db/index.js';
import { projectAccess } from '../projects/policy.js';
import { stageOf, seesTool } from '../access/service.js';
import { persistContent } from './service.js';
import { linkAccess, onLinkDropped } from '../shares/service.js';
import { onReconnect, publish, subscribe } from '../../platform/cluster.js';

export interface Peer {
  /** Konto – oder (P22) „~Name“ für jemanden, der über einen Freigabelink mitschreibt */
  userId: string;
  send: (msg: ServerMessage) => void;
  /** P22: Zugang über einen Freigabelink statt über ein Konto */
  link?: { token: string; pass?: string; name: string; shareId: string };
}

interface Member {
  seq: number;
  /** höchste eigene Änderung, die nachweislich gespeichert ist */
  savedSeq: number;
  clientIds: Set<number>;
  checkedAt: number;
  /** darf schreiben (Gäste nur mit „Bearbeiten“, P15) */
  write: boolean;
}

interface Room {
  pageId: string;
  projectId: string;
  workspaceId: string;
  doc: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  docId: string;
  members: Map<Peer, Member>;
  /** zählt jede angewandte Änderung; gespeichert ist bis `savedVersion` (nie vor dem Commit hochsetzen) */
  version: number;
  savedVersion: number;
  dirtySince: number;
  failures: number;
  /** wer seit dem letzten Speichern geschrieben hat (Reihenfolge: zuletzt hinten) */
  actors: string[];
  timer?: ReturnType<typeof setTimeout>;
  saving: Promise<void>;
  closed: boolean;
}

const IDLE_MS = 2000;
const MAX_MS = 10_000;
const RECHECK_MS = 30_000;
const MAX_MEMBERS = 50;
const MAX_UPDATE = 2 * 1024 * 1024;

let RETRY_MS = 5000;
/** Für Tests: Wartezeit vor dem erneuten Speichern */
export function setRetryMs(ms: number) {
  RETRY_MS = ms;
}
const isDirty = (r: Room) => r.version > r.savedVersion;

const rooms = new Map<string, Room>();
const loading = new Map<string, Promise<Room | null>>();

const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64');
const unb64 = (s: unknown): Uint8Array | null => {
  if (typeof s !== 'string' || s.length > (MAX_UPDATE * 4) / 3 + 8) return null;
  return new Uint8Array(Buffer.from(s, 'base64'));
};

async function pageInfo(pageId: string) {
  const [p] = await db
    .select({ projectId: schema.docPage.projectId, workspaceId: schema.docPage.workspaceId, archivedAt: schema.docPage.archivedAt, areaId: schema.docPage.areaId })
    .from(schema.docPage)
    .where(eq(schema.docPage.id, pageId));
  return p ?? null;
}

/**
 * Darf diese Person die Seite (noch) sehen – und schreiben? Projektmitgliedschaft und Zugriffsbereich (P15);
 * Gäste schreiben nur mit der Stufe „Bearbeiten“.
 */
async function allowed(peer: Peer, pageId: string): Promise<{ write: boolean } | null> {
  const page = await pageInfo(pageId);
  if (!page || page.archivedAt) return null;
  // P22: über einen Freigabelink – nur genau diese Seite, solange der Link gilt
  if (peer.link) return linkAccess(peer.link.token, peer.link.pass, pageId);
  const access = await projectAccess(peer.userId, page.projectId);
  // ADR 0235: Notizen müssen für die Person freigegeben sein
  if (!access || !seesTool(access, 'docs') || !access.sees(page.areaId)) return null;
  // ADR 0122: archiviertes Projekt – Notizen nur lesen
  const [p] = await db.select({ archivedAt: schema.project.archivedAt }).from(schema.project).where(eq(schema.project.id, page.projectId));
  return { write: stageOf(access) === 'edit' && !p?.archivedAt };
}

async function load(pageId: string): Promise<Room | null> {
  const page = await pageInfo(pageId);
  if (!page || page.archivedAt) return null;
  const [stored] = await db.select().from(schema.docContent).where(eq(schema.docContent.pageId, pageId));
  if (!stored) return null;
  const doc = new Y.Doc();
  Y.applyUpdate(doc, stored.state);
  const room: Room = {
    pageId,
    projectId: page.projectId,
    workspaceId: page.workspaceId,
    doc,
    awareness: new awarenessProtocol.Awareness(doc),
    docId: stored.docId,
    members: new Map(),
    version: 0,
    savedVersion: 0,
    dirtySince: 0,
    failures: 0,
    actors: [],
    saving: Promise.resolve(),
    closed: false,
  };
  // Der Server hat keinen eigenen Zustand in der Awareness
  room.awareness.setLocalState(null);
  room.awareness.on('update', ({ added, removed }: { added: number[]; removed: number[] }, origin: unknown) => {
    const m = room.members.get(origin as Peer);
    if (!m) return;
    added.forEach((id) => m.clientIds.add(id));
    removed.forEach((id) => m.clientIds.delete(id));
  });
  return room;
}

async function roomFor(pageId: string): Promise<Room | null> {
  const r = rooms.get(pageId);
  if (r && !r.closed) return r;
  let p = loading.get(pageId);
  if (!p) {
    p = load(pageId).then((room) => {
      if (room) {
        rooms.set(pageId, room);
        // ADR 0275: other processes may hold unsaved changes of this page – ask for them
        void publish('werft_doc', { k: 's', p: pageId, d: room.docId, sv: b64(Y.encodeStateVector(room.doc)) });
      }
      loading.delete(pageId);
      return room;
    });
    p.catch(() => loading.delete(pageId));
    loading.set(pageId, p);
  }
  return p;
}

function others(room: Room, except: Peer | null, msg: ServerMessage) {
  for (const p of room.members.keys()) if (p !== except) p.send(msg);
}

function awarenessAll(room: Room): string | null {
  const ids = [...room.awareness.getStates().keys()];
  return ids.length ? b64(awarenessProtocol.encodeAwarenessUpdate(room.awareness, ids)) : null;
}

const denied = (pageId: string, message = 'Diese Seite kannst du nicht bearbeiten.'): ServerMessage => ({ type: 'y-error', pageId, message, fatal: true });

/** Raum betreten. Liefert die Projekt-ID oder null ohne Recht bzw. wenn es die Seite nicht (mehr) gibt */
export async function join(peer: Peer, pageId: string, docId: string | null, sv: string | null): Promise<string | null> {
  const may = await allowed(peer, pageId);
  if (!may) {
    peer.send(denied(pageId));
    return null;
  }
  const room = await roomFor(pageId);
  if (!room) {
    peer.send(denied(pageId));
    return null;
  }
  if (room.members.has(peer)) leaveRoom(room, peer, false);
  if (room.members.size >= MAX_MEMBERS) {
    peer.send(denied(pageId, 'Zu viele Personen bearbeiten diese Seite gerade.'));
    return null;
  }
  room.members.set(peer, { seq: 0, savedSeq: 0, clientIds: new Set(), checkedAt: Date.now(), write: may.write });
  const fresh = docId !== room.docId;
  const vector = !fresh && sv ? unb64(sv) : null;
  let update: Uint8Array;
  try {
    update = Y.encodeStateAsUpdate(room.doc, vector ?? undefined);
  } catch {
    update = Y.encodeStateAsUpdate(room.doc);
  }
  peer.send({ type: 'y-joined', pageId, docId: room.docId, update: b64(update), fresh, awareness: awarenessAll(room) });
  return room.projectId;
}

async function stillAllowed(room: Room, peer: Peer, m: Member): Promise<boolean> {
  if (Date.now() - m.checkedAt < RECHECK_MS) return true;
  const may = await allowed(peer, room.pageId);
  if (may) {
    m.checkedAt = Date.now();
    m.write = may.write;
    return true;
  }
  peer.send(denied(room.pageId, 'Du hast keinen Zugriff mehr auf diese Seite.'));
  leaveRoom(room, peer, true);
  return false;
}

export async function update(peer: Peer, pageId: string, data: string, seq: number) {
  const room = rooms.get(pageId);
  const m = room?.members.get(peer);
  if (!room || !m) return;
  if (!(await stillAllowed(room, peer, m))) return;
  if (!m.write) return peer.send({ type: 'y-error', pageId, message: 'Diese Seite kannst du nur lesen.', fatal: false });
  const u = unb64(data);
  if (!u) return peer.send({ type: 'y-error', pageId, message: 'Die Änderung ist zu groß.', fatal: false });
  try {
    Y.applyUpdate(room.doc, u, peer);
  } catch {
    return peer.send({ type: 'y-error', pageId, message: 'Die Änderung war ungültig.', fatal: true });
  }
  if (Number.isFinite(seq)) m.seq = Math.max(m.seq, seq);
  others(room, peer, { type: 'y-update', pageId, update: data });
  void publish('werft_doc', { k: 'u', p: pageId, d: room.docId, u: data });
  room.actors = [...room.actors.filter((a) => a !== peer.userId), peer.userId];
  if (!isDirty(room)) room.dirtySince = Date.now();
  room.version++;
  schedule(room);
}

export function awareness(peer: Peer, pageId: string, data: string) {
  const room = rooms.get(pageId);
  if (!room?.members.has(peer)) return;
  const u = unb64(data);
  if (!u || u.length > 64 * 1024) return;
  try {
    awarenessProtocol.applyAwarenessUpdate(room.awareness, u, peer);
  } catch {
    return;
  }
  others(room, peer, { type: 'y-awareness', pageId, update: data });
  void publish('werft_doc', { k: 'a', p: pageId, d: room.docId, u: data });
}

function schedule(room: Room) {
  clearTimeout(room.timer);
  const wait = Math.max(0, Math.min(IDLE_MS, room.dirtySince + MAX_MS - Date.now()));
  room.timer = setTimeout(() => void save(room), wait);
}

/** Speichern (nacheinander je Raum). Danach erfahren alle, bis zu welcher ihrer Änderungen gespeichert ist. */
function save(room: Room): Promise<void> {
  clearTimeout(room.timer);
  room.saving = room.saving
    .then(() => persist(room))
    .then(() => undefined)
    .catch((err) => console.error('Seite speichern', err));
  return room.saving;
}

function failed(room: Room, message: string, retry: boolean) {
  room.failures++;
  for (const p of room.members.keys()) p.send({ type: 'y-error', pageId: room.pageId, message, fatal: false });
  // Datenbankfehler: später erneut versuchen (auch wenn niemand mehr im Raum ist – der Stand liegt nur hier)
  if (retry && !room.closed) {
    clearTimeout(room.timer);
    room.timer = setTimeout(() => void save(room), Math.min(60_000, RETRY_MS * room.failures));
  }
}

/**
 * Stand ablegen. Bestätigt wird nur, was in der erfolgreichen Transaktion steckte (Momentaufnahme von `version`
 * und den Nummern je Person vor dem Schreiben); scheitert etwas, bleibt der Raum ungespeichert.
 */
async function persist(room: Room): Promise<void> {
  if (room.closed || !isDirty(room)) return;
  const version = room.version;
  const seqs = new Map([...room.members].map(([p, m]) => [p, m.seq]));
  const actors = room.actors;
  room.actors = [];
  const restoreActors = () => (room.actors = [...actors.filter((a) => !room.actors.includes(a)), ...room.actors]);
  let result: 'ok' | 'stale' | 'gone';
  try {
    result = await persistContent({ pageId: room.pageId, projectId: room.projectId, workspaceId: room.workspaceId }, room.docId, room.doc, actors);
  } catch (err) {
    restoreActors();
    const status = (err as { status?: number }).status;
    if (status === 422) return failed(room, (err as Error).message + ' Die letzten Änderungen sind nicht gespeichert.', false);
    console.error('Seite speichern', err);
    return failed(room, 'Speichern ist gerade fehlgeschlagen – Werft versucht es erneut. Deine Änderungen sind noch nicht gesichert.', true);
  }
  if (result === 'stale') {
    if (rooms.get(room.pageId) === room) resetRoom(room.pageId, true);
    return;
  }
  if (result === 'gone') {
    for (const p of room.members.keys()) p.send(denied(room.pageId, 'Diese Seite gibt es nicht mehr.'));
    close(room);
    return;
  }
  room.failures = 0;
  room.savedVersion = Math.max(room.savedVersion, version);
  for (const [p, seq] of seqs) {
    const m = room.members.get(p);
    if (!m) continue;
    m.savedSeq = Math.max(m.savedSeq, seq);
    p.send({ type: 'y-saved', pageId: room.pageId, seq: m.savedSeq });
  }
  if (isDirty(room)) schedule(room);
  else maybeUnload(room);
}

function close(room: Room) {
  room.closed = true;
  clearTimeout(room.timer);
  if (rooms.get(room.pageId) === room) rooms.delete(room.pageId);
  room.members.clear();
  room.awareness.destroy();
  room.doc.destroy();
}

/** Raum ohne Mitglieder erst abbauen, wenn alles gespeichert ist (sonst ginge der Stand verloren) */
function maybeUnload(room: Room) {
  if (room.members.size || room.closed || isDirty(room)) return;
  close(room);
}

function leaveRoom(room: Room, peer: Peer, flush: boolean) {
  const m = room.members.get(peer);
  if (!m) return;
  room.members.delete(peer);
  if (m.clientIds.size) {
    const ids = [...m.clientIds];
    awarenessProtocol.removeAwarenessStates(room.awareness, ids, null);
    const removal = b64(awarenessProtocol.encodeAwarenessUpdate(room.awareness, ids));
    others(room, null, { type: 'y-awareness', pageId: room.pageId, update: removal });
    void publish('werft_doc', { k: 'a', p: room.pageId, d: room.docId, u: removal });
  }
  if (flush && isDirty(room)) void save(room);
  if (!room.members.size) void room.saving.then(() => maybeUnload(room));
}

export function leave(peer: Peer, pageId: string) {
  const room = rooms.get(pageId);
  if (room) leaveRoom(room, peer, true);
}

/** „Jetzt speichern“: bestätigt nur Gespeichertes (scheitert es, kam schon `y-error`) */
export async function flush(peer: Peer, pageId: string) {
  const room = rooms.get(pageId);
  if (!room?.members.has(peer)) return;
  if (isDirty(room)) await save(room);
  else await room.saving;
  const m = room.members.get(peer);
  if (m && !isDirty(room) && !room.closed) peer.send({ type: 'y-saved', pageId, seq: m.savedSeq });
}

/** Für Server-Abläufe (Version sichern, Export): offenen Raum vorher speichern */
export async function flushPage(pageId: string) {
  const room = rooms.get(pageId);
  if (!room) return;
  if (isDirty(room)) await save(room);
  else await room.saving;
}

/** Der Inhalt wurde anders ersetzt (Version wiederhergestellt) oder die Seite gelöscht: alle hinaus */
export function resetRoom(pageId: string, fromCluster = false) {
  // ADR 0275: other processes check against the stored content and reset their room, too
  if (!fromCluster) void publish('werft_doc', { k: 'r', p: pageId });
  const room = rooms.get(pageId);
  if (!room) return;
  for (const p of room.members.keys()) p.send({ type: 'y-reset', pageId });
  close(room);
}

/** Verbindung zu: alle Räume dieser Verbindung verlassen (und speichern) */
export function leaveAll(peer: Peer, pageIds: Iterable<string>) {
  for (const id of pageIds) leave(peer, id);
}

/** Zugriff aufs Projekt entzogen: Räume dieses Projekts verlassen */
export function leaveProjectRooms(peer: Peer, projectId: string): string[] {
  const left: string[] = [];
  for (const room of rooms.values()) {
    if (room.projectId === projectId && room.members.has(peer)) {
      peer.send(denied(room.pageId, 'Du hast keinen Zugriff mehr auf diese Seite.'));
      leaveRoom(room, peer, true);
      left.push(room.pageId);
    }
  }
  return left;
}

/** Zugriffsbereich geändert (P15): Räume des Projekts verlassen, deren Seite die Person nicht mehr sieht */
export async function recheck(peer: Peer, projectId: string, pageIds: Set<string>, sees: (areaId: string | null) => boolean) {
  for (const id of [...pageIds]) {
    const room = rooms.get(id);
    if (!room || room.projectId !== projectId || !room.members.has(peer)) continue;
    const page = await pageInfo(id);
    if (page && !page.archivedAt && sees(page.areaId)) {
      const m = room.members.get(peer);
      const may = await allowed(peer, id);
      if (m && may) m.write = may.write;
      continue;
    }
    peer.send(denied(id, 'Du hast keinen Zugriff mehr auf diese Seite.'));
    leaveRoom(room, peer, true);
    pageIds.delete(id);
  }
}

/** P22: Link geändert oder zurückgezogen – alle, die darüber mitschreiben, verlassen den Raum (Gespeichertes bleibt) */
export function dropLinkPeers(shareIds: string[]) {
  const ids = new Set(shareIds);
  for (const room of rooms.values()) {
    for (const peer of [...room.members.keys()]) {
      if (!peer.link || !ids.has(peer.link.shareId)) continue;
      peer.send(denied(room.pageId, 'Der Link wurde geändert oder zurückgezogen.'));
      leaveRoom(room, peer, true);
    }
  }
}
onLinkDropped(dropLinkPeers);

/** Beim Herunterfahren: Ungespeichertes sichern */
export async function saveAllRooms() {
  await Promise.all([...rooms.values()].filter(isDirty).map((r) => save(r)));
}

/** Für Tests */
export function roomInfo(pageId: string) {
  const r = rooms.get(pageId);
  return r ? { members: r.members.size, docId: r.docId, dirty: isDirty(r), failures: r.failures } : null;
}

/* ---------- ADR 0275: several server processes ----------
 * Every process holds its own room. Updates and awareness of local members go to the other processes (NOTIFY via
 * platform/cluster), which apply them to their room and forward them to their members. Yjs updates commute, so order
 * does not matter. A newly loaded room asks the others for what is not stored yet (`s`); after a lost listening
 * connection every room asks again and re-reads the stored state. Storing merges with the stored state (persistContent).
 */
const REMOTE = Symbol('remote');

function remoteRoom(msg: Record<string, unknown>): Room | null {
  const room = typeof msg.p === 'string' ? rooms.get(msg.p) : undefined;
  return room && !room.closed && room.docId === msg.d ? room : null;
}

function applyRemote(room: Room, u: Uint8Array) {
  const before = Y.encodeStateVector(room.doc);
  try {
    Y.applyUpdate(room.doc, u, REMOTE);
  } catch {
    return;
  }
  const diff = Y.encodeStateAsUpdate(room.doc, before);
  if (diff.length <= 2) return;
  others(room, null, { type: 'y-update', pageId: room.pageId, update: b64(diff) });
  if (!isDirty(room)) room.dirtySince = Date.now();
  room.version++;
  schedule(room);
}

subscribe('werft_doc', (msg) => {
  switch (msg.k) {
    case 'u': {
      const room = remoteRoom(msg);
      const u = room && unb64(msg.u);
      if (room && u) applyRemote(room, u);
      return;
    }
    case 'a': {
      const room = remoteRoom(msg);
      const u = room && unb64(msg.u);
      if (!room || !u || u.length > 64 * 1024) return;
      try {
        awarenessProtocol.applyAwarenessUpdate(room.awareness, u, REMOTE);
      } catch {
        return;
      }
      others(room, null, { type: 'y-awareness', pageId: room.pageId, update: msg.u as string });
      return;
    }
    case 's': {
      const room = remoteRoom(msg);
      const sv = room && unb64(msg.sv);
      if (!room || !sv) return;
      let diff: Uint8Array;
      try {
        diff = Y.encodeStateAsUpdate(room.doc, sv);
      } catch {
        diff = Y.encodeStateAsUpdate(room.doc);
      }
      if (diff.length > 2) void publish('werft_doc', { k: 'u', p: room.pageId, d: room.docId, u: b64(diff) });
      const aw = awarenessAll(room);
      if (aw) void publish('werft_doc', { k: 'a', p: room.pageId, d: room.docId, u: aw });
      return;
    }
    case 'r': {
      const pageId = typeof msg.p === 'string' ? msg.p : null;
      const room = pageId ? rooms.get(pageId) : undefined;
      if (!pageId || !room) return;
      // The sender may announce the reset before its transaction is committed – look again a little later
      const check = async () => {
        const r = rooms.get(pageId);
        if (!r || r.closed) return true;
        const page = await pageInfo(pageId);
        const [stored] = await db.select({ docId: schema.docContent.docId }).from(schema.docContent).where(eq(schema.docContent.pageId, pageId));
        if (!page || page.archivedAt || page.projectId !== r.projectId || !stored || stored.docId !== r.docId) {
          resetRoom(pageId, true);
          return true;
        }
        return false;
      };
      void (async () => {
        for (const wait of [0, 300, 1500, 5000]) {
          if (wait) await new Promise((res) => setTimeout(res, wait));
          if (await check()) return;
        }
      })().catch((err) => console.error('Seite zurücksetzen', err));
      return;
    }
  }
});

/** Listening connection was lost: messages may be missing – re-read stored states and ask the others again */
let resyncing: ReturnType<typeof setTimeout> | undefined;
onReconnect(() => {
  clearTimeout(resyncing);
  resyncing = setTimeout(() => void resyncRooms().catch((err) => console.error('Seiten abgleichen', err)), 200);
});
export async function resyncRooms() {
  for (const room of [...rooms.values()]) {
    if (room.closed) continue;
    const [stored] = await db.select().from(schema.docContent).where(eq(schema.docContent.pageId, room.pageId));
    if (!stored || stored.docId !== room.docId) {
      resetRoom(room.pageId, true);
      continue;
    }
    applyRemote(room, stored.state);
    void publish('werft_doc', { k: 's', p: room.pageId, d: room.docId, sv: b64(Y.encodeStateVector(room.doc)) });
  }
}
